// The fast lane: a few exact commands the owl carries out itself, with no
// model turn, typed or spoken. A whole message that opens a pane goes
// straight there, the way the sidebar does; "come here", "sleep", "hop",
// "nod" and "fly" are its moves; "add task X", "park X" and, on Shopping,
// "add X" add a row the way its own pane does. Anything else, or anything it
// isn't sure of, goes to the model as before. Pure, so the grammar is tested
// without a browser.

import { EXTENSION_SCREENS } from "@/lib/screens";

/** The right pane's keys (RIGHT_PANE_MODES in Mana's mana-app.ts). */
export type PaneKey = "goals" | "grocery" | "finance" | "circle" | "learn" | "been-to" | "quran" | "office" | "publisher" | "canvas" | "members" | "notify" | "tools"
  | (string & {}); // an extension's screen (lib/screens.ts)
/** The Goals pane's tabs (Mana's planner-tabs.ts): Weekly, Parked and Goals. */
export type PlannerTab = "week" | "ideas" | "goals";

/** The moves he can ask for by name (a subset of OWL_MOVES in companion-stream.ts). */
export type FastMove = "come" | "sleepy" | "hop" | "nod" | "fly";

/** Where an add goes: a task this week, a parked idea, a Shopping item. */
export type AddTarget = "task" | "idea" | "shopping";

/** What matched. `rule` names it for the turn log; `note` is what it did, in words. An add's
 * `text` is his words for the row, as he said them. */
export type FastMatch =
  | { kind: "nav"; rule: string; note: string; pane: PaneKey; tab: PlannerTab | null; label: string }
  | { kind: "move"; rule: string; note: string; move: FastMove }
  | { kind: "add"; rule: string; target: AddTarget; text: string };

export interface FastContext {
  /** Projects, Publisher and Members are his alone. */
  owner: boolean;
  /** The right pane he's on: a bare "add X" is a Shopping item only on Shopping. */
  pane?: string;
  /** The open tasks the client has (the week on the Weekly tab). Parking one of them moves it,
   * which is the model's to do, so "park X" naming one goes there. */
  openTasks?: readonly string[];
}

/** A row's text: at most this many characters. */
export const MAX_ADD = 200;

interface Place { names: string[]; pane: PaneKey; tab?: PlannerTab; label: string; ownerOnly?: boolean }

/** What he may call each pane. The Goals pane opens on the tab he names. */
const PLACES: Place[] = [
  { names: ["goals"], pane: "goals", tab: "goals", label: "Goals" },
  { names: ["weekly", "this week", "week"], pane: "goals", tab: "week", label: "Weekly" },
  { names: ["parked", "parked ideas", "ideas"], pane: "goals", tab: "ideas", label: "Parked" },
  { names: ["shopping", "shopping list", "grocery", "grocery list", "groceries"], pane: "grocery", label: "Shopping" },
  { names: ["finance", "finances", "money", "budget"], pane: "finance", label: "Finance" },
  { names: ["circles", "circle", "people"], pane: "circle", label: "Circles" },
  { names: ["learn", "learning"], pane: "learn", label: "Learn" },
  { names: ["been to", "travel", "travels"], pane: "been-to", label: "Been to" },
  { names: ["quran", "the quran", "qur'an", "kuran", "koran", "mushaf"], pane: "quran", label: "Quran" },
  { names: ["projects", "my projects", "project list", "apps", "app catalogue"], pane: "office", label: "Projects", ownerOnly: true },
  { names: ["publisher"], pane: "publisher", label: "Publisher", ownerOnly: true },
  { names: ["notes", "note"], pane: "canvas", label: "Notes" },
  { names: ["members", "guests"], pane: "members", label: "Members", ownerOnly: true },
  { names: ["notifications", "notification", "notifs", "bell"], pane: "notify", label: "Notifications" },
  { names: ["tools"], pane: "tools", label: "Tools" },
  // The extensions' screens, by the names each gives (lib/screens.ts).
  ...EXTENSION_SCREENS.filter((s) => s.spokenNames?.length).map((s): Place => ({ names: s.spokenNames!, pane: s.key, label: s.label, ...(s.ownerOnly ? { ownerOnly: true } : {}) })),
];
const BY_NAME = new Map(PLACES.flatMap(p => p.names.map(n => [n, p] as const)));
// Longest first, so "parked ideas" wins over "parked".
const NAMES = [...BY_NAME.keys()].sort((a, b) => b.length - a.length).map(n => n.replace(/ /g, "\\s+")).join("|");

