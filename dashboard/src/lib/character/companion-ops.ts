// Markers in a reply, and whether each may run (R4, R5, R10).
//
//   [[ops: verb args]]      Mana's own action markers, the same grammar
//                           server.ts parses (parseOpsMarker)
//   [[ui: point goal=ID]]   a gesture, not an edit: point at a row
//   [[note: open | words]]  his notes: open one, or offer to publish the
//                           open one (companion-notes.ts)
//
// Markers are collected while the reply streams and run once it's
// finished, as one plan, so a park (add-idea, then remove the task) is
// judged as a park and not as a delete. The guards here are the server's
// half of the room's rules; the system prompt is the model's half.
import { ALLOWED_VERBS, type AllowedVerb } from "./companion-prompt";
import { contentWords, isActionRequest, isExplicitDestroy, isYes, mentionsTitle, proposedText, squash } from "./companion-text";
import type { RowKind, RowRef } from "./companion-types";
import { parseOpsMarker } from "../ops-marker";

export interface ParsedOps { verb: string; args: Record<string, string>; /** The marker body as written, for Mana's executor. */ body?: string }
export interface Marker { type: "ops" | "ui" | "mood" | "move" | "note" | "grocery"; body: string }

// A single "]" inside the body is fine (post text can hold "[link]"); "]]" ends it.
const MARKER = /\[\[(ops|ui|mood|move|note|grocery):\s*((?:[^\]]|\](?!\]))+?)\s*\]\]/gi;

/** Mana's own parser (lib/ops-marker.ts), so a marker means
 * here exactly what it means when Mana runs it. */
export function parseOpsBody(body: string): ParsedOps | null {
  const parsed = parseOpsMarker(body);
  return parsed ? { ...parsed, body: body.trim() } : null;
}

/** A pointing gesture: [[ui: point goal=12]]. */
export function parsePoint(body: string): RowRef | null {
  const m = body.trim().match(/^point\s+(goal|kr|commitment|idea)=(\d+)\s*$/i);
  return m ? { kind: m[1]!.toLowerCase() as RowKind, id: Number(m[2]) } : null;
}

/** Splits streamed text into visible text and markers. A marker can arrive
 * across deltas, so an unclosed "[[" (or a trailing "[") is held back until
 * it closes or the stream ends (the same rule as handleChat in server.ts). */
export class MarkerStream {
  private buf = "";
  readonly markers: Marker[] = [];
  /** Spans that looked like markers but didn't parse; kept out of the bubble. */
  readonly broken: string[] = [];

  push(chunk: string): string {
    const text = this.buf + chunk;
    let out = "";
    let last = 0;
    const SPAN = /\[\[((?:[^\]]|\](?!\]))*)\]\]/g;
    for (let m; (m = SPAN.exec(text)); ) {
      MARKER.lastIndex = 0;
      const valid = MARKER.exec(m[0]);
      if (!valid && !looksLikeMarker(m[0])) continue;
      out += text.slice(last, m.index);
      last = SPAN.lastIndex;
      if (valid) this.markers.push({ type: valid[1]!.toLowerCase() as Marker["type"], body: valid[2]! });
      else this.broken.push(m[0]);
    }
    const tail = text.slice(last);
    const open = tail.lastIndexOf("[[");
    const hold = open !== -1 && !tail.slice(open).includes("]]") ? open : tail.endsWith("[") ? tail.length - 1 : -1;
    if (hold === -1) { this.buf = ""; return out + tail; }
    this.buf = tail.slice(hold);
    return out + tail.slice(0, hold);
  }

  /** End of stream: whatever is held back was a broken marker, not text. */
  end(): { leftover: string } {
    const leftover = this.buf;
    this.buf = "";
    return { leftover };
  }
}

