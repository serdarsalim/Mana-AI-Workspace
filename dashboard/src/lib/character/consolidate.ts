// Sleep: the consolidation run, nightly or after a conversation.
//
//   1. reconsolidate  memories recalled since the last sleep may be revised
//                     in light of what happened since (Nader 2000). Bounded:
//                     the revision must keep most of the original's words,
//                     and the old text stays in the log.
//   2. lessons        points that became dropped or held, or that he came
//                     round to after it let them go, become lessons. These
//                     are rule-based so they can't be skipped.
//   3. reflect        when new episodes add up to enough importance (Park et
//                     al. 2023), a model draws reflections that must cite
//                     their episodes. A reflection can revise an older one:
//                     that is changing its mind.
//   4. self           the self-description is rewritten only when this sleep
//                     produced new reflections. Rewriting without new
//                     evidence is how continuously updated memories degrade
//                     (Zhang et al. 2026), so there is no rewrite-every-N-days.
//   5. decay          weak memories lose their detail, then fade out of
//                     recall, unless they're important or a reflection
//                     rests on them. Mana's own chat history keeps the
//                     transcripts, so fading loses the character's grip on a
//                     moment, not his data.
//
// Steps without a model (1, 3, 4) are skipped and reported when no model is
// available. A dry run plans everything and writes only its report.
import { contentId } from "./store";
import { contentTerms } from "./embed";
import { daysSince, decayAction, initialStability, retention } from "./memory";
import { guidance } from "./points";
import { RECONSOLIDATE_CONTRACT, reconsolidatePrompt, reflectContract, reflectPrompt, SELF_CONTRACT, selfPrompt, type ReflectionInput } from "./prompts";
import { lexicalCoverage } from "./retrieve";
import type { Ctx } from "./ctx";
import type { MemoryRecord, Point, ReflectionKind, SelfDescription } from "./types";

export interface SleepOptions {
  dryRun?: boolean;
  /** Reflect even if the new episodes don't add up to the threshold. */
  force?: boolean;
}

export interface SleepReport {
  at: string;
  dryRun: boolean;
  run: number;
  newEpisodes: number;
  newImportance: number;
  reconsolidated: Array<{ id: string; from: string; to: string }>;
  lessons: Array<{ id: string; text: string; point: string }>;
  reflections: Array<{ id: string; kind: ReflectionKind; text: string; cites: string[]; revises: string | null }>;
  self: { changed: boolean; version: number; why: string; text: string } | null;
  detailFaded: string[];
  faded: string[];
  skipped: string[];
  errors: string[];
  report: string | null;
}

const strength = (m: MemoryRecord, now: number) => m.importance / 10 * retention(m, now);
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** A revision counts as "slight" if it keeps most of the original's words and doesn't balloon. */
export function isSlightRevision(from: string, to: string): boolean {
  if (!to.trim() || to.trim() === from.trim()) return false;
  return to.length <= from.length * 1.6 + 80 && lexicalCoverage(contentTerms(from), to) >= 0.6;
}

/** The rule-based lesson for a point's current state, if it has one. */
export function lessonFor(p: Point): { text: string; importance: number; cites: string[] } | null {
  const mine = p.raised.filter(r => r.by !== "him");
  const cites = p.raised.map(r => r.episode);
  const cameRound = p.raised.find(r => r.by === "him" && r.landed === "landed");
  if (p.status === "withdrawn") return { text: `I argued "${p.text}" and then changed my mind (${p.withdrawn_at!.slice(0, 10)}).`, importance: 7, cites };
  if (p.status === "dropped") return { text: `I raised "${p.text}" ${times(mine.length)} and it didn't land, so I let it go.`, importance: 6, cites };
  if (p.status === "held") return { text: `He pushed back on "${p.text}" ${times(mine.filter(r => r.landed === "pushed_back").length)}. I still think it, but I stopped pushing it.`, importance: 6, cites };
  if (p.status === "landed" && cameRound && mine.some(r => r.landed === "missed")) return { text: `I let "${p.text}" go after it didn't land, and he came round to it on his own (${cameRound.at.slice(0, 10)}). Pushing it harder wouldn't have helped.`, importance: 7, cites };
  return null;
}

