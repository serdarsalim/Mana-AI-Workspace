// The turn log and fast-lane miss tracking.
//
// One line per exchange in <dataDir>/turns.jsonl: timings, sizes and the
// rule checks, computed when the turn happens. It holds no transcript;
// Mana's chat history keeps those. The one exception is a short message the
// fast lane could have handled (fastCandidate), kept so new grammar comes
// from what he actually says (scripts/fast-lane-misses.ts). What the fast
// lane did itself, with no model turn, is a line of its own (`fast: true`).
import { promises as fs } from "node:fs";
import path from "node:path";

export interface TurnRecord {
  at: string;
  conversation: string;
  session: string;
  /** This exchange's position in its model session (1-based). */
  sessionExchange: number;
  /** Why the previous session ended, if this turn opened a new one. */
  rotated: string | null;
  /** The new session's first turn carried unextracted exchanges as text. */
  carriedUnsaved: number;
  ms: number;
  firstTokenMs: number | null;
  /** Wall-clock ms from the turn's start to its session being ready (begin,
   * including any wait for a pre-rotation extraction) and to its memory being
   * built (memory). firstTokenMs minus memory is the model's share. */
  stages?: { begin: number; memory: number };
  packageTokens: number;
  tokensIn: number | null;
  tokensOut: number | null;
  sentences: number;
  words: number;
  flags: {
    taskMessage: boolean;
    review: boolean;
    actionRequest: boolean;
    unpromptedMention: boolean;
    offers: string[];
    claimWithoutAction: boolean;
    tally: boolean;
    /** Ledger points it let go (dropped, held, withdrawn) that this reply raised again. */
    repeats: string[];
  };
  actions: Array<{ id: string; ok: boolean }>;
  refused: number;
  point: string | null;
  error: string | null;
  /** Unsolicited closing offers kept out of the bubble and memory. */
  suppressedOffers?: number;
  /** The agent doc area the turn opened ("index" for the list of agents), if any. */
  doc?: string | null;
  /** It drafted a change to that doc. */
  drafted?: boolean;
  /** The fast lane could have answered this (fastCandidate): what he said, and why it counts. */
  fastCandidate?: true;
  said?: string;
  why?: CandidateWhy;
}
/** Something the fast lane did on the client, with no model turn. `rule` is what matched
 * ("nav:finance", "add:task"); `ms` is the client's time from his send to done. */
export interface FastRecord {
  at: string;
  conversation: string;
  fast: true;
  kind: "nav" | "move" | "add" | "undo";
  rule: string;
  ms: number;
}

const isFast = (r: TurnRecord | FastRecord): r is FastRecord => "fast" in r && r.fast === true;

export class TurnLog {
  constructor(private file: string | null, private memory: Array<TurnRecord | FastRecord> = []) {}

  async append(r: TurnRecord | FastRecord): Promise<void> {
    if (!this.file) { this.memory.push(r); return; }
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    await fs.appendFile(this.file, JSON.stringify(r) + "\n", { mode: 0o600 });
  }

  private async all(sinceIso?: string): Promise<Array<TurnRecord | FastRecord>> {
    const all = this.file
      ? (await fs.readFile(this.file, "utf8").catch(() => "")).split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as TurnRecord | FastRecord]; } catch { return []; } })
      : this.memory;
    return sinceIso ? all.filter(r => r.at >= sinceIso) : all;
  }

  /** The model's turns. */
  async read(sinceIso?: string): Promise<TurnRecord[]> {
    return (await this.all(sinceIso)).filter((r): r is TurnRecord => !isFast(r));
  }

  /** What the fast lane did. */
  async readFast(sinceIso?: string): Promise<FastRecord[]> {
    return (await this.all(sinceIso)).filter(isFast);
  }
}

/** Why a model turn counts as one the fast lane could have answered. */
export type CandidateWhy = "add" | "nav" | "point" | "move" | "verb";

/** How a fast-lane command starts. A short turn that starts this way and changed nothing is
 * usually a phrasing it missed ("open my budget please"): the model has no way to switch panes. */
const FAST_START = /^(?:(?:can|could|would|will) you[,\s]+)?(?:please[,\s]+)?(?:open|show|go to|switch to|take me to|bring up|navigate to|add|park|new task|task:|come|move to|fly|hop|nod|sleep)\b/i;

/** A model turn the fast lane could have answered: six words or fewer, and its only effect a
 * single add with no other text ("add"), or with no words it only opened something ("nav"),
 * pointed ("point") or moved ("move"); or it starts like a fast-lane command and changed
 * nothing ("verb"). */
export function fastCandidate(t: {
  message: string; words: number; error: string | null;
  /** Each action's op strings, as journaled, and whether it ran. */
  results: Array<{ ops: string[]; ok: boolean }>;
  opened: number; pointed: boolean; moved: boolean;
  /** A draft, a list of notes, a publish button or a notice: it did something else too. */
  other: boolean;
}): CandidateWhy | null {
  if (t.error || t.message.split(/\s+/).filter(Boolean).length > 6) return null;
  const op = (r: { ops: string[] }) => (r.ops.length === 1 ? r.ops[0]! : "");
  const view = (r: { ops: string[] }) => /^grocery:\s*view\b/.test(op(r));
  const changed = t.results.filter(r => !view(r));
  if (!t.other && t.words === 0 && t.results.every(r => r.ok)) {
    if (t.results.length === 1 && /^(?:add-[a-z]+|grocery:\s*add)\b/.test(op(t.results[0]!)) && !t.opened && !t.pointed) return "add";
    if (!changed.length && (t.results.length || t.opened)) return "nav";
    if (!changed.length && t.pointed) return "point";
    if (!changed.length && t.moved) return "move";
  }
  if (!changed.some(r => r.ok) && FAST_START.test(t.message.trim())) return "verb";
  return null;
}

/** The fast lane's misses, from turns.jsonl: what he said, how often, most frequent first. */
export function fastLaneMisses(turns: TurnRecord[]): Array<{ said: string; count: number; why: CandidateWhy[]; last: string }> {
  const out = new Map<string, { said: string; count: number; why: Set<CandidateWhy>; last: string }>();
  for (const t of turns) {
    if (!t.fastCandidate || !t.said) continue;
    const key = t.said.toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!,;:]+$/, "");
    const m = out.get(key) ?? { said: key, count: 0, why: new Set<CandidateWhy>(), last: t.at };
    m.count++;
    if (t.why) m.why.add(t.why);
    if (t.at > m.last) m.last = t.at;
    out.set(key, m);
  }
  return [...out.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last)).map(m => ({ ...m, why: [...m.why] }));
}
