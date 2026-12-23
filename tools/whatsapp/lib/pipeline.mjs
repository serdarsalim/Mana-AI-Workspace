// One thread through the triage: Claude sorts it (lib/triage.mjs), each issue goes into its project's log or is noted
// (lib/filing.mjs), the owner's week and notes get what the chat allows (lib/actions.mjs), he's told in Telegram
// (lib/telegram-messages.mjs), and Mana starts looking into what was reported (lib/looks.mjs). Two logs keep what became of
// it. watcher.mjs passes the real pieces in ctx; test/pipeline.test.mjs passes fakes.
//
// Every watched chat of the owner's is sorted, whatever it's about: a project belongs to a message, not to a chat. What an
// issue becomes:
//   filed      Claude is sure of its project, and the project has a log: a row there, new or updated
//   known      a finished row there is the same ask, already answered: nothing is written, the owner gets the answer
//   noted      sure, but no log to put it in (or the chat's instructions say not to file): Mana numbers it itself
//   asked      not sure of the project: nothing is written anywhere, and the owner picks where it goes on the page (placeAsked)
//
// What holds: a thread whose sheet fails stays undone with Claude's answer kept, and tries again. Once its last sheet is
// written nothing can fail it. What went into one sheet is kept while another one fails (kept.filed), so nothing is filed
// twice.
//
// ctx: { state, cfg: { claudeBin, model, capUsd, notesCapUsd, mcpConfig, quietMs, voiceWaitMs, cockpitUrl }, now(),
//        claude()? (→ { model, effort }, lib/claude.mjs claudeFor; without it cfg.model at the CLI's own effort),
//        runTriage(opts), sorts(group) (whether its messages are sorted at all), room(group) (lib/rooms.mjs roomList's),
//        apps() (→ the owner's projects, [{ id, name, about, aliases? }]), door (lib/sheet-door.mjs, or null: nothing is
//        filed, only noted), doc() (sheets.json), did(group) (ids of messages Mana did something for on request), looks? (lib/
//        looks.mjs), cockpit (lib/cockpit.mjs, or null with noCockpit saying why), dry, ping(message), notices?, record(kind,
//        line), save(), log(line), stopping(), sleep? }
// dry (fixture runs with no Google key): Claude is asked, nothing is written or sent or marked, and the log says what would
// have been.
import { createHash } from "node:crypto";
import { ME } from "./owner.mjs";
import { HERE, TRIAGE_SYSTEM, instructionsOf, localDate, noteLabel, parsePlaces, parseTriage, placePrompt, readyThreads, triagePrompt, zoneOf } from "./triage.mjs";
import { doesOf } from "./chat-entry.mjs";
import { appOfChat, logFor, logOfRoom, sheetLog, usualLog } from "./sheet-links.mjs";
import { fileInto, logView, placed } from "./filing.mjs";
import { idsHere } from "./rooms.mjs";
import { ANSWER_VERSION, cachedAnswer, rememberAnswer, markTriaged, noteFailure, noteSuccess, canTriage, noteIssues, recentIssues } from "./state.mjs";
import { expireVoice, isPostedBack, WAIT_MS } from "./voice.mjs";
import { actionCounts, runActions } from "./actions.mjs";
import { issuesMessage, triageFailedMessage, triageSays } from "./telegram-messages.mjs";
import { triageKey, triageNotice } from "./notices.mjs";
import { forLog } from "./telegram.mjs";
import { claudeText } from "./claude.mjs";

/** The skip a chat that isn't sorted leaves: read, never triaged. */
export const OFF_REASON = "this chat isn't sorted";
export const HANDLED_REASON = "Mana did it on request";

export const MAX_THREAD = 100; // messages per call; the rest wait for the next one