export async function sleep(ctx: Ctx, opts: SleepOptions = {}): Promise<SleepReport> {
  const { store, t, llm } = ctx;
  await store.load();
  const now = ctx.now();
  const at = new Date(now).toISOString();
  const dryRun = !!opts.dryRun;
  const report: SleepReport = { at, dryRun, run: store.state.sleeps + 1, newEpisodes: 0, newImportance: 0, reconsolidated: [], lessons: [], reflections: [], self: null, detailFaded: [], faded: [], skipped: [], errors: [], report: null };
  // Planned writes; applied at the end unless this is a dry run.
  const writes = new Map<string, MemoryRecord>();
  const get = (id: string) => writes.get(id) ?? store.memories.get(id);
  const put = (m: MemoryRecord) => writes.set(m.id, m);
  const log: Parameters<typeof store.log>[0] = [];

  const lastSleep = store.state.lastSleep;
  const fresh = store.active().filter(m => m.type === "episode" && !m.consolidated).sort((a, b) => a.created_at.localeCompare(b.created_at));
  report.newEpisodes = fresh.length;
  report.newImportance = fresh.reduce((n, m) => n + m.importance, 0);

  // 1. reconsolidation
  const recalled = store.active()
    .filter(m => m.last_recalled_at && (!lastSleep || m.last_recalled_at > lastSleep) && (!lastSleep || m.created_at <= lastSleep))
    .sort((a, b) => b.importance - a.importance || b.recall_count - a.recall_count)
    .slice(0, t.reconsolidateMax);
  if (recalled.length && fresh.length) {
    if (!llm) report.skipped.push("reconsolidation (no model)");
    else {
      try {
        const revisions = await llm.json(reconsolidatePrompt(recalled.map(m => ({ id: m.id, text: m.text, created: m.created_at })), fresh.map(e => ({ kind: e.kind, text: e.text, created: e.created_at }))), RECONSOLIDATE_CONTRACT);
        const allowed = new Set(recalled.map(m => m.id));
        for (const r of revisions) {
          const m = get(r.id);
          if (!m || !allowed.has(r.id)) continue;
          if (!isSlightRevision(m.text, r.text)) { report.errors.push(`reconsolidation of ${r.id} rewrote too much; kept the original`); continue; }
          put({ ...m, text: r.text, version: m.version + 1 });
          log.push({ at, op: "rewrite", id: m.id, prev: m.text, version: m.version + 1 });
          report.reconsolidated.push({ id: m.id, from: m.text, to: r.text });
        }
      } catch (e) { report.errors.push(`reconsolidation: ${(e as Error).message}`); }
    }
  }

  // 2. rule-based lessons from the ledger
  const newReflections: MemoryRecord[] = [];
  const addReflection = (r: ReflectionInput, id: string) => {
    const m: MemoryRecord = {
      id, type: "reflection", kind: r.kind, text: r.text, detail: null, importance: r.importance,
      created_at: at, conversation: null, last_recalled_at: null, recall_count: 0,
      stability: initialStability("reflection", r.importance, t), status: "active",
      point: null, landed: null, cites: r.cites, supersedes: r.revises, superseded_by: null, version: 1, consolidated: true,
    };
    if (r.revises) {
      const old = get(r.revises);
      if (old && old.status === "active") {
        put({ ...old, status: "superseded", superseded_by: id });
        log.push({ at, op: "supersede", id: old.id, by: id });
      }
    }
    put(m);
    log.push({ at, op: "create", id, type: "reflection", kind: r.kind, importance: r.importance });
    newReflections.push(m);
  };
  for (const p of store.points.values()) {
    const lesson = lessonFor(p);
    if (!lesson) continue;
    const id = contentId("lesson", p.id, p.status);
    if (store.memories.has(id)) continue;
    // A later lesson about the same point replaces the earlier one.
    const earlier = [...store.memories.values()].find(m => m.type === "reflection" && m.status === "active" && m.point === p.id);
    addReflection({ kind: "lesson", text: lesson.text, importance: lesson.importance, cites: lesson.cites.filter(c => store.memories.has(c)), revises: earlier?.id ?? null }, id);
    writes.get(id)!.point = p.id;
    report.lessons.push({ id, text: lesson.text, point: p.id });
  }

  // 3. reflection
  const daysSinceReflection = store.state.lastReflection ? daysSince(store.state.lastReflection, now) : Infinity;
  // Routine episodes (app actions he asked for) are remembered but aren't
  // material for a reflection on their own.
  const material = fresh.filter(m => m.importance > t.routineImportance);
  const due = material.length > 0 && (opts.force || material.reduce((n, m) => n + m.importance, 0) >= t.reflectImportance || daysSinceReflection >= t.reflectEveryDays);
  if (due) {
    if (!llm) report.skipped.push("reflection (no model)");
    else {
      try {
        const shownEpisodes = fresh.slice(-60);
        const shownReflections = store.active().filter(m => m.type === "reflection").sort((a, b) => strength(b, now) - strength(a, now)).slice(0, 30);
        const knownIds = new Set([...shownEpisodes, ...shownReflections].map(m => m.id));
        const reflections = await llm.json(reflectPrompt({
          episodes: shownEpisodes.map(e => ({ id: e.id, kind: e.kind, text: e.text, landed: e.landed, created: e.created_at })),
          reflections: shownReflections.map(r => ({ id: r.id, kind: r.kind, text: r.text })),
          points: [...store.points.values()].map(p => ({ text: p.text, status: p.status, guidance: guidance(p) })),
          recordedTonight: report.lessons.map(l => l.text),
        }), reflectContract(knownIds, new Set(shownReflections.map(r => r.id))));
        for (const r of reflections) {
          const id = contentId("reflection", r.kind, r.text.toLowerCase());
          if (store.memories.has(id) || writes.has(id)) continue;
          addReflection(r, id);
          report.reflections.push({ id, kind: r.kind, text: r.text, cites: r.cites, revises: r.revises });
        }
        store.state.lastReflection = at;
      } catch (e) { report.errors.push(`reflection: ${(e as Error).message}`); }
    }
  }

  // 4. self-description
  let nextSelf: SelfDescription | null = null;
  const activeReflections = () => [...new Map([...store.memories, ...writes]).values()].filter(m => m.type === "reflection" && m.status === "active");
  // selfPending: an earlier sleep had new reflections but couldn't rewrite.
  let selfPending = store.state.selfPending;
  if (newReflections.length || selfPending || (!store.self.text && activeReflections().length)) {
    selfPending = true;
    if (!llm) report.skipped.push("self-description (no model)");
    else {
      try {
        const all = [...new Map([...store.memories, ...writes]).values()];
        const reflections = activeReflections().sort((a, b) => strength(b, now) - strength(a, now)).slice(0, 25);
        const turningPoints = all.filter(m => m.status === "active" && (m.kind === "correction" || m.kind === "shift")).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 10);
        const ledger = { open: 0, landed: 0, dropped: 0, held: 0, withdrawn: 0 };
        for (const p of store.points.values()) ledger[p.status]++;
        const first = all.reduce((min, m) => (m.created_at < min ? m.created_at : min), at);
        const r = await llm.json(selfPrompt({
          values: store.values,
          current: store.self.text,
          reflections: reflections.map(m => ({ id: m.id, kind: m.kind, text: m.text, created: m.created_at })),
          turningPoints: turningPoints.map(m => ({ kind: m.kind, text: m.text, created: m.created_at })),
          ledger,
          days: Math.max(1, Math.round(daysSince(first, now))),
          conversations: new Set(all.map(m => m.conversation).filter(Boolean)).size,
        }), SELF_CONTRACT);
        const changed = r.changed && r.text.trim() !== store.self.text.trim();
        if (changed) nextSelf = { text: r.text, version: store.self.version + 1, written_at: at, based_on: reflections.map(m => m.id), why: r.why || null };
        report.self = { changed, version: changed ? store.self.version + 1 : store.self.version, why: r.why, text: changed ? r.text : store.self.text };
        selfPending = false;
      } catch (e) { report.errors.push(`self-description: ${(e as Error).message}`); }
    }
  }

  // 5. decay, after reflection so tonight's reflections can cite what's about to fade
  const cited = new Set(activeReflections().flatMap(m => m.cites));
  for (const id of new Set([...store.memories.keys(), ...writes.keys()])) {
    const m = get(id)!;
    const action = decayAction(m, now, t, cited.has(m.id));
    if (action === "fade-detail") {
      put({ ...m, detail: null });
      log.push({ at, op: "fade-detail", id });
      report.detailFaded.push(id);
    } else if (action === "fade") {
      put({ ...m, status: "faded", detail: null });
      log.push({ at, op: "fade", id, retention: Number(retention(m, now).toFixed(3)) });
      report.faded.push(id);
    }
  }
  for (const e of fresh) put({ ...get(e.id)!, consolidated: true });

  const name = `${at.slice(0, 10)}-run${String(report.run).padStart(4, "0")}${dryRun ? "-dry-run" : ""}`;
  if (!dryRun) {
    for (const m of writes.values()) await store.saveMemory(m);
    if (nextSelf) {
      await store.saveSelf(nextSelf);
      log.push({ at, op: "self", version: nextSelf.version, why: nextSelf.why });
    }
    store.state.lastSleep = at;
    store.state.sleeps = report.run;
    store.state.selfPending = selfPending;
    log.push({ at, op: "sleep", run: report.run, episodes: report.newEpisodes, reflections: report.reflections.length + report.lessons.length, faded: report.faded.length });
    await store.log(log);
    await store.saveState();
  } else {
    // A dry run must not move the reflection clock either.
    await store.load();
  }
  report.report = await store.writeSleepReport(name, renderReport(report));
  return report;
}