/** Text that looks like an action marker but didn't parse as one. */
export const looksLikeMarker = (s: string) => /\[\[\s*(ops?|ui)\b|\[\[[a-z-]+\s*[:=]/i.test(s);

export const DESTRUCTIVE = (op: ParsedOps) => op.verb === "remove" || op.verb === "remove-idea" || (op.verb === "set-goal" && op.args.status === "killed");

const KINDS: RowKind[] = ["commitment", "kr", "goal", "idea"];

/** The row an op targets, if it names one. The verb decides which argument
 * that is: in promote-idea idea=5 goal=3 the goal is a link, and add-kr's
 * goal= is a parent, not a target. */
export function targetOf(op: ParsedOps): RowRef | null {
  if (op.verb.startsWith("add-") || op.verb === "load-week") return null;
  const suffix = op.verb.match(/-(idea|commitment|goal|kr)$/)?.[1] as RowKind | undefined;
  const kind = suffix ?? KINDS.find(k => op.args[k] !== undefined);
  if (!kind) return null;
  const v = op.args[kind];
  if (v === undefined) return { kind, id: NaN };
  return /^\d+$/.test(v) ? { kind, id: Number(v) } : { kind, id: NaN };
}

/** Missing or malformed arguments: what Mana's executeOps would drop silently. */
export function argProblem(op: ParsedOps): string | null {
  const a = op.args;
  const text = (a.text || a.title || "").trim();
  const id = (k: string) => a[k] !== undefined && /^\d+$/.test(a[k]!);
  const needText = (what: string) => (text ? null : `${what} needs the text`);
  switch (op.verb as AllowedVerb) {
    case "add-idea": return needText("adding to Parked");
    case "add-commitment": return needText("adding a task") ?? (a.goal !== undefined && !id("goal") ? "the goal id isn't a number" : null) ?? (a.week && !/^\d{4}-W\d{2}$/.test(a.week) ? `${a.week} isn't a week` : null);
    case "add-goal": return needText("adding a goal");
    case "add-kr": return !id("goal") ? "a key result needs its goal" : needText("adding a key result");
    case "rename-idea": return !id("idea") ? "renaming needs the row" : needText("renaming");
    case "rename-commitment": return !id("commitment") ? "renaming needs the row" : needText("renaming");
    case "rename-goal": return !id("goal") ? "renaming needs the row" : needText("renaming");
    case "rename-kr": return !id("kr") ? "renaming needs the row" : needText("renaming");
    case "remove-idea": case "hide-idea": case "show-idea": return id("idea") ? null : "that needs the row";
    case "promote-idea": return !id("idea") ? "that needs the row" : a.week && !/^\d{4}-W\d{2}$/.test(a.week) ? `${a.week} isn't a week` : a.goal !== undefined && !id("goal") ? "the goal id isn't a number" : null;
    case "carry-commitment": return !id("commitment") ? "moving needs the row" : a.week && !/^\d{4}-W\d{2}$/.test(a.week) ? `${a.week} isn't a week` : null;
    case "done": return id("commitment") || id("kr") ? null : "marking done needs the row";
    case "set-goal": {
      if (!id("goal")) return "that needs the goal";
      if (a.status && !["active", "paused", "shipped", "killed"].includes(a.status)) return `${a.status} isn't a goal status`;
      if (a.by && !/^\d{4}-\d{2}-\d{2}$/.test(a.by)) return `${a.by} isn't a date`;
      return a.status || a.title || a.north || a.by ? null : "set-goal needs something to set";
    }
    case "set-kr": return !id("kr") ? "that needs the key result" : a.by !== undefined && a.by !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(a.by) ? `${a.by} isn't a date` : a.title || a.text || "by" in a ? null : "set-kr needs a date or a title";
    case "remove": return id("commitment") || id("kr") || id("goal") || id("idea") ? null : "removing needs the row";
    case "load-week": return /^\d{4}-W\d{2}$/.test(a.value || a.week || "") ? null : "load-week needs a week like 2026-W43";
    default: return null;
  }
}

export interface PlanContext {
  message: string;
  /** Its previous reply in this conversation, as stored (with any notices). */
  lastReply: string | null;
  actionsEnabled: boolean;
  /** Title of a row by ref, for the guards' wording and the park check. */
  titleOf: (ref: RowRef) => string | null;
  /** Every row title he has, so a delete can check it named this row and not another. */
  titles?: string[];
}

export interface PlannedUnit {
  ops: ParsedOps[];
  /** add-idea + remove commitment with the same text: one park, undone together. */
  park: boolean;
}

export interface Refusal { body: string; reason: string }

export interface Plan { units: PlannedUnit[]; refused: Refusal[] }

const isBareYes = (m: string) => isYes(m) && m.trim().split(/\s+/).length <= 3;

const PARK_WORDS = /\b(park|parked|parking|later|someday|some day|back ?burner|shelve|aside|(to|in|into) (the )?ideas)\b/i;

/** The same row text, give or take case, quotes and a few words. */
function sameText(a: string, b: string): boolean {
  const x = squash(a), y = squash(b);
  return x === y || (Math.min(x.length, y.length) >= 8 && (x.includes(y) || y.includes(x)));
}

/** His message names this row more clearly than any other: "delete the expenses one". */
export function uniquelyNamed(message: string, title: string, titles: string[]): boolean {
  const said = new Set(contentWords(message));
  const score = (t: string) => contentWords(t).filter(w => said.has(w)).length;
  const mine = score(title);
  return mine > 0 && titles.filter(t => squash(t) !== squash(title)).every(t => score(t) < mine);
}

/** What runs and what's refused, for one reply's markers. */
export function planOps(bodies: string[], c: PlanContext): Plan {
  const plan: Plan = { units: [], refused: [] };
  if (!bodies.length) return plan;
  if (!c.actionsEnabled) {
    plan.refused.push(...bodies.map(body => ({ body, reason: "I can't change anything in the app yet." })));
    return plan;
  }
  const parsed: Array<{ body: string; op: ParsedOps | null }> = bodies.map(body => ({ body, op: parseOpsBody(body) }));
  const yes = isYes(c.message);
  const asked = isActionRequest(c.message);
  for (const { body, op } of parsed) {
    if (!op) { plan.refused.push({ body, reason: "I wrote an action I couldn't read, so nothing changed." }); continue; }
    if (!(ALLOWED_VERBS as readonly string[]).includes(op.verb)) { plan.refused.push({ body, reason: "I can't do that from here." }); continue; }
    if (!asked) { plan.refused.push({ body, reason: "I didn't change anything: it didn't sound like you asked me to." }); continue; }
    const problem = argProblem(op);
    if (problem) { plan.refused.push({ body, reason: `Nothing changed: ${problem}.` }); continue; }
    plan.units.push({ ops: [op], park: false });
  }

  // A park: add-idea plus removing a task with the same text, when he said
  // park (or later). Each remove pairs with any add whose text matches its
  // title, whatever their order, so "park those two" pairs both.
  if (PARK_WORDS.test(c.message)) {
    const used = new Set<PlannedUnit>();
    for (const r of plan.units.filter(u => u.ops[0]!.verb === "remove" && u.ops[0]!.args.commitment)) {
      const title = c.titleOf({ kind: "commitment", id: Number(r.ops[0]!.args.commitment) });
      const add = title ? plan.units.find(u => !used.has(u) && u.ops[0]!.verb === "add-idea" && sameText(u.ops[0]!.args.text || "", title)) : undefined;
      if (!add) continue;
      used.add(add);
      add.ops = [add.ops[0]!, r.ops[0]!];
      add.park = true;
      plan.units = plan.units.filter(u => u !== r);
    }
  }

  // Deleting, archiving and killing need the word with the row named (or
  // "this" for a single one), or a yes to the question that named the row.
  const negated = /\b(don'?t|do not|never|not)\b[^.?!]{0,20}\b(delete|remove|archive|kill)\b|^\s*(no|nope|nah)\b/i.test(c.message);
  const question = c.lastReply?.split("\n").reverse().find(l => /\?\s*$/.test(l.trim())) ?? "";
  const destructive = plan.units.filter(u => !u.park && DESTRUCTIVE(u.ops[0]!));
  const refusedTitles: string[] = [];
  plan.units = plan.units.filter(u => {
    if (!destructive.includes(u)) return true;
    const op = u.ops[0]!;
    const ref = targetOf(op);
    const title = ref ? c.titleOf(ref) : null;
    if (!title) return true; // the row isn't there; the journal says so
    const explicit = !negated && isExplicitDestroy(c.message) && (uniquelyNamed(c.message, title, c.titles ?? [title]) || (destructive.length === 1 && /\b(this|that|it)\b/i.test(c.message)));
    const confirmed = yes && !negated && destructive.length === 1 && /\b(delete|remove|archive|kill)\b[^?]*\?\s*$/i.test(question) && mentionsTitle(question.replace(/[*“”"]/g, ""), title);
    if (explicit || confirmed) return true;
    refusedTitles.push(title);
    plan.refused.push({ body: `ops: ${op.verb}`, reason: `${op.verb === "set-goal" ? "Archive" : "Delete"} *${title}*?` });
    return false;
  });
  // A park whose remove was refused would leave the task in two places: drop its add too.
  plan.units = plan.units.filter(u => !(u.ops[0]!.verb === "add-idea" && !u.park && refusedTitles.some(t => sameText(u.ops[0]!.args.text || "", t))));

  // A rename after a bare yes uses exactly the wording it showed (R10).
  const shown = c.lastReply ? proposedText(c.lastReply) : null;
  if (shown && isBareYes(c.message)) {
    plan.units = plan.units.filter(u => {
      const op = u.ops[0]!;
      if (!op.verb.startsWith("rename-") || squash(op.args.text || "") === squash(shown)) return true;
      plan.refused.push({ body: `ops: ${op.verb}`, reason: `Nothing renamed: that wasn't the wording I showed you (*${shown}*).` });
      return false;
    });
  }
  return plan;
}