/** Its moves, by the exact words for them. */
const MOVES: Array<{ words: string[]; move: FastMove; note: string }> = [
  { words: ["come here", "come over", "come", "move to my cursor"], move: "come", note: "Came over." },
  { words: ["go to sleep", "sleep"], move: "sleepy", note: "Got sleepy." },
  { words: ["hop"], move: "hop", note: "Hopped." },
  { words: ["nod"], move: "nod", note: "Nodded." },
  { words: ["fly"], move: "fly", note: "Flew." },
];
const BY_WORDS = new Map(MOVES.flatMap(m => m.words.map(w => [w, m] as const)));
const MOVE_WORDS = [...BY_WORDS.keys()].sort((a, b) => b.length - a.length).map(w => w.replace(/ /g, "\\s+")).join("|");

/** "Can you", "please": a polite request is still the request. */
const POLITE = String.raw`(?:(?:can|could|would|will) you\s+)?(?:please\s+)?`;
const END = String.raw`(?:\s+for me)?(?:\s+please)?$`;
const NAV = new RegExp(String.raw`^${POLITE}(?:open(?: up)?|show(?: me)?|go to|switch to|take me to|bring up|navigate to)\s+(?:(?:my|the)\s+)?(${NAMES})(?:\s+(?:tool|app|pane|tab))?${END}`, "i");
const MOVE = new RegExp(String.raw`^${POLITE}(${MOVE_WORDS})${END}`, "i");

const POLITE_ADD = String.raw`(?:(?:can|could|would|will) you[,\s]+)?(?:please[,\s]+)?`;
/** Between the command and his words: a space, a colon or a comma (dictation writes "Add task, call the bank."). */
const SEP = String.raw`(?:\s*[:,]\s*|\s+)`;
const ADDS: Array<{ re: RegExp; target: AddTarget }> = [
  { re: new RegExp(String.raw`^${POLITE_ADD}(?:add(?:\s+weekly)?\s+task|new\s+task|add\s+commitment)${SEP}(.+)$`, "i"), target: "task" },
  { re: new RegExp(String.raw`^${POLITE_ADD}task\s*:\s*(.+)$`, "i"), target: "task" },
  { re: new RegExp(String.raw`^${POLITE_ADD}(?:park|add\s+parked|add\s+idea|add\s+to\s+parked)${SEP}(.+)$`, "i"), target: "idea" },
];
/** On Shopping, plain "add X". */
const BARE_ADD = new RegExp(String.raw`^${POLITE_ADD}add${SEP}(.+)$`, "i");

/** "this", "that one", "it for later": he means something on screen, which the model sees and this doesn't. */
const DEICTIC = /^(?:this|that|it|these|those|them)(?:\s+(?:one|ones|task|tasks|item|items|idea|ideas|thing|things|row))?(?:\s+(?:for now|for later|too|as well|please))?$/i;
/** Where it should go, at the end ("milk to the list", "call mom next week") or the start ("to buy a lamp"): the model reads that. */
const DESTINATION = /(?:\s(?:to|into|in|on|onto|for)\s+(?:(?:the|my|our|this|next|last|that)\s+)*(?:week|weekly|parked|ideas?|shopping(?:\s+list)?|grocer(?:y|ies)(?:\s+list)?|to[-\s]?buy(?:\s+list)?|list|goals?|tasks?|planner|pantry|backlog)|\s(?:next|last)\s+week)$|^to\s/i;
/** One of his rows by description ("the expenses one", "my launch task", "the usual"): parking it
 * moves it, and on Shopping it's an item he already has. A task's words are only ever a new task. */
