// One thread through the triage: the sheet's open and recent rows, Claude's answer, the rows it updates and the new
// ones with their running numbers, what else the chat lets Claude do (a week task, a note with a plan:
// lib/actions.mjs), the Telegram message (lib/telegram-messages.mjs) and the two logs. watcher.mjs passes the real pieces in ctx;
// test/pipeline.test.mjs passes fakes. The chat's sheet settings come from its knowledge base (lib/sheet-config.mjs).
// A chat with its sheet off but tasks or notes on is triaged too: Mana numbers its issues itself (lib/state.mjs).
//
// ctx: { state, cfg: { claudeBin, model, capUsd, notesCapUsd, mcpConfig, quietMs, voiceWaitMs, cockpitUrl }, now(),
//        claude(group)? (→ { model, effort }, lib/claude.mjs claudeFor; without it cfg.model at the CLI's own effort),
//        runTriage(opts), sheets (a sheetsClient, or null with noSheets saying why), cockpit (lib/cockpit.mjs, or
//        null with noCockpit saying why), dry, ping(message), notices? (lib/notices.mjs noticeBoard: a chat whose
//        triage keeps failing is a card in Mana's Notifications, cleared when it goes through), record(kind, line),
//        save(), log(line), stopping(), sleep? }
// dry (fixture runs with no Google key): Claude is asked, nothing is written or sent or marked, and the
// log says what would have been.
import { ME } from "./owner.mjs";
import { readyThreads, triagePrompt, parseTriage, rowFor, localDate, appendRange, actionsOf, triageOn, zoneOf, RECENT_DAYS, CONTEXT_ROWS } from "./triage.mjs";
import { a1Tab, sheetOf } from "./sheet-config.mjs";
import { contextRows, planWrites, readSheet, rowOfRange } from "./sheet-rows.mjs";
import { cachedAnswer, rememberAnswer, markTriaged, noteFailure, noteSuccess, canTriage, noteIssues, recentIssues } from "./state.mjs";
import { expireVoice, WAIT_MS } from "./voice.mjs";
import { actionCounts, runActions } from "./actions.mjs";
import { issuesMessage, triageFailedMessage } from "./telegram-messages.mjs";
import { triageKey, triageNotice } from "./notices.mjs";
import { forLog } from "./telegram.mjs";
import { claudeText, triageSystem } from "./claude.mjs";

/** The skip a chat with every switch off leaves: read, never triaged. An older line says "sheet off for this chat". */
export const OFF_REASON = "nothing switched on for this chat";

export const MAX_THREAD = 100; // messages per call; the rest wait for the next one

const iso = (t) => new Date(t).toISOString();

// A thread waits for its voice notes' transcripts (force doesn't skip that: the thread would go without
// them, for good), up to cfg.voiceWaitMs after a note was seen; then the note fails and the thread goes on.
export async function triageReady(groups, ctx, { force = false } = {}) {
  const now = ctx.now();
  const results = [];
  const waitMs = ctx.cfg.voiceWaitMs ?? WAIT_MS;
  const expired = expireVoice(ctx.state.messages, now, waitMs);
  for (const m of expired) ctx.log(`voice ${m.group}: a note waited ${Math.round(waitMs / 60_000)} minutes for its transcript; its thread goes on without it`);
  if (expired.length) ctx.save();
  for (const t of readyThreads(ctx.state.messages, groups, now, force ? 0 : ctx.cfg.quietMs, waitMs)) {
    if (ctx.stopping()) break;
    if (!force && !canTriage(ctx.state, t.group.name, now)) continue;
    results.push({ group: t.group.name, ...(await triageThread(t, ctx)) });
  }
  return results;
}