const iso = (t) => new Date(t).toISOString();
/** What a batch of messages is known by: in the triage log, and at the cockpit for its looks. */
export const batchKey = (ids) => createHash("sha256").update(JSON.stringify(ids)).digest("hex").slice(0, 16);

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
  // A chat that failed and has nothing waiting any more (paused meanwhile, its messages too old to keep) fails no longer.
  const open = new Set(ctx.state.messages.filter((m) => !m.triagedAt).map((m) => m.group));
  const past = ctx.dry ? [] : Object.keys(ctx.state.failures).filter((name) => !open.has(name));
  for (const name of past) over(ctx, name);
  if (past.length) ctx.save();
  return results;
}

// A failing streak is over: the card the owner got of it goes.
function over(ctx, name) {
  if (ctx.state.failures[name]?.notified) void ctx.notices?.clear(triageKey(name));
  noteSuccess(ctx.state, name);
}

// A log is a tab of a spreadsheet: two projects may have theirs in one file.
const logKey = ({ id, link }) => `${id}/${link.gid}`;
// A log can stop being one (emptied, moved) between two looks: the project's next one then.
async function openLog(ctx, pick, of, words, zone) {
  for (let i = 0; i < 3; i++) {
    const found = pick();
    if (!found) return null;
    const live = await ctx.door.read(found.id, { learn: "wait" });
    const link = pick();
    const tab = link?.id === found.id ? live.tabs.find((t) => t.gid === link.link.gid) : null;
    if (tab) return { id: found.id, key: logKey(link), link: link.link, view: logView(live, tab, { now: ctx.now(), timeZone: zone, words, of }) };
  }
  return null;
}