export function renderReport(r: SleepReport): string {
  const lines = [`# Sleep ${r.at.slice(0, 16).replace("T", " ")} UTC (run ${r.run}${r.dryRun ? ", dry run" : ""})`, "", `New episodes: ${r.newEpisodes} (importance ${r.newImportance}).`];
  if (r.reconsolidated.length) lines.push("", "## Memories revised on recall", ...r.reconsolidated.map(x => `- ${x.from}\n  → ${x.to}`));
  if (r.lessons.length) lines.push("", "## Lessons from the ledger", ...r.lessons.map(x => `- ${x.text}`));
  if (r.reflections.length) lines.push("", "## Reflections", ...r.reflections.map(x => `- ${x.kind}: ${x.text}${x.revises ? " (revises an earlier one)" : ""}`));
  if (r.self) lines.push("", "## Self-description", r.self.changed ? `Rewritten as version ${r.self.version}: ${r.self.why || "no reason given"}` : `Unchanged: ${r.self.why || "nothing in the record changed it"}`);
  if (r.detailFaded.length || r.faded.length) lines.push("", "## Fading", `${r.detailFaded.length} lost their detail; ${r.faded.length} faded out of recall.`);
  if (r.skipped.length) lines.push("", "## Skipped", ...r.skipped.map(s => `- ${s}`));
  if (r.errors.length) lines.push("", "## Errors", ...r.errors.map(e => `- ${e}`));
  return lines.join("\n") + "\n";
}