export async function triageThread(thread, ctx) {
  const { group } = thread;
  const batch = thread.messages.slice(0, MAX_THREAD);
  const ids = batch.map((m) => m.id);
  const now = ctx.now();
  const at = iso(now);

  // A chat with every switch off (no sheet, no tasks, no notes) is read, and its voice notes transcribed, but never
  // triaged: its messages are marked handled so they don't pile up.
  const on = actionsOf(group);
  if (!triageOn(group)) {
    if (ctx.dry) { ctx.log(`dry run ${group.name}: ${batch.length} message(s), ${OFF_REASON}, would mark them done`); return { status: "dry", issues: [], skips: [] }; }
    markTriaged(ctx.state, group.name, ids, now);
    ctx.record("skipped", { at, group: group.name, ids, who: "", reason: OFF_REASON });
    ctx.save();
    ctx.log(`triage ${group.name}: ${batch.length} message(s), ${OFF_REASON}`);
    return { status: "sheet-off", issues: [], skips: [] };
  }

  // Only the owner's own messages: nothing to report, and no reason to pay for a call.
  if (batch.every((m) => m.out)) {
    if (ctx.dry) { ctx.log(`dry run ${group.name}: ${batch.length} of ${ME}'s own messages, would mark them done`); return { status: "dry", issues: [], skips: [] }; }
    markTriaged(ctx.state, group.name, ids, now);
    ctx.record("skipped", { at, group: group.name, ids, who: ME, reason: `only ${ME}'s own messages` });
    ctx.save();
    ctx.log(`triage ${group.name}: ${batch.length} of ${ME}'s own messages, nothing to ask`);
    return { status: "own", issues: [], skips: [] };
  }

  // loadGroups let the chat in (checkGroup), so its sheet settings read when its sheet is on.
  const sheet = on.sheet ? sheetOf(group) : null;
  if (on.sheet && !sheet) return failed(ctx, group, "sheet", "the chat's sheet settings don't read", 0);
  let items;
  let costUsd = 0;
  let model = ""; // which Claude answered, and how hard it thought: none when a kept answer is reused
  let effort = "";
  const cached = cachedAnswer(ctx.state, group.name, ids, now);
  if (cached) {
    items = cached.items;
    costUsd = Number(cached.costUsd) || 0;
  } else {
    // The sheet's open and recent rows, so an issue that goes on updates its row instead of filing a new one. Read
    // before Claude is paid: a sheet Mana can't read fails the thread for nothing. Without a Google key (a fixture
    // run) Claude sees none, and every issue is new. With the sheet off, the issues Mana numbered itself.
    let rows = [];
    if (!on.sheet) rows = recentIssues(ctx.state, group.name, now, { days: RECENT_DAYS, max: CONTEXT_ROWS });
    else if (ctx.sheets && !ctx.dry) {
      try {
        rows = contextRows(await readSheet(ctx.sheets, sheet), sheet, { now, timeZone: zoneOf(group) });
      } catch (e) {
        return failed(ctx, group, "sheet", e.message, 0);
      }
    }
    const plain = on.sheet && !on.tasks && !on.notes;
    // A plan per issue makes a longer answer: a chat with notes on may spend more (WA_NOTES_CAP_USD).
    const capUsd = on.notes ? Math.max(ctx.cfg.capUsd, Number(ctx.cfg.notesCapUsd) || 0) : ctx.cfg.capUsd;
    // Which Claude: the chat's own pick, else the owner's default for all chats, else WA_MODEL (lib/claude.mjs claudeFor).
    ({ model, effort } = ctx.claude ? ctx.claude(group) : { model: ctx.cfg.model, effort: "normal" });
    const r = await ctx.runTriage({
      claudeBin: ctx.cfg.claudeBin, model, effort, capUsd, mcpConfig: ctx.cfg.mcpConfig,
      prompt: triagePrompt(group, batch, plain ? { rows } : { rows, mine: !on.sheet, on }),
      ...(plain ? {} : { systemPrompt: triageSystem(on) }),
    });
    costUsd = Number(r.costUsd) || 0;
    if (ctx.stopping()) return { status: "stopped", costUsd };
    if (r.error) return failed(ctx, group, "claude", r.error, costUsd);
    try { items = parseTriage(r.answer); } catch (e) { return failed(ctx, group, "answer", e.message, costUsd); }
    rememberAnswer(ctx.state, group.name, ids, items, costUsd, now);
    ctx.save();
  }
  const issues = items.filter((i) => i.kind === "issue");
  const skips = items.filter((i) => i.kind === "skip");
  const newest = Math.max(...batch.map((m) => m.ts || m.seenAt));
  const dateFormat = sheet?.dateFormat ?? "yyyy-mm-dd";
  const date = localDate(newest, group.timeZone, dateFormat);
  const cost = `$${costUsd.toFixed(3)}${cached ? " (kept answer)" : ""}${model ? ` on ${claudeText({ model, effort })}` : ""}`;

  if (ctx.dry) {
    ctx.log(`dry run ${group.name}: ${batch.length} messages → ${issues.length} issue(s), ${skips.length} skip(s), ${cost}; nothing written, nothing marked`);
    let fresh = 0;
    for (const it of issues) {
      if (!sheet) { ctx.log(`  would note ${it.update != null ? `an update to No ${it.update}` : "a new issue"}: ${JSON.stringify(it.problem)}`); continue; }
      if (it.update != null) { ctx.log(`  would update No ${it.update}: ${JSON.stringify(`${date}: ${it.problem}`)} joins its problem, its steps refreshed`); continue; }
      if (!sheet.columns) { ctx.log(`  would append to ${a1Tab(sheet.tab)}, under its header row: ${JSON.stringify(it.problem)}`); fresh++; continue; }
      const target = appendRange({ tab: sheet.tab, columns: sheet.columns });
      const no = sheet.columns.no ? `(No ${fresh === 0 ? "from the sheet" : `+${fresh}`})` : undefined;
      const row = rowFor({ columns: sheet.columns, newStatus: sheet.newStatus }, it, date, no).slice(target.offset);
      ctx.log(`  would append to ${target.range}: ${row.map((v) => JSON.stringify(v)).join(" | ")}`);
      fresh++;
    }
    for (const it of issues) {
      if (on.tasks && it.todo) ctx.log(`  would add a task to ${ME}'s week: ${JSON.stringify(it.todo)}`);
      if (on.notes && it.plan) ctx.log(`  would write ${it.update != null ? "an update to the issue's note" : "a note"}: ${JSON.stringify(it.plan.title || it.problem)}`);
    }
    for (const s of skips) ctx.log(`  skip: ${s.who || "?"}: ${s.reason}`);
    const told = issues.map((it) => (it.update != null ? { ...it, no: it.update, updated: true } : it));
    if (issues.length) ctx.log(`  would tell ${ME} in Telegram:\n${forLog(issuesMessage(told, { chat: group.name, sheet, cockpitUrl: ctx.cfg.cockpitUrl }))}`);
    return { status: "dry", issues, skips, costUsd };
  }

  let written = issues;
  let range = "";
  let missing = [];
  let span = { first: "", last: "" };
  if (issues.length && !sheet) {
    // No sheet: Mana's own numbers, kept with the state written below.
    ({ items: written, missing } = noteIssues(ctx.state, group.name, issues, { now, date }));
  } else if (issues.length) {
    if (!ctx.sheets) return failed(ctx, group, "sheet", ctx.noSheets || "no Google key", costUsd);
    ctx.writing = true;
    try {
      // The tab as it is now: rows may have come or moved while Claude was thinking, or since a kept answer.
      const plan = planWrites(await readSheet(ctx.sheets, sheet), sheet, issues, date);
      // Updates first: written again on a retry they change nothing (lib/sheet-rows.mjs), where a new row would come
      // twice.
      if (plan.data.length) await ctx.sheets.batchUpdate(sheet.id, plan.data);
      if (plan.rows.length) range = await ctx.sheets.append(sheet.id, plan.range, plan.rows);
      const first = rowOfRange(range);
      let k = 0;
      written = plan.items.map((it) => (it.updated ? it : first == null ? (k++, it) : { ...it, row: first + k++ }));
      // An update-only triage names its first row's range, so a link to it can say which columns the row spans.
      const u = written.find((it) => it.updated);
      if (!range && u) range = `${a1Tab(sheet.tab)}!${plan.first}${u.row}:${plan.last}${u.row}`;
      missing = plan.missing;
      span = { first: plan.first, last: plan.last };
    } catch (e) {
      ctx.writing = false;
      return failed(ctx, group, "sheet", e.message, costUsd);
    }
  }
  // Written. From here nothing may fail the thread: a retry would write the rows twice. The thread is marked done
  // before the week task and the note, so a crash between them loses those at worst, never doubles a row; a stop
  // waits for them (ctx.writing).
  markTriaged(ctx.state, group.name, ids, now);
  // A failing streak the owner heard of is over: its card goes.
  if (ctx.state.failures?.[group.name]?.notified) void ctx.notices?.clear(triageKey(group.name));
  noteSuccess(ctx.state, group.name);
  ctx.save();
  ctx.writing = true;
  try {
    if (on.tasks || on.notes) {
      written = await runActions(ctx, group, written, { on, sheet, first: span.first, last: span.last, at, when: newest, zone: zoneOf(group), dateFormat });
    }
    // The plan is in the note: the log keeps the line short.
    const logged = written.map(({ plan: _plan, ...it }) => it);
    const done = actionCounts(written);
    ctx.record("triage", {
      at, group: group.name, ids, items: [...logged, ...skips], range, costUsd, cached: !!cached, ...(model ? { model } : {}), ...(effort && effort !== "normal" ? { effort } : {}),
      ...(sheet ? {} : { sheet: false }), ...(on.tasks || on.notes ? done : {}),
    });
    for (const s of skips) ctx.record("skipped", { at, group: group.name, who: s.who, reason: s.reason });
    ctx.save();
  } finally {
    ctx.writing = false;
  }
  const where = sheet ? `the ${sheet.tab} tab doesn't have; filed as a new row` : "Mana hasn't noted; noted as a new issue";
  for (const n of missing) ctx.log(`triage ${group.name}: Claude said an issue goes on with No ${n}, which ${where}`);
  const fresh = written.filter((it) => !it.updated);
  const updated = written.filter((it) => it.updated);
  const numbers = fresh.map((it) => it.no).filter((n) => n != null);
  const unit = sheet ? "row(s)" : "issue(s), no sheet";
  const { tasks, notes } = actionCounts(written);
  const failedActions = written.flatMap((it) => [
    it.task?.error ? `task for No ${it.no ?? "?"}: ${it.task.error}` : "", it.note?.error ? `note for No ${it.no ?? "?"}: ${it.note.error}` : "",
  ]).filter(Boolean);
  const did = on.tasks || on.notes ? `, ${tasks} task(s) added, ${notes} note(s) written` : "";
  ctx.log(`triage ${group.name}: ${batch.length} messages → ${fresh.length} ${unit}${numbers.length ? ` (No ${numbers.join(", ")})` : ""}${updated.length ? `, ${updated.length} updated (No ${updated.map((it) => it.no).join(", ")})` : ""}${range ? ` at ${range}` : ""}${did}, ${skips.length} skip(s), ${cost}`);
  for (const f of failedActions) ctx.log(`error triage ${group.name} (actions): ${f}`);
  if (written.length) {
    await ctx.ping(issuesMessage(written, { chat: group.name, sheet, first: span.first, last: span.last, cockpitUrl: ctx.cfg.cockpitUrl })).catch(() => {});
  }
  return { status: "done", issues: written, skips, costUsd, range, cached: !!cached };
}

function failed(ctx, group, step, message, costUsd) {
  if (ctx.stopping()) return { status: "stopped", costUsd };
  const now = ctx.now();
  const f = noteFailure(ctx.state, group.name, `${step}: ${message}`, now);
  ctx.save();
  ctx.log(`error triage ${group.name} (${step}): ${message}; failure ${f.count}, next try ${iso(f.nextAt)}${costUsd ? `, $${costUsd.toFixed(3)} spent` : ""}`);
  // Its messages wait, and it tries again every hour: the owner hears of it once it has failed a few times in a row.
  if (f.notify) {
    ctx.ping(triageFailedMessage({ chat: group.name, step, error: message, cockpitUrl: ctx.cfg.cockpitUrl })).catch(() => {});
    void ctx.notices?.post(triageNotice({ chat: group.name, step, error: message, at: f.at }));
  }
  return { status: "failed", step, error: message, costUsd, failure: f };
}