export async function triageThread(thread, ctx) {
  const { group } = thread;
  const now = ctx.now();
  const at = iso(now);
  // An answer whose rows are partly in is finished as it was asked: messages that came since are the next batch.
  const begun = ctx.state.answers[group.name];
  const same = begun?.tried && begun.ids.every((id) => thread.messages.some((m) => m.id === id));
  const batch = same ? thread.messages.filter((m) => begun.ids.includes(m.id)) : thread.messages.slice(0, MAX_THREAD);
  const ids = batch.map((m) => m.id);

  const passOver = (status, reason, said) => {
    if (ctx.dry) { ctx.log(`dry run ${group.name}: ${batch.length} message(s), ${said}, would mark them done`); return { status: "dry", issues: [], skips: [] }; }
    markTriaged(ctx.state, group.name, ids, now);
    over(ctx, group.name);
    ctx.record("skipped", { at, group: group.name, ids, who: /^only (.+)'s own messages$/.exec(reason)?.[1] ?? "", reason });
    ctx.save();
    ctx.log(`triage ${group.name}: ${batch.length} message(s), ${said}`);
    return { status, issues: [], skips: [] };
  };
  // Read, and its voice notes transcribed, but not sorted: its messages are marked handled so they don't pile up.
  if (!ctx.sorts(group)) return passOver("sheet-off", OFF_REASON, OFF_REASON);
  // What Mana already did for somebody here (a row added, a brief sent) isn't filed as well.
  const did = new Set(idsHere(batch, [...(ctx.did?.(group) ?? []), ...(ctx.door?.handled(ctx.room(group)) ?? [])]));
  // Nor is a voice note's transcript in the chat: the note itself is sorted.
  const byMana = (m) => ctx.fromMana?.(m) === true;
  const ours = (m) => m.out || byMana(m);
  const chat = ctx.state.messages.filter((m) => m.group === group.name);
  const left = same ? batch : batch.filter((m) => !did.has(m.id) && !(ours(m) && isPostedBack(m, chat)));
  // Only the owner's own messages, or Mana's: nothing to report, and no reason to pay for a call.
  if (left.every(ours)) {
    const whose = batch.some((m) => m.out) ? ME : "Mana";
    return same || !batch.some((m) => did.has(m.id)) ? passOver("own", `only ${whose}'s own messages`, `${whose}'s own, nothing to ask`) : passOver("handled", HANDLED_REASON, "done on request already");
  }

  const zone = zoneOf(group);
  const room = ctx.room(group);
  const apps = await ctx.apps();
  const does = doesOf(group);
  const files = !!ctx.door && does.file !== "off";
  let doc;
  try { doc = ctx.doc?.() ?? { sheets: {} }; } catch (e) { return failed(ctx, group, "sheet", e, 0); }
  const mine = appOfChat(doc, room, apps);
  const pick = { usual: () => usualLog(doc, room, apps), here: () => (mine ? null : logOfRoom(doc, room)), app: (app) => () => logFor(doc, room, app, apps) };
  const words = left.map((m) => m.text).join(" ");

  let kept = cachedAnswer(ctx.state, group.name, ids, now);
  const cached = !!kept;
  let model = ""; // which Claude answered, and how hard it thought: none when a kept answer is reused
  let effort = "";
  const ask = async (prompt) => {
    // A plan makes a longer answer (WA_NOTES_CAP_USD).
    const capUsd = Math.max(ctx.cfg.capUsd, Number(ctx.cfg.notesCapUsd) || 0);
    ({ model, effort } = ctx.claude ? ctx.claude() : { model: ctx.cfg.model, effort: "normal" });
    return ctx.runTriage({ claudeBin: ctx.cfg.claudeBin, model, effort, capUsd, mcpConfig: ctx.cfg.mcpConfig, prompt, systemPrompt: TRIAGE_SYSTEM });
  };
  if (!kept) {
    // The log the chat's reports usually go in, read before Claude is paid: a sheet Mana can't read fails the thread for
    // nothing.
    let log = null;
    if (files) {
      try { log = await openLog(ctx, pick.usual, mine?.name ?? group.name, words, zone); } catch (e) { return failed(ctx, group, "sheet", e, 0); }
    }
    const here = log && !mine ? log.view.name : "";
    const notes = recentIssues(ctx.state, group.name, now);
    const r = await ask(triagePrompt(group, left.map((m) => (byMana(m) ? { ...m, sender: "Mana" } : m)), { projects: apps, likely: mine?.name ?? "", here, log: log?.view ?? null, notes }));
    const costUsd = Number(r.costUsd) || 0;
    if (ctx.stopping()) return { status: "stopped", costUsd };
    if (r.error) return failed(ctx, group, "claude", r.error, costUsd);
    let items;
    try { items = parseTriage(r.answer, { names: [...apps.map((a) => a.name), ...(here ? [HERE] : [])] }); } catch (e) { return failed(ctx, group, "answer", e.message, costUsd); }
    for (const it of items) if (it.kind === "issue") it.place = resolve(it.row, log, notes);
    kept = rememberAnswer(ctx.state, group.name, ids, items, costUsd, now);
    ctx.save();
  }

  // Each issue's place: a log, a note of Mana's own, or a question to the owner. One that goes on with a row it was shown
  // belongs where that row is, whatever project it was taken for.
  const usual = () => (files ? pick.usual() : null);
  const placeOf = (it) => {
    const there = it.place?.ref || it.place?.again ? usual() : null;
    if (there && logKey(there) === it.place.log) return { app: (it.sure && apps.find((a) => a.name === it.project)) || mine, from: pick.usual, of: mine?.name ?? group.name };
    if (!it.sure) return { asked: true };
    const app = it.project && it.project !== HERE ? apps.find((a) => a.name === it.project) ?? null : null;
    const from = it.project === HERE ? pick.here : app ? pick.app(app) : null;
    return { app, from: files && from ? from : null, of: app?.name ?? group.name };
  };
  const issues = kept.items.filter((i) => i.kind === "issue");
  const skips = kept.items.filter((i) => i.kind === "skip");
  const newest = Math.max(...batch.map((m) => m.ts || m.seenAt));
  const cost = () => `$${kept.costUsd.toFixed(3)}${cached && !model ? " (kept answer)" : ""}${model ? ` on ${claudeText({ model, effort })}` : ""}`;

  if (ctx.dry) {
    ctx.log(`dry run ${group.name}: ${batch.length} messages → ${issues.length} issue(s), ${skips.length} skip(s), ${cost()}; nothing written, nothing marked`);
    for (const it of issues) {
      ctx.log(`  would ${placeOf(it).asked ? "ask which project it is" : `file it${it.project ? ` for ${it.project}` : ""}`}: ${JSON.stringify(it.problem)}`);
      if (!placeOf(it).asked && it.todo) ctx.log(`  would add a task to ${ME}'s week: ${JSON.stringify(it.todo)}`);
    }
    for (const s of skips) ctx.log(`  skip: ${s.who || "?"}: ${s.reason}`);
    if (issues.length) ctx.log(`  would tell ${ME} in Telegram:\n${forLog(issuesMessage(issues.map((it) => (placeOf(it).asked ? { ...it, asked: true } : it)), { chat: group.name, cockpitUrl: ctx.cfg.cockpitUrl }))}`);
    return { status: "dry", issues, skips, costUsd: kept.costUsd };
  }

  // One log after the other. What Claude said of a log it didn't see is asked again for that log alone.
  const out = new Map();
  const missing = [];
  ctx.writing = true;
  try {
    const targets = new Map();
    for (const it of issues) {
      const p = placeOf(it);
      if (p.asked) { out.set(it, { ...strip(it), asked: true }); continue; }
      const had = kept.filed?.[issues.indexOf(it)];
      const target = had ? null : p.from?.();
      if (had) out.set(it, { ...had, ...(p.app ? { app: p.app } : {}) });
      else if (target) targets.set(logKey(target), [...(targets.get(logKey(target)) ?? []), { it, p }]);
      else out.set(it, { ...it, noted: true, ...(p.app ? { app: p.app } : {}) });
    }
    for (const [key, list] of targets) {
      const { p } = list[0];
      const log = list.some(({ it }) => it.place.log !== key) ? await openLog(ctx, p.from, p.of, words, zone) : { ...p.from(), key };
      if (!log) { for (const { it, p: q } of list) out.set(it, { ...it, noted: true, ...(q.app ? { app: q.app } : {}) }); continue; }
      const strange = list.filter(({ it }) => it.place.log !== log.key).map((x) => x.it);
      if (strange.length) {
        const r = await ask(placePrompt(group, left, strange, { log: log.view, project: p.of }));
        kept.costUsd += Number(r.costUsd) || 0;
        if (ctx.stopping()) return { status: "stopped", costUsd: kept.costUsd };
        if (r.error) return failed(ctx, group, "claude", r.error, kept.costUsd);
        let places;
        try { places = parsePlaces(r.answer, strange.length); } catch (e) { return failed(ctx, group, "answer", e.message, kept.costUsd); }
        strange.forEach((it, i) => Object.assign(it, { cells: places[i]?.cells ?? {}, problem: places[i]?.problem || it.problem, ...(places[i] ? { adds: places[i].problem } : {}), place: resolve(places[i]?.row, log, []) }));
        ctx.save();
      }
      const known = list.filter(({ it }) => it.place.how === "known");
      const write = list.filter(({ it }) => !["known", "none"].includes(it.place.how));
      for (const { it, p: q } of list) if (it.place.how === "none") out.set(it, { ...it, noted: true, ...(q.app ? { app: q.app } : {}) });
      for (const { it } of list) if (it.place.missing) missing.push(it.place.missing);
      const written = write.length ? await fileInto(ctx.door, {
        target: log, items: write.map((x) => x.it), kept, save: ctx.save, when: newest, zone, instructed: !!instructionsOf(group), room, ids, log: ctx.log,
      }) : [];
      const sheet = { sheet: log.id, sheetName: doc.sheets[log.id]?.name ?? "" };
      const got = [
        ...write.map((x, i) => [x, { ...strip(written[i]), ...sheet }]),
        ...known.map((x) => [x, { ...strip(x.it), ...sheet, known: true, no: x.it.place.ref.no, row: x.it.place.ref.row, gid: x.it.place.ref.gid, answer: x.it.place.ref.answer, url: ctx.door.link(log.id, x.it.place.ref) }]),
      ];
      for (const [{ it, p: q }, done] of got) {
        out.set(it, { ...done, ...(q.app ? { app: q.app } : {}) });
        kept.filed = { ...kept.filed, [issues.indexOf(it)]: done };
      }
      ctx.save();
    }
  } catch (e) {
    return failed(ctx, group, "sheet", e, kept.costUsd);
  } finally {
    ctx.writing = false;
  }

  // Written. From here nothing may fail the thread. It's marked done before the week task and the note, so a crash between
  // them loses those at worst, never doubles a row; a stop waits for them (ctx.writing).
  const date = localDate(newest, group.timeZone, "yyyy-mm-dd");
  const noted = issues.filter((it) => out.get(it).noted);
  const numbered = noteIssues(ctx.state, group.name, noted.map((it) => ({ ...strip(out.get(it)), ...(it.place.note != null ? { update: it.place.note, ...(it.place.state ? { closes: true } : {}) } : {}) })), { now, date });
  noted.forEach((it, i) => out.set(it, numbered.items[i]));
  let done = issues.map((it) => out.get(it));
  const costUsd = kept.costUsd;
  markTriaged(ctx.state, group.name, ids, now);
  over(ctx, group.name);
  ctx.save();
  ctx.writing = true;
  const key = batchKey(ids);
  const range = done.find((it) => it.range)?.range ?? "";
  try {
    done = await runActions(ctx, group, done, { does, at, when: newest, zone, listOf: (it) => listName(doc, it, group) });
    const sheets = [...new Map(done.filter((it) => it.sheet).map((it) => [it.sheet, { id: it.sheet, name: it.sheetName, gid: it.gid }])).values()];
    // The page and the Dashboard read this line. The plan is in the note, and the cells are in the sheet.
    const logged = done.map(({ plan: _p, cells: _c, url: _u, range: _r, sheetName: _s, app, answer: _a, ...it }) => ({ ...it, ...(app ? { project: app.name } : {}) }));
    ctx.record("triage", {
      at, key, group: group.name, ids, items: [...logged, ...skips], range, ...(sheets.length ? { sheets } : { sheet: false }), costUsd, cached, ...(model ? { model } : {}), ...(effort && effort !== "normal" ? { effort } : {}), ...actionCounts(done),
    });
    for (const s of skips) ctx.record("skipped", { at, group: group.name, who: s.who, reason: s.reason });
    if (does.briefs !== "off") ctx.looks?.add(group, { key, ids, issues: done, listOf: (it) => listName(doc, it, group) });
    ctx.save();
  } finally {
    ctx.writing = false;
  }
  for (const n of [...missing, ...numbered.missing.map(noteLabel)]) ctx.log(`triage ${group.name}: Claude said an issue goes on with ${n}, which it wasn't shown; it's a new one`);
  ctx.log(`triage ${group.name}: ${batch.length} messages → ${summary(done)}, ${skips.length} skip(s), ${cost()}`);
  for (const it of done) for (const what of ["task", "note"]) if (it[what]?.error) ctx.log(`error triage ${group.name} (${what} for No ${it.no ?? "?"}): ${it[what].error}`);
  if (done.length) await ctx.ping(issuesMessage(done, { chat: group.name, cockpitUrl: ctx.cfg.cockpitUrl })).catch(() => {});
  return { status: "done", issues: done, skips, costUsd, range, cached };
}

/**
 * One issue Mana wasn't sure about, where the owner says it goes: into a project's log (or, with none, numbered by Mana), into
 * a sheet's log, or nowhere. Then what its thread would have had done: its task, its look. Its line in the triage log says
 * which issue of which batch it was (placed). Nothing written is a throw; a second try looks first (lib/filing.mjs).
 * o: { key, ids (its batch), index (among its batch's issues), item (as its line has it), to: { app } | { sheet } | null }
 * → the line.
 */
export async function placeAsked(group, { key, ids, index, item, to }, ctx) {
  const now = ctx.now();
  const line = { at: iso(now), key, group: group.name, ids, placed: index };
  if (!to) {
    const done = { ...line, items: [{ kind: "skip", who: item.who ?? "", reason: `${ME} said there's nothing to file` }], sheet: false, costUsd: 0 };
    ctx.record("triage", done);
    ctx.log(`triage ${group.name}: ${ME} said there's nothing to file for one Mana wasn't sure about`);
    return done;
  }
  const messages = ctx.state.messages.filter((m) => m.group === group.name && ids.includes(m.id));
  const newest = Math.max(...messages.map((m) => m.ts || m.seenAt), 0) || now;
  const zone = zoneOf(group);
  const room = ctx.room(group);
  const apps = await ctx.apps();
  const doc = ctx.doc();
  const app = to.app != null ? apps.find((a) => String(a.id) === String(to.app)) : null;
  if (to.app != null && !app) throw new Error("that project isn't on Mana's list any more");
  const from = app ? () => logFor(doc, room, app, apps) : () => sheetLog(doc, to.sheet);
  if (!app && !from()) throw new Error("that sheet has no tab for problems any more");
  // Kept until it's in, so a try after one nobody heard back from finds the row instead of adding a second.
  const slot = `${group.name}\n${key}/${index}/${to.app ?? to.sheet}`;
  const { asked: _a, sure: _s, ...it } = item;
  const kept = (ctx.state.answers[slot] ??= { version: ANSWER_VERSION, ids: [...ids], items: [it], costUsd: 0, at: now });
  const costBefore = kept.costUsd;
  let done = { ...it, project: app?.name ?? null, noted: true, ...(app ? { app } : {}) };
  const log = await openLog(ctx, from, app?.name ?? doc.sheets[to.sheet]?.name ?? group.name, it.problem, zone);
  if (kept.done) done = { ...kept.done };
  else if (log) {
    if (!kept.place) {
      const { model, effort } = ctx.claude ? ctx.claude() : { model: ctx.cfg.model, effort: "normal" };
      const r = await ctx.runTriage({
        claudeBin: ctx.cfg.claudeBin, model, effort, capUsd: ctx.cfg.capUsd, mcpConfig: ctx.cfg.mcpConfig, systemPrompt: TRIAGE_SYSTEM,
        prompt: placePrompt(group, messages, [it], { log: log.view, project: app?.name ?? log.view.name }),
      });
      kept.costUsd += Number(r.costUsd) || 0;
      if (r.error) throw new Error(r.error);
      const [p] = parsePlaces(r.answer, 1);
      kept.place = { cells: p?.cells ?? {}, problem: p?.problem || it.problem, row: p?.row ?? null };
      ctx.save();
    }
    const place = resolve(kept.place.row, log, []);
    if (ctx.stopping()) throw new Error("Mana is restarting, so nothing was filed. Try again in a minute");
    // He said it goes in this log, so what Claude would leave out is a new row there.
    const full = { ...done, cells: kept.place.cells, problem: kept.place.problem, place: place.how === "none" ? { how: "new", log: log.key } : place };
    const sheet = { sheet: log.id, sheetName: doc.sheets[log.id]?.name ?? "" };
    if (place.how === "known") done = { ...strip(full), ...sheet, known: true, no: place.ref.no, row: place.ref.row, gid: place.ref.gid, answer: place.ref.answer, url: ctx.door.link(log.id, place.ref) };
    else {
      const [w] = await fileInto(ctx.door, { target: log, items: [full], kept, save: ctx.save, when: newest, zone, instructed: !!instructionsOf(group), room, ids, log: ctx.log });
      done = { ...strip(w), ...sheet };
    }
  } else [done] = noteIssues(ctx.state, group.name, [{ ...strip(done), noted: true }], { now, date: localDate(newest, group.timeZone, "yyyy-mm-dd") }).items;
  const { app: _of, ...filed } = done;
  kept.done = filed;
  ctx.save();
  if (app) done.app = app;
  const does = doesOf(group);
  const listOf = (x) => listName(doc, x, group);
  [done] = await runActions(ctx, group, [done], { does, at: line.at, when: newest, zone, listOf });
  const { plan: _p, cells: _c, url: _u, range: _r, sheetName: _n, app: _app, answer: _w, ...logged } = done;
  const out = {
    ...line, items: [{ ...logged, sure: true, ...(app ? { project: app.name } : {}) }], range: done.range ?? "",
    ...(done.sheet ? { sheets: [{ id: done.sheet, name: done.sheetName, gid: done.gid }] } : { sheet: false }), costUsd: kept.costUsd - costBefore, ...actionCounts([done]),
  };
  ctx.record("triage", out);
  if (does.briefs !== "off") ctx.looks?.add(group, { key, ids, issues: [done], listOf, of: index });
  delete ctx.state.answers[slot];
  ctx.save();
  ctx.log(`triage ${group.name}: ${ME} said where one goes → ${summary([done])}, $${kept.costUsd.toFixed(3)}`);
  return out;
}

/** An issue without what only its placing needed. */
const strip = ({ place: _p, noted: _n, adds: _a, ...it }) => { if (it.row && typeof it.row === "object") delete it.row; return it; };

// What Claude said of an issue's row, against what it was shown → { how, ref?, again?, state?, missing?, log (the one it
// holds for), note? (Mana's own number it goes on with) }.
function resolve(row, log, notes) {
  const note = notes.find((n) => noteLabel(n.no) === row?.label);
  return { ...(note ? { how: "new", note: note.no, ...(row.state ? { state: row.state } : {}) } : placed(row, log?.view.refs ?? {})), log: log?.key ?? null };
}

/** What a log is called in the keys of tasks and notes, the same whichever chat an issue came from: the chat's that has it,
 *  else the project's. */
function listName(doc, it, group) {
  if (!it.sheet) return group.name;
  const s = doc.sheets[it.sheet];
  return s?.chats.find((c) => c.job === "log")?.chat ?? it.app?.name ?? group.name;
}

function summary(done) {
  const no = (list) => list.map((it) => it.no ?? `row ${it.row}`).join(", ");
  const parts = [];
  const bySheet = new Map();
  for (const it of done.filter((x) => x.sheet)) bySheet.set(it.sheetName, [...(bySheet.get(it.sheetName) ?? []), it]);
  for (const [name, list] of bySheet) {
    const [fresh, updated, known] = [list.filter((x) => !x.updated && !x.known), list.filter((x) => x.updated), list.filter((x) => x.known)];
    parts.push(`${name}: ${[fresh.length ? `filed ${no(fresh)}` : "", updated.length ? `updated ${no(updated)}` : "", known.length ? `already answered as ${no(known)}` : ""].filter(Boolean).join(", ")}`);
  }
  const rest = done.filter((x) => !x.sheet);
  const noted = rest.filter((x) => !x.asked);
  if (noted.length) parts.push(`noted without a sheet ${no(noted)}`);
  if (rest.length > noted.length) parts.push(`${rest.length - noted.length} not filed, the project isn't sure`);
  const { tasks, notes } = actionCounts(done);
  return [parts.join("; ") || "no issues", tasks ? `${tasks} task(s) added` : "", notes ? `${notes} note(s) written` : ""].filter(Boolean).join(", ");
}

function failed(ctx, group, step, error, costUsd) {
  if (ctx.stopping()) return { status: "stopped", costUsd };
  const now = ctx.now();
  const message = error?.message ?? String(error);
  // Google's and Claude's own words are for the log. What the owner reads says what he can do.
  const says = step === "sheet" && ctx.door ? ctx.door.says(error) : triageSays(step, error, { retries: true });
  const f = noteFailure(ctx.state, group.name, says, now);
  ctx.save();
  ctx.log(`error triage ${group.name} (${step}): ${message}; failure ${f.count}, next try ${iso(f.nextAt)}${costUsd ? `, $${costUsd.toFixed(3)} spent` : ""}`);
  // Its messages wait, and it tries again every hour: the owner hears of it once it has failed a few times in a row.
  if (f.notify) {
    ctx.ping(triageFailedMessage({ chat: group.name, step, says, cockpitUrl: ctx.cfg.cockpitUrl })).catch(() => {});
    void ctx.notices?.post(triageNotice({ chat: group.name, step, says, at: f.at }));
  }
  return { status: "failed", step, error: message, costUsd, failure: f };
}