const REFERENCE = /^(?:the|this|that|these|those|my|our|it)\b|\b(?:one|ones|task|tasks|item|items)$/i;
/** On Shopping, "add a task ..." or "add new idea ...": not groceries. */
const NOT_SHOPPING = /^(?:(?:a|an|new|weekly|my|the)\s+)*(?:tasks?|commitments?|ideas?|parked|notes?|goals?|reminders?|key results?)\b/i;

const wordsOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();

/** His words for the row, or null when the model should take it: empty, too long, or not plainly new. */
function addText(raw: string, target: AddTarget, ctx: FastContext): string | null {
  const text = raw.trim().replace(/[\s.!,;:]+$/, "");
  if (!text || text.length > MAX_ADD || DEICTIC.test(text) || DESTINATION.test(text)) return null;
  if (target === "shopping" && NOT_SHOPPING.test(text)) return null;
  if (target !== "task" && REFERENCE.test(text)) return null;
  if (target === "idea") {
    const mine = ` ${wordsOf(text)} `;
    if ((ctx.openTasks ?? []).some(t => { const w = wordsOf(t); return !!w && (` ${w} `.includes(mine) || mine.includes(` ${w} `)); })) return null;
  }
  return text;
}

/** The words alone: no commas, no closing punctuation, one space between words. */
function plain(message: string): string {
  return message.replace(/,/g, " ").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "").trim();
}

/** The fast lane's command in this message, or null: the model takes it. */
export function matchFastLane(message: string, ctx: FastContext): FastMatch | null {
  const words = plain(message);
  const nav = NAV.exec(words);
  const place = nav ? BY_NAME.get(nav[1]!.toLowerCase().replace(/\s+/g, " ")) : undefined;
  if (place && (!place.ownerOnly || ctx.owner)) {
    return { kind: "nav", rule: `nav:${place.pane}${place.tab ? `:${place.tab}` : ""}`, note: `Opened ${place.label}.`, pane: place.pane, tab: place.tab ?? null, label: place.label };
  }
  const move = MOVE.exec(words);
  const m = move ? BY_WORDS.get(move[1]!.toLowerCase().replace(/\s+/g, " ")) : undefined;
  if (m) return { kind: "move", rule: `move:${m.move}`, note: m.note, move: m.move };
  // A question is never a command to add something.
  const said = message.replace(/\s+/g, " ").trim();
  if (said.includes("?")) return null;
  for (const a of ADDS) {
    const hit = a.re.exec(said);
    if (!hit) continue;
    const text = addText(hit[1]!, a.target, ctx);
    return text ? { kind: "add", rule: `add:${a.target}`, target: a.target, text } : null;
  }
  const bare = ctx.pane === "grocery" ? BARE_ADD.exec(said) : null;
  const item = bare ? addText(bare[1]!, "shopping", ctx) : null;
  return item ? { kind: "add", rule: "add:shopping", target: "shopping", text: item } : null;
}

/** The ISO week of a day in his time ("2026-W43"), as Mana's planner names weeks. */
export function isoWeekOf(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const week = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** What an add says in the bubble (`shown`) and in his conversation (`did`). `week` is the week it
 * went to when that isn't this one; `list` is the Shopping list. */
export function addNotes(target: AddTarget, text: string, where: { week?: string | null; current?: string; list?: "grocery" | "buy" } = {}): { shown: string; did: string } {
  if (target === "task") {
    const w = where.week && where.current && where.week !== where.current
      ? `week ${Number(where.week.split("-W")[1])}${where.week.slice(0, 4) === where.current.slice(0, 4) ? "" : ` of ${where.week.slice(0, 4)}`}` : null;
    return w ? { shown: `Added to ${w}: ${text}`, did: `Added task to ${w}: ${text}` } : { shown: `Added: ${text}`, did: `Added task: ${text}` };
  }
  const list = target === "idea" ? "Parked" : where.list === "buy" ? "To buy" : "Shopping";
  return { shown: `Added to ${list}: ${text}`, did: `Added to ${list}: ${text}` };
}
