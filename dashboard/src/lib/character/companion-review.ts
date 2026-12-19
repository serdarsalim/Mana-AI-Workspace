// Reviews on request (R9) and pointing at a row (R10).
//
// A review reads his active goals and this week's open tasks, with the
// two facts its take needs that the app doesn't show at a glance: how long
// a task has been carried over, and which tasks serve no goal. Suggestions
// it already made about those rows and let go (the ledger) are listed so it
// doesn't make them again.
//
// Pointing has its own small ledger, per row: asked, skipped, explained.
// A row he explained is never pointed at again; one he waved off twice is
// let go.
import { promises as fs } from "node:fs";
import path from "node:path";
import { isSkip } from "./companion-text";
import type { GoalsInput } from "./companion-prompt";
import type { IsoWeek, Planner, RowRef } from "./companion-types";
import type { Character } from "./character";

const DAY = 86_400_000;

/** Monday 00:00 UTC of an ISO week. */
export function weekStart(week: IsoWeek): number {
  const [y, w] = week.split("-W").map(Number) as [number, number];
  const jan4 = Date.UTC(y, 0, 4);
  const jan4Day = (new Date(jan4).getUTCDay() + 6) % 7;
  return jan4 - jan4Day * DAY + (w - 1) * 7 * DAY;
}

/** Whole weeks between when a task was created and the week it now sits in. */
export function carriedWeeks(createdAtSeconds: number, week: IsoWeek): number {
  const created = createdAtSeconds * 1000;
  const start = weekStart(week);
  if (created >= start) return 0;
  const createdMonday = created - (((new Date(created).getUTCDay() + 6) % 7) * DAY) - (created % DAY);
  return Math.max(0, Math.round((start - createdMonday) / (7 * DAY)));
}

export interface PointRecord { title: string; asked: number; skipped: number; explainedAt: string | null; lastAskedAt: string | null }

/** The pointing ledger: <dataDir>/pointing.json. */
export class PointingLog {
  rows: Record<string, PointRecord> = {};
  pending: { ref: RowRef; at: string; conversation: string } | null = null;
  private loaded = false;
  constructor(private file: string | null) {}

  static key = (r: RowRef) => `${r.kind}:${r.id}`;

  async load(): Promise<this> {
    if (this.loaded) return this;
    this.loaded = true;
    if (!this.file) return this;
    try {
      const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as { rows?: Record<string, PointRecord>; pending?: PointingLog["pending"] };
      this.rows = raw.rows ?? {};
      this.pending = raw.pending ?? null;
    } catch { /* first run */ }
    return this;
  }

  private async save(): Promise<void> {
    if (!this.file) return;
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ rows: this.rows, pending: this.pending }, null, 2) + "\n", { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }

  /** May it point at this row? Not once he's explained it, not after two skips, not while it's waiting on it. */
  eligible(ref: RowRef): boolean {
    const r = this.rows[PointingLog.key(ref)];
    if (this.pending && PointingLog.key(this.pending.ref) === PointingLog.key(ref)) return false;
    return !r || (!r.explainedAt && r.skipped < 2);
  }

  blocked(refs: RowRef[]): RowRef[] {
    return refs.filter(r => !this.eligible(r));
  }

  async asked(ref: RowRef, title: string, conversation: string, at: string): Promise<void> {
    const k = PointingLog.key(ref);
    const r = this.rows[k] ?? { title, asked: 0, skipped: 0, explainedAt: null, lastAskedAt: null };
    this.rows[k] = { ...r, title, asked: r.asked + 1, lastAskedAt: at };
    this.pending = { ref, at, conversation };
    await this.save();
  }

  /** His next message after a point: an answer, unless he waved it off. */
  async answered(message: string, at: string): Promise<{ ref: RowRef; explained: boolean } | null> {
    if (!this.pending) return null;
    const { ref } = this.pending;
    const r = this.rows[PointingLog.key(ref)];
    this.pending = null;
    if (!r) { await this.save(); return null; }
    const explained = !isSkip(message);
    this.rows[PointingLog.key(ref)] = explained ? { ...r, explainedAt: at } : { ...r, skipped: r.skipped + 1 };
    await this.save();
    return { ref, explained };
  }

  /** He dismissed the question (Esc, tap outside, the close button). */
  async dismissed(ref: RowRef): Promise<boolean> {
    if (!this.pending || PointingLog.key(this.pending.ref) !== PointingLog.key(ref)) return false;
    const k = PointingLog.key(ref);
    const r = this.rows[k];
    this.pending = null;
    if (r) this.rows[k] = { ...r, skipped: r.skipped + 1 };
    await this.save();
    return true;
  }
}

export interface ReviewData { input: GoalsInput; titles: Map<string, string> }

/** What a review shows it: active goals with their key results, this week's
 * open tasks with how long they've been carried, and what it already let go. */
export async function reviewData(planner: Planner, character: Character, pointing: PointingLog, opts: { includeParked?: boolean } = {}): Promise<ReviewData> {
  const week = planner.isoWeek();
  const titles = new Map<string, string>();
  const goals = planner.goals().filter(g => g.status === "active").map(g => {
    titles.set(`goal:${g.id}`, g.title);
    return { id: g.id, title: g.title, krs: planner.keyResults(g.id).filter(k => !k.done).map(k => { titles.set(`kr:${k.id}`, k.title); return { id: k.id, title: k.title }; }) };
  });
  const tasks = planner.commitments(week).filter(c => !c.done).map(c => {
    titles.set(`commitment:${c.id}`, c.title);
    return { id: c.id, title: c.title, goal: c.goal_id, carriedWeeks: carriedWeeks(c.created_at, week) };
  });
  if (opts.includeParked) for (const i of planner.ideas()) if (!i.hidden) titles.set(`idea:${i.id}`, i.text);
  const rowTitles = [...titles.values()];
  const letGo = (await character.pointsAbout(rowTitles, ["dropped", "held", "withdrawn"])).slice(0, 8).map(p => ({ text: p.text, why: p.guidance }));
  const refs: RowRef[] = [...titles.keys()].map(k => { const [kind, id] = k.split(":"); return { kind: kind as RowRef["kind"], id: Number(id) }; });
  return { input: { week, goals, tasks, letGo, noPoint: pointing.blocked(refs.filter(r => r.kind !== "kr")) }, titles };
}
