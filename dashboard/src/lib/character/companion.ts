// Mana, the in-app companion: one exchange at a time, from any pane.
//
// A turn:
//   1. read the day so far (Mana's chat history) and pick the model session:
//      the warm one, or a new one after a rotation (extract first)
//   2. build the package: self-memory, where he is, his screen, Mana's
//      memory of him, his goals only if he asked, the last exchanges on a
//      session's first turn, and his local time (with how long it's been,
//      when he's coming back after a break)
//   3. stream the reply; markers are held back from the bubble
//   4. run the markers as one guarded plan: allowlisted verbs, only when
//      he asked, deletes only when he said so, every change journaled
//      with its undo; a pointing gesture only in a review he asked for
//   5. say what actually happened: the action notes come from the journal,
//      and a reply that claims an action that didn't run gets corrected
//   6. store the exchange, count it toward the session, re-arm idle
//      extraction, hand his words to Mana's memory of him, log the turn
//
// The fast lane (the client's fast-lane.ts) answers a few exact commands
// without a turn: opening a pane, a move, adding a task, a parked idea or a
// Shopping item. It reports each to recordFast, so the day's conversation
// holds it as a [did] line like any action, and the turn log holds its time.
// A short model turn the fast lane could have answered is marked in the log
// (fastCandidate), so its grammar grows from what he actually says.
//
// A Workshop agent's doc rides along only when he talks about that agent,
// and a change to it is a draft he approves (companion-docs.ts): a bare yes
// right after the draft applies it without another model turn. His notes:
// it opens one he asks for, and publishing one to his blog waits for a tap
// on the bubble's button, never a typed yes (companion-notes.ts).
import { createHash } from "node:crypto";
import path from "node:path";
import type { Character } from "./character";
import { aboutBlock, estimateTokens, truncateTokens } from "./context";
import { asksDocChange, asksNoteChange, DocDesk, DocEditStream, draftSummary, isBareYes, NOTE_EDITING, type AgentDocs, type NoteFiles, type Opened, type PendingDraft } from "./companion-docs";
import { aboutShopping, parseShopping, shoppingBlock, shoppingRows, shoppingTitle, type ShoppingStore } from "./companion-grocery";
import { ReplyStream } from "./companion-reply";
import { askedForNoteMutation, namedNote, noteLibrary, NOTE_CRUD_ACTIONS, parseNoteMutation } from "./companion-note-crud";
import { pastExchangeBlock } from "./companion-history";
import { ActionJournal, type UnitResult } from "./companion-journal";
import { fastCandidate, TurnLog, type TurnRecord } from "./companion-log";
import { aboutNotes, asksOpen, asksPublish, asksUnpublish, NOTE_ACTIONS, NoteDesk, parseNoteOp, type NotesBlog, type PendingConfirm } from "./companion-notes";
import { MarkerStream, parsePoint, planOps, type Marker } from "./companion-ops";
import { companionSystemPrompt, earlierBlock, goalsBlock, localDay, noteBlock, nowBlock, pointerBlock, quoteText, screenBlock, screenRows, sinceWords, turnPackage, whereBlock, type ScreenRow } from "./companion-prompt";
import { reviewData, PointingLog, type ReviewData } from "./companion-review";
import { DEFAULT_ROTATION, SessionRotator, splitForRotation, type RotationTuning } from "./companion-session";
import { claimsAction, hasTally, isActionRequest, isReviewRequest, isTaskMessage, mentionsPlanner, offers, refersToScreen, sentenceCount } from "./companion-text";
import type { ActionNote, CompanionEvent, ConfirmNote, Mood, Move, LiveAgentEvent, NoteChoices, Planner, RowRef, RunModel, ScreenTouch, StoredTurn, Transcript, ViewState } from "./companion-types";
import { MOODS, MOVES } from "./companion-types";
import { OWNER } from "../owner";
import type { IdleExtractor } from "./mana";

export interface CompanionOptions {
  character: Character;
  runModel: RunModel;
  transcript: Transcript;
  /** Mana's planner. Without one the companion only talks (phase 1). */
  planner?: Planner | null;
  /** Shared Grocery and To buy data. */
  shopping?: ShoppingStore | null;
  /** Actions on Goals, Weekly and Parked. Defaults to on when there's a planner. */
  actions?: boolean;
  /** Where the journal, turn log, pointing ledger and sessions live. Null: memory only. */
  dataDir: string | null;
  /** What it calls him. A function is read every turn; a warm model session keeps the prompt it started with. */
  operatorName?: string | (() => string);
  /** The Workshop's agent docs. With actions on, it may draft a change to one when he asks. */
  agentDocs?: AgentDocs | null;
  /** Mana's publishLive for the owner: rows flash, the planner follows. */
  publish?: (ev: LiveAgentEvent) => void;
  /** His notes (the notes pane), by file under Notes/. It reads the open one into a turn and, with actions on, drafts changes to it. */
  notes?: NoteFiles | null;
  /** Owner-scoped lookup of an exact inbox or Workshop message. Never trust its client preview. */
  messageSource?: (touch: ScreenTouch) => string | null | Promise<string | null>;
  /** His blog. With actions on, it offers to publish or unpublish a note, and does it when he taps the button. */
  blog?: NotesBlog | null;
  /** Mana's captureTurn: what he says goes to Mana's memory of him. */
  captureAboutHim?: (message: string, id: string) => void;
  /** Re-armed after every exchange (extraction after 30 quiet minutes). */
  idle?: Pick<IdleExtractor, "touch"> | null;
  now?: () => number;
  /** His time zone: a day's conversation is his day. */
  timeZone?: string;
  rotation?: Partial<RotationTuning>;
  memoryBudgetTokens?: number;
  aboutBudgetTokens?: number;
  /** No word from the model for this long and the turn ends with "can't reach Mana". */
  stallMs?: number;
  /** Starts a session's model process ahead of its first turn (mentor.ts's
   * prewarmPersistentTurn in Mana), so that turn isn't a cold start. */
  prewarmModel?: (s: { sessionId: string; resume: boolean; systemPrompt: string }) => void;
}

export interface TurnInput { message: string; view?: ViewState | null; signal?: AbortSignal }

/** What the fast lane did on the client (POST /api/companion/fast). */
export interface FastAction {
  kind: "nav" | "move" | "add" | "undo";
  /** What it did, in words: "Opened Finance.", "Added task: X", "Undone: Added task: X". */
  note: string;
  /** The rule that matched ("nav:finance", "add:task"). */
  matched: string;
  /** The client's time from his send to done. */
  ms: number;
  /** What he said. An undo is a tap, with no words. */
  message?: string;
}

export const MAX_MESSAGE = 2000;
const UNREACHABLE = "Can't reach Mana right now.";
const VIEW_OF: Record<RowRef["kind"], LiveAgentEvent["view"]> = { goal: "goals", kr: "goals", commitment: "week", idea: "ideas" };
const KIND_WORD: Record<RowRef["kind"], string> = { goal: "goal", kr: "key result", commitment: "task", idea: "parked item" };

export { localDay };

const ROW_KEY = /^[a-z][a-z-]{0,23}:\d{1,12}$/;
/** A note's file under Notes/: a bare name, never a path. */
const NOTE_FILE = /^(?!\.)[^/\\\0"<>]{1,200}\.md$/;
/** The paragraph he dropped it on, whole: enough to find it in the note. */
export const MAX_FOCUS = 2000;

/** The system prompt's fingerprint: a session started on other instructions is replaced. */
const promptPrint = (systemPrompt: string) => createHash("sha1").update(systemPrompt).digest("hex").slice(0, 12);

/** What its body did for a reply: the first mood and move markers, each sent once. */
interface Face { mood: boolean; move: boolean; shown: string | null }

/** The reply's mood and move, once each, as soon as its marker has streamed:
 * its face reacts while it talks, not after. `shown` names what he saw. */
function* faceEvents(markers: Marker[], sent: Face): Generator<CompanionEvent> {
  if (!sent.mood) {
    const mood = markers.find(m => m.type === "mood")?.body.trim().toLowerCase();
    if (mood !== undefined) {
      sent.mood = true;
      if ((MOODS as readonly string[]).includes(mood)) {
        // Calm plays nothing, so it isn't an answer on its own.
        if (mood !== "calm") sent.shown ??= `a ${mood} face`;
        yield { type: "mood", mood: mood as Mood };
      }
    }
  }
  if (!sent.move) {
    const move = markers.find(m => m.type === "move")?.body.trim().toLowerCase();
    if (move !== undefined) {
      sent.move = true;
      if ((MOVES as readonly string[]).includes(move)) {
        sent.shown = `the ${move} move`;
        yield { type: "move", move: move as Move };
      }
    }
  }
}

/** A row key and its visible text from the client, bounded; null when it carries neither. */
export function parseTouch(v: unknown, max: number): ScreenTouch | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const key = typeof o.key === "string" && ROW_KEY.test(o.key) ? o.key : null;
  const text = typeof o.text === "string" ? o.text.replace(/\s+/g, " ").trim().slice(0, max) : "";
  const thread = Number.isSafeInteger(o.thread) && Number(o.thread) > 0 ? Number(o.thread) : null;
  return key || text ? { key, text, ...(thread ? { thread } : {}) } : null;
}

/** Validates the view the client sends; anything odd becomes null. */
export function parseView(v: unknown): ViewState | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.pane !== "string" || !o.pane) return null;
  const tab = o.tab === "week" || o.tab === "ideas" || o.tab === "goals" ? o.tab : null;
  const week = typeof o.week === "string" && /^\d{4}-W\d{2}$/.test(o.week) ? (o.week as ViewState["week"]) : null;
  const summary = typeof o.summary === "string" ? o.summary.slice(0, 400) : null;
  const note = typeof o.note === "string" && NOTE_FILE.test(o.note) ? o.note : null;
  const focus = parseTouch(o.focus, MAX_FOCUS), highlight = parseTouch(o.highlight, 1000), touched = parseTouch(o.touched, 200);
  return { pane: o.pane.slice(0, 40), tab, week, summary, ...(o.shoppingList === "grocery" || o.shoppingList === "buy" ? { shoppingList: o.shoppingList } : {}), ...(note ? { note } : {}), ...(focus ? { focus } : {}), ...(highlight ? { highlight } : {}), ...(touched ? { touched } : {}) };
}

/** Validates what the client says the fast lane did; anything odd is null (a 400). One line of
 * at most 300 characters, so it can't pose as more than one line of his conversation. */
export function parseFast(v: unknown): FastAction | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const kind = o.kind;
  if (kind !== "nav" && kind !== "move" && kind !== "add" && kind !== "undo") return null;
  const line = (x: unknown, max: number) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const note = line(o.note, 300), message = line(o.message, MAX_MESSAGE);
  const matched = typeof o.matched === "string" && /^[a-z][a-z0-9:._-]{0,59}$/i.test(o.matched) ? o.matched : "";
  const ms = typeof o.ms === "number" && Number.isFinite(o.ms) && o.ms >= 0 ? Math.round(Math.min(o.ms, 600_000)) : null;
  if (!note || !matched || ms === null || (kind !== "undo" && !message)) return null;
  return { kind, note, matched, ms, ...(kind !== "undo" ? { message } : {}) };
}

const APP_LINE = /^\[(did|app)\] /;
const appLines = (stored: string | null) => (stored ?? "").split("\n").filter(l => APP_LINE.test(l));
/** The titles the app's own lines name: "[did] Undone: Added: test task" names "test task". */
const appTitles = (lines: string[]) => lines.map(l => l.replace(APP_LINE, "").split(": ").at(-1)!.replace(/\.$/, "").trim()).filter(t => t.length > 2);

/** The exchanges without the app's own lines, for a turn that isn't about
 * his planner: an action from earlier, and his request for it, is history
 * there, not news. A reply that was only app lines goes with its request. */
export function withoutAppNews<T extends { role: "user" | "assistant"; text: string }>(turns: T[]): T[] {
  const out: T[] = [];
  for (const t of turns) {
    if (t.role === "user") { out.push(t); continue; }
    const text = t.text.split("\n").filter(l => !APP_LINE.test(l)).join("\n").trim();
    if (text) out.push({ ...t, text });
    else if (out.at(-1)?.role === "user") out.pop();
  }
  return out;
}

export class Companion {
  readonly character: Character;
  readonly rotator: SessionRotator;
  private activeShopping = false;
  readonly journal: ActionJournal | null;
  /** The open agent doc and the drafts waiting for his yes. */
  readonly desk: DocDesk | null;
  /** Finding his notes, and a publish waiting for his tap. */
  readonly noteDesk: NoteDesk | null;
  readonly pointing: PointingLog;
  readonly log: TurnLog;
  private o: CompanionOptions;
  private now: () => number;
  private actions: boolean;
  /** The note each warm session was last given whole, as file and hash, so an unchanged note isn't sent again. */
  private notesSent = new Map<string, string>();
  /** A yes belongs to the subject that produced its proposal. */
  private subjects = new Map<string, string>();
  /** Fires when he's been quiet long enough that his next message opens a new session. */
  private awayTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(o: CompanionOptions) {
    this.o = o;
    this.character = o.character;
    this.now = o.now ?? Date.now;
    this.actions = o.actions ?? !!o.planner;
    const file = (name: string) => (o.dataDir ? path.join(o.dataDir, name) : null);
    this.rotator = new SessionRotator(file("sessions.json"), (conversation, through) => this.extractThrough(conversation, through), { ...DEFAULT_ROTATION, ...o.rotation });
    this.journal = o.planner ? new ActionJournal(o.planner, { file: file("journal.jsonl"), now: this.now, docs: o.agentDocs ?? null, notes: o.notes ?? null, shopping: o.shopping ?? null }) : null;
    this.desk = this.actions && this.journal && (o.agentDocs || o.notes) ? new DocDesk(o.agentDocs ?? null, this.now, o.notes ?? null) : null;
    this.noteDesk = this.actions && this.journal && o.notes ? new NoteDesk(o.notes, o.blog ?? null, this.now) : null;
    this.pointing = new PointingLog(file("pointing.json"));
    this.log = new TurnLog(file("turns.jsonl"));
  }

  conversationFor(ms = this.now()): string {
    return `companion:${localDay(ms, this.o.timeZone)}`;
  }

  get systemPrompt(): string { return this.promptFor(false); }

  private promptFor(shopping: boolean): string {
    const name = typeof this.o.operatorName === "function" ? this.o.operatorName() : this.o.operatorName;
    return companionSystemPrompt(name || OWNER.firstName, { actions: this.actions, shopping }) + (this.noteDesk && this.o.notes?.create ? "\nNotes capability: you can create, read, update, rename and delete his notes when he asks. Follow the current note-writing instructions; older replies about missing Notes access are obsolete." : "");
  }

  /** Starts the model process his next message will use, so it isn't a cold
   * start (about 0.8 s, on 40% of turns in Oct 2026): at boot, as soon as a
   * session fills up, and once he's been away long enough that his next
   * message opens a new one. */
  async warmNext(): Promise<void> {
    if (!this.o.prewarmModel) return;
    const ms = this.now();
    const systemPrompt = this.promptFor(this.activeShopping);
    const next = await this.rotator.next(this.conversationFor(ms), new Date(ms).toISOString(), promptPrint(systemPrompt));
    this.o.prewarmModel({ ...next, systemPrompt });
  }

  private armAway(): void {
    if (!this.o.prewarmModel) return;
    if (this.awayTimer) clearTimeout(this.awayTimer);
    this.awayTimer = setTimeout(() => { this.awayTimer = null; void this.warmNext().catch(() => {}); }, this.rotator.t.awayMs + 1000);
    this.awayTimer.unref?.();
  }

  private async extractThrough(conversation: string, through: number): Promise<unknown> {
    const turns = (await this.o.transcript.turns(conversation)).slice(0, through);
    if (!turns.length) return null;
    return this.character.recordConversation({ conversation, turns: turns.map(t => ({ role: t.role, text: t.text })) });
  }

  private titleOf(ref: RowRef): string | null {
    const p = this.o.planner;
    if (!p) return null;
    const id = this.journal?.resolve(ref.kind, ref.id) ?? ref.id;
    if (ref.kind === "commitment") return p.commitment(id)?.title ?? null;
    if (ref.kind === "idea") return p.ideas().find(i => i.id === id)?.text ?? null;
    if (ref.kind === "goal") return p.goals().find(g => g.id === id)?.title ?? null;
    for (const g of p.goals()) { const k = p.keyResults(g.id).find(k => k.id === id); if (k) return k.title; }
    return null;
  }

  /** A planner row in words with its state, by its data-row-key ("commit:12"):
   * `commitment 12: "Review goals" (open, week 2026-W42, goal 3)`. Null for other keys. */
  private describeKey(key: string): string | null {
    const p = this.o.planner;
    const m = /^(goal|kr|commit|idea):(\d+)$/.exec(key);
    if (!p || !m) return null;
    const id = Number(m[2]);
    const q = (s: string) => quoteText(s, 140);
    if (m[1] === "commit") {
      const c = p.commitment(id);
      return c ? `commitment ${c.id}: ${q(c.title)} (${c.done ? "done" : "open"}, week ${c.week}${c.goal_id ? `, goal ${c.goal_id}` : ""})` : null;
    }
    if (m[1] === "idea") {
      const i = p.ideas().find(x => x.id === id);
      return i ? `idea ${i.id}: ${q(i.text)} (parked${i.hidden ? ", hidden" : ""})` : null;
    }
    if (m[1] === "goal") {
      const g = p.goals().find(x => x.id === id);
      return g ? `goal ${g.id}: ${q(g.title)} (${g.status}${g.target_date ? `, by ${g.target_date}` : ""})` : null;
    }
    for (const g of p.goals()) {
      const k = p.keyResults(g.id).find(x => x.id === id);
      if (k) return `kr ${k.id} of goal ${g.id}: ${q(k.title)} (${k.done ? "done" : "open"}${k.target_date ? `, by ${k.target_date}` : ""})`;
    }
    return null;
  }

  /** What he showed it, in words: the planner row when it is one, else the text he saw there. */
  private async touchText(t: ScreenTouch | null | undefined, max: number): Promise<string | null> {
    if (!t) return null;
    if (t.key && /^(message|chat):/.test(t.key)) {
      const source = await this.o.messageSource?.(t);
      // Quotes and tag brackets in source text cannot end the context wrapper.
      return source ? JSON.stringify(source.length > 24000 ? `${source.slice(0, 24000)}\n[Message continues beyond this excerpt.]` : source).replace(/</g, "\\u003c").replace(/>/g, "\\u003e") : null;
    }
    if (t.key?.startsWith("grocery:")) {
      const row = this.o.shopping && shoppingRows(this.o.shopping).find(r => `grocery:${r.id}` === t.key);
      return row ? `Shopping item ${row.id} list=${row.list} status=${row.status}: ${quoteText(shoppingTitle(row), max)}` : null;
    }
    const row = t.key ? this.describeKey(t.key) : null;
    if (row) return row;
    if (t.key && /^(goal|kr|commit|idea):/.test(t.key)) return null;
    if (!t.text) return null;
    return `${t.key ? `a ${t.key.split(":")[0]} row: ` : ""}${quoteText(t.text, max)}`;
  }

  /** Every title on his planner (active goals, KRs, this week's open tasks, parked), for the audit's mention check. */
  private plannerTitles(): string[] {
    const p = this.o.planner;
    if (!p) return [];
    const goals = p.goals().filter(g => g.status === "active");
    return [
      ...goals.map(g => g.title),
      ...goals.flatMap(g => p.keyResults(g.id).filter(k => !k.done).map(k => k.title)),
      ...p.commitments(p.isoWeek()).filter(c => !c.done).map(c => c.title),
      ...p.ideas().filter(i => !i.hidden).map(i => i.text),
    ];
  }

  async *turn(input: TurnInput): AsyncGenerator<CompanionEvent> {
    const t0 = this.now();
    // Latency is wall-clock time; t0 is the companion's clock, which a simulation may hold still.
    const w0 = Date.now();
    const message = String(input.message ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE);
    if (!message) { yield { type: "error", error: "Say something first." }; return; }
    const view = input.view ?? null;
    const at = new Date(t0).toISOString();
    const conversation = this.conversationFor(t0);
    // Resolve a pinned source before any pending approval or pointing state changes.
    const sittingOn = await this.touchText(view?.focus, MAX_FOCUS);
    if (view?.focus?.key && !sittingOn) {
      yield { type: "error", error: "I can’t load the item you placed me on. Drop me onto it again." };
      yield { type: "done", conversation, firstTokenMs: null, ms: Date.now() - w0 };
      return;
    }
    const history: StoredTurn[] = await this.o.transcript.turns(conversation);
    const subject = JSON.stringify([view?.focus?.key ?? null, view?.focus?.thread ?? null, view?.note ?? null, view?.focus?.key ? null : view?.focus?.text ?? null]);
    const changedSubject = this.subjects.has(conversation) && this.subjects.get(conversation) !== subject;
    this.subjects.set(conversation, subject);
    const lastReply = [...history].reverse().find(t => t.role === "assistant")?.text ?? null;
    const planner = this.o.planner ?? null;
    await this.pointing.load();
    if (this.pointing.pending?.conversation === conversation) await this.pointing.answered(message, at);

    // A bare yes right after a drafted doc change applies exactly what it showed.
    const awaiting = this.desk?.awaitingYes(conversation, history.length);
    if (awaiting && !changedSubject && isBareYes(message)) {
      yield* this.approve(awaiting.id, { message, at, conversation, w0 });
      return;
    }
    // A typed yes to a publish: going public takes the button.
    const confirming = this.noteDesk?.awaiting(conversation, history.length);
    if (confirming && !changedSubject && isBareYes(message)) {
      yield* this.tapToConfirm(confirming, { message, at, conversation, w0 });
      return;
    }

    // What's on his screen, only when he points at something or his message
    // is about it (the spec's open question 3: rows riding along with small
    // talk tempted it to bring them up), and his goals if he asked.
    // Highlighting text or dragging it onto a row is pointing; a recent click
    // on a row only counts when his words refer to the screen.
    const showed = !!(view?.focus || view?.highlight);
    const deictic = isActionRequest(message) || refersToScreen(message);
    const aboutScreen = !!planner && (showed || deictic || isTaskMessage(message, this.plannerTitles()));
    const hl = view?.highlight?.text ? view.highlight : null;
    const hlRow = hl?.key ? this.describeKey(hl.key) ?? `a ${hl.key.split(":")[0]} row` : null;
    const pointer = pointerBlock({
      highlight: hl ? `${quoteText(hl.text, 1000)}${hlRow ? `, in ${hlRow}` : ""}` : null,
      sittingOn,
      touched: showed || deictic ? await this.touchText(view?.touched, 200) : null,
    });
    const rows: ScreenRow[] = planner && this.actions && aboutScreen ? screenRows(view, { goals: planner.goals(), keyResults: id => planner.keyResults(id), commitments: w => planner.commitments(w), ideas: planner.ideas(), week: planner.isoWeek() }) : [];
    const activeList = view?.shoppingList ?? "grocery";
    // Keep current actionable rows ahead of used history in the bounded block.
    const rank = { shopping: 0, pantry: 1, used: 2 };
    const inventory = this.o.shopping ? shoppingRows(this.o.shopping).sort((a, b) =>
      Number(b.list === activeList) - Number(a.list === activeList) || rank[a.status] - rank[b.status]) : [];
    const shoppingShown = this.o.shopping && aboutShopping(message, view, inventory) ? inventory.slice(0, 160) : [];
    const shoppingContext = this.o.shopping && aboutShopping(message, view, inventory)
      ? shoppingBlock(inventory, view?.shoppingList ?? "grocery") : "";
    // Capability instructions only accompany relevant turns. The existing
    // prompt fingerprint rotates sessions when the capability mode changes.
    this.activeShopping = !!shoppingContext;
    const systemPrompt = this.promptFor(this.activeShopping);
    const review = !!planner && this.actions && isReviewRequest(message) && !(shoppingContext && view?.pane === "grocery" && !/\b(goals?|tasks?|week|planner|commitments?|key results?)\b/i.test(message));
    const rd: ReviewData | null = review ? await reviewData(planner!, this.character, this.pointing, { includeParked: view?.tab === "ideas" || /\bpark(ed|ing)?\b/i.test(message) }) : null;
    // One Workshop agent's instructions, only when he's talking about that agent.
    const opened: Opened = this.desk ? await this.desk.open(conversation, message, view?.pane ?? null) : null;
    // The note he has open, whole, so what he shows it comes with its surroundings.
    const noteFile = view?.note && NOTE_FILE.test(view.note) && this.o.notes ? view.note : null;
    const noteText = noteFile ? await this.o.notes!.read(noteFile).catch(() => null) : null;
    const noteActs = !!this.noteDesk && (view?.pane === "canvas" || !!noteFile || aboutNotes(message));
    const library = noteActs ? await noteLibrary(this.o.notes!, message, noteFile, noteText) : null;
    if (view?.focus && view.note && noteText === null) {
      yield { type: "error", error: "I can’t load the note you placed me on. Open it and try again." };
      yield { type: "done", conversation, firstTokenMs: null, ms: Date.now() - w0 };
      return;
    }

    // The session, and what a fresh one needs to carry.
    if (this.awayTimer) { clearTimeout(this.awayTimer); this.awayTimer = null; }
    const begin = await this.rotator.begin(conversation, history.length, at, promptPrint(systemPrompt));
    const beginMs = Date.now() - w0;
    // A warm session already holds the note it was given; only a change sends it again.
    const noteKey = noteFile && noteText !== null ? `${noteFile}:${createHash("sha1").update(noteText).digest("hex")}` : null;
    // Opening and publishing his notes, on the notes pane or when he talks about them.
    const note = [
      noteKey ? noteBlock(noteFile!, noteText!, begin.resume && this.notesSent.get(begin.sessionId) === noteKey) : "",
      noteKey && this.desk?.notes && !this.o.notes?.create ? NOTE_EDITING : "",
      noteActs ? NOTE_ACTIONS : "",
      library?.block ?? "",
      noteActs && this.o.notes?.create ? NOTE_CRUD_ACTIONS : "",
    ].filter(Boolean).join("\n\n");
    // Back after a break: how long it's been, in his time. A break that long
    // also opened a new session (begin), so the old thread isn't resumed.
    const seen = [history.at(-1)?.at, begin.lastAt].map(x => Date.parse(x ?? "")).filter(Number.isFinite);
    const lastMs = seen.length ? Math.max(...seen) : null;
    const away = lastMs !== null && t0 - lastMs >= this.rotator.t.awayMs ? sinceWords(lastMs, t0, this.o.timeZone) : null;
    let recent: StoredTurn[] = [], unsaved: StoredTurn[] = [], omitted = 0;
    if (begin.fresh && history.length) {
      const split = splitForRotation(history, this.rotator.t.carryExchanges);
      const extracted = this.character.store.state.extracted[conversation] ?? 0;
      // Extraction ran late (or failed): carry what isn't in memory yet as text.
      const pending = split.older.slice(extracted);
      recent = split.recent;
      unsaved = pending.slice(-16);
      omitted = pending.length - unsaved.length;
    }
    const carriedUnsaved = unsaved.length;
    // What the app did in this session, an undo he clicked included. It
    // rides along only when he's talking about his planner (or names a row it
    // changed): as news in small talk it invites "heads up, that got undone",
    // which a live turn said on 2026-10-18 to "finally! good to see you".
    // The window is this session plus the last 4 exchanges, so an undo from
    // before a break still reaches the first turn that asks about it.
    const since = this.rotator.current(conversation)?.startedAt ?? at;
    const tail = history.length - 2 * this.rotator.t.carryExchanges;
    const appNow = history.filter((t, i) => t.role === "assistant" && (t.at >= since || i >= tail)).flatMap(t => appLines(t.text)).slice(-6);
    const carriedApp = unsaved.flatMap(t => (t.role === "assistant" ? appLines(t.text) : []));
    const appTalk = noteActs || !!shoppingContext || aboutScreen || review || (!!planner && isTaskMessage(message, appTitles([...appNow, ...carriedApp])));
    const earlier = recent.length || unsaved.length
      ? earlierBlock(appTalk ? recent : withoutAppNews(recent), appTalk ? unsaved : withoutAppNews(unsaved), omitted, away)
      : "";
    // A new session's first turn already has them in <earlier-today>.
    const lastApp = appTalk && !begin.fresh ? appNow : [];

    // The recent exchanges steer which memories come back; in small talk, not toward what the app did.
    const recentText = [...(appTalk ? history.slice(-8) : withoutAppNews(history.slice(-8))).map(t => t.text), ...(rd ? [...rd.titles.values()] : [])].join("\n");
    // Its memory and Mana's memory of him at once: neither needs the other.
    const [memory, aboutRaw] = await Promise.all([
      this.character.turnContext({ message, recent: recentText, budgetTokens: this.o.memoryBudgetTokens ?? 1400, includeAppActions: appTalk, about: "" }),
      this.character.aboutHim(message),
    ]);
    const past = await pastExchangeBlock({ message, conversation, history, transcript: this.o.transcript,
      memories: [...new Set(memory.recalled)].map(id => this.character.store.memories.get(id)).filter((m): m is NonNullable<typeof m> => !!m) });
    const about = truncateTokens(aboutRaw, this.o.aboutBudgetTokens ?? 1000);
    const memoryMs = Date.now() - w0;
    const pkg = turnPackage({
      memory: memory.text,
      where: whereBlock(view, { actions: this.actions, discussPlanner: appTalk }),
      screen: [screenBlock(view, rows), shoppingContext].filter(Boolean).join("\n\n"),
      about: about ? aboutBlock(about) : "",
      goals: rd ? goalsBlock(rd.input) : "",
      earlier: [earlier, past, lastApp.length ? `<app-result note="What actually happened in the app in this conversation, latest last.">\n${lastApp.join("\n")}\n</app-result>` : ""].filter(Boolean).join("\n\n"),
      now: nowBlock(t0, { timeZone: this.o.timeZone, away }),
      note,
      pointer,
      doc: opened?.block ?? "",
      message,
    });

    // Stream the reply.
    const stream = new MarkerStream();
    const replyStream = new ReplyStream(message);
    const docEdits = new DocEditStream();
    const noteWrites = new DocEditStream("note-write");
    const faceSent: Face = { mood: false, move: false, shown: null };
    let reply = "";
    let firstTokenMs: number | null = null;
    let error: string | null = null;
    let tokensIn: number | null = null, tokensOut: number | null = null, contextTokens: number | null = null;
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    const stallMs = this.o.stallMs ?? 30_000;
    try {
      const it = this.o.runModel({ sessionId: begin.sessionId, resume: begin.resume, systemPrompt, userMessage: pkg.text, signal: abort.signal })[Symbol.asyncIterator]();
      for (;;) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stalled = new Promise<"stall">(r => { timer = setTimeout(() => r("stall"), stallMs); });
        const next = await Promise.race([it.next(), stalled]).finally(() => clearTimeout(timer));
        if (next === "stall") { abort.abort(); error = `no answer for ${Math.round(stallMs / 1000)} s`; void it.return?.(); break; }
        if (next.done) break;
        const ev = next.value;
        if (ev.type === "text") {
          const visible = replyStream.push(stream.push(docEdits.push(noteWrites.push(ev.text))));
          yield* faceEvents(stream.markers, faceSent);
          if (visible) {
            if (firstTokenMs === null) firstTokenMs = Date.now() - w0;
            reply += visible;
            yield { type: "text", text: visible };
          }
        } else if (ev.type === "done") {
          tokensIn = ev.tokensIn ?? null; tokensOut = ev.tokensOut ?? null; contextTokens = ev.contextTokens ?? null;
          if (!reply && !stream.markers.length && !docEdits.blocks.length && !noteWrites.blocks.length && ev.result) {
            const visible = replyStream.push(stream.push(docEdits.push(noteWrites.push(ev.result))));
            if (visible) { firstTokenMs ??= Date.now() - w0; reply += visible; yield { type: "text", text: visible }; }
          }
        } else if (ev.type === "error") error = ev.error;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
    }
    const writeTail = noteWrites.end();
    if (writeTail.text) {
      const visible = replyStream.push(stream.push(docEdits.push(writeTail.text)));
      if (visible) { firstTokenMs ??= Date.now() - w0; reply += visible; yield { type: "text", text: visible }; }
    }
    const docTail = docEdits.end();
    if (docTail.text) {
      const visible = replyStream.push(stream.push(docTail.text));
      if (visible) { firstTokenMs ??= Date.now() - w0; reply += visible; yield { type: "text", text: visible }; }
    }
    const replyTail = replyStream.end();
    if (replyTail) { firstTokenMs ??= Date.now() - w0; reply += replyTail; yield { type: "text", text: replyTail }; }
    const { leftover } = stream.end();
    const notices: string[] = [];
    if (leftover.trim() || stream.broken.length) notices.push("I wrote an action I couldn't read, so nothing changed.");
    if (docTail.broken) notices.push("I wrote a change I couldn't read, so nothing was drafted.");
    if (writeTail.broken) notices.push("I couldn't read that note change, so I left your notes alone.");

    // The markers, as one plan.
    const results: UnitResult[] = [];
    let pointed: { ref: RowRef; title: string } | null = null;
    let drafted: PendingDraft | null = null;
    const openedNotes: ActionNote[] = [];
    let found: NoteChoices | null = null, confirm: ConfirmNote | null = null;
    if (!error) {
      for (const block of noteWrites.blocks.slice(0, 10)) {
        const op = parseNoteMutation(block);
        const snapshot = op && op.op !== "create" ? library?.snapshots.get(op.file) ?? null : null;
        if (!op || !this.actions || !this.journal || !noteActs || !askedForNoteMutation(message, op.op)) {
          notices.push("I didn't change your notes: I need an explicit request for that change."); continue;
        }
        if (op.op !== "create" && (!snapshot || !namedNote(message, snapshot, noteFile))) {
          notices.push("Please name the note you want me to change."); continue;
        }
        if (op.op === "update" && !library?.complete.has(op.file)) {
          notices.push("I only have an excerpt of that note. Open it before asking for a full rewrite."); continue;
        }
        const r = await this.journal.runNoteMutation(op, snapshot, conversation);
        results.push(r); yield { type: "action", action: r.action };
        // Each subsequent operation sees our own write, not a stale snapshot.
        if (r.action.ok && r.entry.noteChange) {
          const c = r.entry.noteChange;
          library?.snapshots.delete(c.file);
          library?.complete.delete(c.file);
          if (c.afterFile && c.after !== null) {
            library?.snapshots.set(c.afterFile, { file: c.afterFile, content: c.after, title: c.after.split("\n").find(l => l.trim())?.replace(/^#+\s*/, "") ?? "Untitled", hash: createHash("sha256").update(c.after).digest("hex") });
            library?.complete.add(c.afterFile);
          }
        }
      }
      const opBodies = stream.markers.filter(m => m.type === "ops").map(m => m.body);
      const plan = planOps(opBodies, { message, lastReply, actionsEnabled: this.actions && !!this.journal, titleOf: r => this.titleOf(r), titles: [...new Set([...rows.map(r => r.title), ...this.plannerTitles()])] });
      for (const r of plan.refused) if (!notices.includes(r.reason)) notices.push(r.reason);
      for (const unit of plan.units) {
        const r = await this.journal!.run(unit, { conversation, viewWeek: view?.week ?? null });
        results.push(r);
        yield { type: "action", action: r.action };
        if (r.live) this.o.publish?.(r.live);
      }
      for (const marker of stream.markers.filter(m => m.type === "grocery")) {
        const op = parseShopping(marker.body);
        if (!op || !this.actions || !this.journal || !shoppingContext) {
          notices.push("I couldn't run that Shopping action. Please name the list or item you want to change.");
          continue;
        }
        const r = await this.journal.runShopping(op, { message, lastReply, view, shown: shoppingShown, now: this.now(), conversation });
        results.push(r);
        yield { type: "action", action: r.action };
        // Later markers in this reply may act on the same known item. Accept
        // our own preceding changes, while still rejecting outside edits.
        for (const change of r.entry.shopping ?? []) {
          const i = shoppingShown.findIndex(row => row.id === change.id);
          if (i >= 0) { if (change.after) shoppingShown[i] = change.after; else shoppingShown.splice(i, 1); }
        }
      }
      for (const m of stream.markers.filter(m => m.type === "ui")) {
        const ref = parsePoint(m.body);
        const title = ref && rd?.titles.get(`${ref.kind}:${ref.id}`);
        if (!ref || !rd || pointed || ref.kind === "kr" || !title || !this.pointing.eligible(ref)) continue;
        pointed = { ref, title };
        await this.pointing.asked(ref, title, conversation, at);
        yield { type: "point", ref, title };
        const week = ref.kind === "commitment" ? planner?.commitment(ref.id)?.week : undefined;
        this.o.publish?.({ type: "agent", view: VIEW_OF[ref.kind], note: "Mana has a question about this one.", ...(week ? { week } : {}), changed: [], stay: false });
        await this.character.record({ conversation, at, episodes: [{ kind: "exchange", text: `In a review he asked for, I pointed at the ${KIND_WORD[ref.kind]} "${title}" and asked him what he means by it.`, importance: 3 }] });
      }
      // Its face: the reply's mood and a move he asked for, if the stream
      // didn't already carry them (a marker only the final result held).
      yield* faceEvents(stream.markers, faceSent);
      // His notes: open the one he asked for; a publish only shows its button.
      const notes = await this.noteMarkers(stream.markers.filter(m => m.type === "note").map(m => m.body), { message, conversation, noteFile: noteKey ? noteFile : null, turns: history.length + 2 });
      openedNotes.push(...notes.opened); found = notes.found; confirm = notes.confirm;
      for (const e of notes.events) yield e;
      for (const n of notes.notices) if (!notices.includes(n)) notices.push(n);
      // A drafted doc change: nothing is written until he says yes.
      if (docEdits.blocks.length) {
        // An open agent doc wins; otherwise a change is to the note he has open.
        const forNote = opened?.kind !== "area" && !!noteKey && !!this.desk?.notes;
        const d = !(forNote ? asksNoteChange(message) : asksDocChange(message)) ? { ok: false as const, reason: "I didn't draft anything: it didn't sound like you asked me to." }
          : forNote ? await this.desk!.draftNote(docEdits.blocks, { conversation, file: noteFile!, turns: history.length + 2 })
          : this.desk ? await this.desk.draft(docEdits.blocks, { conversation, area: opened?.kind === "area" ? opened.area : null, turns: history.length + 2 })
          : { ok: false as const, reason: "I can't change the Workshop's agents from here." };
        if (d.ok) { drafted = d.draft; yield { type: "draft", draft: d.draft.note }; }
        else if (!notices.includes(d.reason)) notices.push(d.reason);
      }
      const ran = results.some(r => r.action.ok) || openedNotes.length > 0;
      if (claimsAction(reply) && !ran && !notices.length && !results.length && !found) notices.push(drafted ? "Not changed yet: it's a draft until you say yes." : confirm ? `Not yet: tap ${confirm.button} when you're ready.` : "Nothing changed in the app.");
      // A move or a face with no words is an answer: asked to show its happy
      // face, it may just do it (it never describes a move in words).
      if (!reply.trim() && !faceSent.shown && !results.length && !notices.length && !pointed && !drafted && !openedNotes.length && !found && !confirm) error = "the model sent an empty reply";
    }
    for (const n of notices) yield { type: "notice", text: n };
    if (error) yield { type: "error", error: UNREACHABLE };
    else if (noteKey) this.notesSent.set(begin.sessionId, noteKey);

    const doneAt = new Date(this.now()).toISOString();
    if (!error || reply.trim()) {
      // Store the exchange: what he said, and what it said plus what happened.
      const draftLine = drafted ? [`[app] Drafted a change to ${drafted.label}, not applied yet: ${draftSummary(drafted.note)}`] : [];
      const noteLines = [
        ...openedNotes.map(a => `[did] ${a.note}`),
        ...(found ? [`[app] Notes that fit "${found.query}", for him to pick: ${found.hits.map(h => h.title).join("; ")}`] : []),
        ...(confirm ? [`[app] Waiting for his tap on ${confirm.button} for ${confirm.label}; nothing on the blog changed yet.`] : []),
      ];
      const faceLine = !reply.trim() && faceSent.shown ? [`[app] It answered with ${faceSent.shown}, no words.`] : [];
      const stored = [reply.trim(), ...faceLine, ...results.map(r => (r.action.ok ? `[did] ${r.action.note}` : `[app] ${r.action.note}`)), ...draftLine, ...noteLines, ...notices.map(n => `[app] ${n}`)].filter(Boolean).join("\n");
      await this.o.transcript.append(conversation, { role: "user", text: message, at });
      await this.o.transcript.append(conversation, { role: "assistant", text: stored || "[app] (no reply)", at: doneAt });
      for (const r of results.filter(r => r.action.ok)) {
        await this.character.record({ conversation, at: doneAt, episodes: [{ kind: "exchange", text: `He had me do this in the app: ${r.action.note}`, importance: 1 }] });
      }
      this.o.idle?.touch(conversation);
      this.o.captureAboutHim?.(message, `${conversation}:${at}`);
    }
    // A failed turn may have left the model session in a bad state: the next turn starts a new one.
    if (error) await this.rotator.retire(conversation, "error");
    else {
      const rotate = await this.rotator.end(conversation, { tokens: pkg.tokens + estimateTokens(reply), at: doneAt, messages: history.length + 2, contextTokens });
      if (replyStream.suppressed) await this.rotator.retire(conversation, "unsolicited closing offer");
      else if (rotate) void this.warmNext().catch(() => {});
    }
    this.armAway();

    const titles = [...rows.map(r => r.title), ...this.plannerTitles()];
    const taskMessage = isTaskMessage(message, titles) || review;
    const why = fastCandidate({
      message, words: reply.split(/\s+/).filter(Boolean).length, error,
      results: results.map(r => ({ ops: r.entry.ops, ok: r.action.ok })),
      opened: openedNotes.length, pointed: !!pointed,
      moved: stream.markers.some(m => m.type === "move" && (MOVES as readonly string[]).includes(m.body.trim().toLowerCase())),
      other: !!drafted || !!found || !!confirm || notices.length > 0,
    });
    const record: TurnRecord = {
      at, conversation, session: begin.sessionId, sessionExchange: (this.rotator.current(conversation)?.exchanges ?? 0) || 1,
      rotated: begin.rotated, carriedUnsaved, ms: Date.now() - w0, firstTokenMs, stages: { begin: beginMs, memory: memoryMs }, packageTokens: pkg.tokens, tokensIn, tokensOut,
      sentences: sentenceCount(reply), words: reply.split(/\s+/).filter(Boolean).length,
      flags: {
        taskMessage, review, actionRequest: isActionRequest(message),
        unpromptedMention: !taskMessage && mentionsPlanner(reply, titles, message),
        offers: offers(reply), claimWithoutAction: claimsAction(reply) && !results.some(r => r.action.ok),
        tally: hasTally(reply), repeats: [],
      },
      actions: results.map(r => ({ id: r.action.id, ok: r.action.ok })),
      refused: notices.length, point: pointed ? `${pointed.ref.kind}:${pointed.ref.id}` : null, error,
      ...(replyStream.suppressed ? { suppressedOffers: replyStream.suppressed } : {}),
      doc: opened?.kind === "area" ? opened.area.label : opened ? "index" : null, drafted: !!drafted,
      ...(why ? { fastCandidate: true as const, said: message.slice(0, 200), why } : {}),
    };
    // He can type again now. The audit's repeat check (an embedding per
    // sentence) runs after, before the turn is logged.
    yield { type: "done", conversation, firstTokenMs, ms: record.ms };
    if (reply.trim()) record.flags.repeats = await this.character.raisedAgain(reply, message);
    await this.log.append(record);
  }

  /** A reply's [[note: ...]] markers, each gated by his words: one open and
   * one confirm a turn at most. A publish goes to the note that this turn
   * opened, else the one he has open. */
  private async noteMarkers(bodies: string[], c: { message: string; conversation: string; noteFile: string | null; turns: number }) {
    const out = { opened: [] as ActionNote[], found: null as NoteChoices | null, confirm: null as ConfirmNote | null, events: [] as CompanionEvent[], notices: [] as string[] };
    const desk = this.noteDesk;
    let target = c.noteFile, looked = false;
    for (const body of bodies) {
      const op = parseNoteOp(body);
      if (!op) { out.notices.push("I wrote an action I couldn't read, so nothing changed."); continue; }
      if (!desk) { out.notices.push("I can't reach your notes from here."); continue; }
      if (op.verb === "open") {
        if (!asksOpen(c.message)) { out.notices.push("I didn't open anything: it didn't sound like you asked me to."); continue; }
        if (looked) continue;
        looked = true;
        const f = await desk.find(op.query);
        if (f.sure) {
          const action: ActionNote = { id: `open-${createHash("sha1").update(`${f.sure.file}␟${this.now()}`).digest("hex").slice(0, 12)}`, ok: true, note: `Opened: ${f.sure.title}`, undoable: false, refs: [], openNote: f.sure.file };
          target = f.sure.file;
          out.opened.push(action);
          out.events.push({ type: "action", action });
        } else if (f.hits.length) {
          target = null;
          out.found = { query: op.query, hits: f.hits, partial: f.partial };
          out.events.push({ type: "notes", found: out.found });
        } else {
          target = null;
          out.notices.push(`No note of yours matches "${op.query}".`);
        }
        continue;
      }
      if (!(op.verb === "publish" ? asksPublish(c.message) : asksUnpublish(c.message))) { out.notices.push(`I didn't offer to ${op.verb} anything: it didn't sound like you asked me to.`); continue; }
      if (out.confirm) continue;
      if (!target) { out.notices.push(out.found ? "Pick the note first, then ask me again." : "Open the note first, then ask me again."); continue; }
      const r = await desk.offer(op.verb, target, { conversation: c.conversation, turns: c.turns });
      if (r.ok) { out.confirm = r.confirm; out.events.push({ type: "confirm", confirm: r.confirm }); }
      else out.notices.push(r.reason);
    }
    return out;
  }

  /** His typed yes to a publish: it shows the button again rather than publish on words. */
  private async *tapToConfirm(p: PendingConfirm, c: { message: string; at: string; conversation: string; w0: number }): AsyncGenerator<CompanionEvent> {
    const text = `Tap ${p.confirm.button} when you're ready: I only change your blog from the button.`;
    yield { type: "confirm", confirm: p.confirm };
    yield { type: "notice", text };
    await this.o.transcript.append(c.conversation, { role: "user", text: c.message, at: c.at });
    await this.o.transcript.append(c.conversation, { role: "assistant", text: `[app] ${text}`, at: new Date(this.now()).toISOString() });
    // Still waiting, so another yes gets the same answer.
    p.turns += 2;
    this.o.idle?.touch(c.conversation);
    this.o.captureAboutHim?.(c.message, `${c.conversation}:${c.at}`);
    const ms = Date.now() - c.w0;
    await this.log.append({
      at: c.at, conversation: c.conversation, session: this.rotator.current(c.conversation)?.sessionId ?? "", sessionExchange: 0, rotated: null, carriedUnsaved: 0,
      ms, firstTokenMs: null, packageTokens: 0, tokensIn: null, tokensOut: null, sentences: 0, words: 0,
      flags: { taskMessage: false, review: false, actionRequest: true, unpromptedMention: false, offers: [], claimWithoutAction: false, tally: false, repeats: [] },
      actions: [], refused: 1, point: null, error: null, doc: p.confirm.label, drafted: false,
    });
    yield { type: "done", conversation: c.conversation, firstTokenMs: null, ms };
  }

  /** What the fast lane did, kept as a turn's action is: his words and a [did] line in the day's
   * conversation (an undo has only the line, as a model turn's undo does), an add as a factual
   * memory of its own (extraction skips app lines, so an action's memory comes from here), idle
   * extraction re-armed, and a fast line in the turn log. */
  async recordFast(f: FastAction): Promise<{ ok: true }> {
    const now = this.now(), at = new Date(now).toISOString(), conversation = this.conversationFor(now);
    if (f.message) await this.o.transcript.append(conversation, { role: "user", text: f.message, at });
    await this.o.transcript.append(conversation, { role: "assistant", text: `[did] ${f.note}`, at });
    if (f.kind === "add") await this.character.record({ conversation, at, episodes: [{ kind: "exchange", text: `He had me do this in the app: ${f.note}`, importance: 1 }] });
    this.o.idle?.touch(conversation);
    await this.log.append({ at, conversation, fast: true, kind: f.kind, rule: f.matched, ms: f.ms });
    return { ok: true };
  }

  /** He tapped Publish (or Unpublish): it goes to his blog, journaled, with no undo. */
  async confirmNote(id: string): Promise<{ ok: boolean; note: string; action?: ActionNote }> {
    const desk = this.noteDesk;
    if (!desk?.blog || !this.journal) return { ok: false, note: "Couldn't do that: I can't reach your blog from here." };
    const t = desk.take(id);
    if ("error" in t) return { ok: false, note: `Couldn't do that: ${t.error}.` };
    const { confirm: c, conversation } = t.pending;
    const blog = desk.blog, publish = c.kind === "publish";
    const r = await this.journal.runOutside({
      op: `${c.kind}-note ${c.noteFile}`, label: c.label, noteFile: c.noteFile,
      done: publish ? (c.button === "Update post" ? "Post updated" : "Published") : "Unpublished",
      fail: publish ? "Couldn't publish" : "Couldn't unpublish",
      run: () => (publish ? blog.publish(c.noteFile) : blog.unpublish(c.noteFile)),
    }, { conversation });
    const at = new Date(this.now()).toISOString();
    await this.o.transcript.append(conversation, { role: "assistant", text: `${r.action.ok ? "[did]" : "[app]"} ${r.action.note}`, at });
    if (r.action.ok) await this.character.record({ conversation, at, episodes: [{ kind: "exchange", text: `He had me do this in the app: ${r.action.note}`, importance: 1 }] });
    return { ok: r.action.ok, note: r.action.note, action: r.action };
  }

  /** He said not now to a publish. */
  async discardConfirm(id: string): Promise<{ ok: boolean; note: string }> {
    const p = this.noteDesk?.drop(id);
    if (!p) return { ok: false, note: "That's already gone." };
    await this.o.transcript.append(p.conversation, { role: "assistant", text: `[app] He didn't ${p.confirm.kind} ${p.confirm.label}.`, at: new Date(this.now()).toISOString() });
    return { ok: true, note: `Left as it is: ${p.confirm.label}` };
  }

  /** Applies a draft and remembers it like any other action. */
  private async applyTaken(d: PendingDraft): Promise<UnitResult> {
    const r = d.noteFile
      ? await this.journal!.runNote({ file: d.noteFile, label: d.label, baseHash: d.baseHash, after: d.after, hunks: d.hunks ?? [] }, { conversation: d.conversation })
      : await this.journal!.runDoc({ file: d.file, label: d.label, baseHash: d.baseHash, after: d.after }, { conversation: d.conversation });
    if (r.action.ok) {
      if (!d.noteFile) this.desk!.keepOpen(d.conversation, { file: d.file, heading: d.heading });
      await this.character.record({ conversation: d.conversation, at: r.entry.at, episodes: [{ kind: "exchange", text: `He had me do this in the app: ${r.action.note}`, importance: 1 }] });
    }
    return r;
  }

  /** His bare yes to the draft it just showed: applied as shown, with no model turn. */
  private async *approve(id: string, c: { message: string; at: string; conversation: string; w0: number }): AsyncGenerator<CompanionEvent> {
    const t = this.desk!.take(id);
    const r = "draft" in t ? await this.applyTaken(t.draft) : null;
    const action: ActionNote = r ? r.action : { id: "", ok: false, note: `Couldn't do that: ${(t as { error: string }).error}.`, undoable: false, refs: [] };
    if (r) yield { type: "action", action };
    else yield { type: "notice", text: action.note };
    const doneAt = new Date(this.now()).toISOString();
    await this.o.transcript.append(c.conversation, { role: "user", text: c.message, at: c.at });
    await this.o.transcript.append(c.conversation, { role: "assistant", text: `${action.ok ? "[did]" : "[app]"} ${action.note}`, at: doneAt });
    this.o.idle?.touch(c.conversation);
    this.o.captureAboutHim?.(c.message, `${c.conversation}:${c.at}`);
    const ms = Date.now() - c.w0;
    await this.log.append({
      at: c.at, conversation: c.conversation, session: this.rotator.current(c.conversation)?.sessionId ?? "", sessionExchange: 0, rotated: null, carriedUnsaved: 0,
      ms, firstTokenMs: null, packageTokens: 0, tokensIn: null, tokensOut: null, sentences: 0, words: 0,
      flags: { taskMessage: false, review: false, actionRequest: true, unpromptedMention: false, offers: [], claimWithoutAction: false, tally: false, repeats: [] },
      actions: r ? [{ id: action.id, ok: action.ok }] : [], refused: r ? 0 : 1, point: null, error: null, doc: "draft" in t ? t.draft.label : null, drafted: false,
    });
    yield { type: "done", conversation: c.conversation, firstTokenMs: null, ms };
  }

  /** He tapped Apply on a draft. */
  async applyDraft(id: string): Promise<{ ok: boolean; note: string; action?: ActionNote }> {
    if (!this.desk || !this.journal) return { ok: false, note: "Couldn't apply: I can't change that from here." };
    const t = this.desk.take(id);
    if ("error" in t) return { ok: false, note: `Couldn't apply: ${t.error}.` };
    const r = await this.applyTaken(t.draft);
    await this.o.transcript.append(t.draft.conversation, { role: "assistant", text: `${r.action.ok ? "[did]" : "[app]"} ${r.action.note}`, at: new Date(this.now()).toISOString() });
    return { ok: r.action.ok, note: r.action.note, action: r.action };
  }

  /** He turned a draft down. */
  async discardDraft(id: string): Promise<{ ok: boolean; note: string }> {
    const d = this.desk?.drop(id);
    if (!d) return { ok: false, note: "That draft is already gone." };
    await this.o.transcript.append(d.conversation, { role: "assistant", text: `[app] He didn't take the change to ${d.label}.`, at: new Date(this.now()).toISOString() });
    return { ok: true, note: `Left as it was: ${d.label}` };
  }

  async undo(actionId: string): Promise<{ ok: boolean; note: string; shopping?: import("./companion-grocery").ShoppingView; noteChange?: ActionNote["noteChange"] }> {
    if (!this.journal) return { ok: false, note: "Couldn't undo: there's nothing to undo here." };
    const r = await this.journal.undo(actionId, this.conversationFor());
    if (r.live) this.o.publish?.(r.live);
    if (r.ok) {
      const conversation = this.conversationFor();
      await this.o.transcript.append(conversation, { role: "assistant", text: `[did] ${r.note}`, at: new Date(this.now()).toISOString() });
    }
    const c = r.ok ? r.entry?.noteChange : undefined;
    const noteChange: ActionNote["noteChange"] = c ? { kind: c.after === null ? "delete" : c.before === null ? "restore" : c.file !== c.afterFile ? "rename" : "update", from: c.before !== null ? c.file : undefined, to: c.afterFile ?? undefined } : undefined;
    return { ok: r.ok, note: r.note, ...(noteChange ? { noteChange } : {}), ...(r.ok && r.entry?.shopping?.length ? { shopping: { list: (r.entry.shopping[0]!.after?.list ?? r.entry.shopping[0]!.before?.list ?? "grocery") as "grocery" | "buy" } } : {}) };
  }

  /** He closed the question it asked about a row. */
  async dismissPoint(ref: RowRef): Promise<boolean> {
    await this.pointing.load();
    return this.pointing.dismissed(ref);
  }

  /** The last few days' conversations, for the nightly catch-up before sleep. */
  async recentConversations(days = 3): Promise<Array<{ id: string; turns: Array<{ role: "user" | "assistant"; text: string }> }>> {
    const out = [];
    for (let d = days - 1; d >= 0; d--) {
      const id = this.conversationFor(this.now() - d * 86_400_000);
      const turns = await this.o.transcript.turns(id);
      if (turns.length) out.push({ id, turns: turns.map(t => ({ role: t.role, text: t.text })) });
    }
    return out;
  }
}

/** A transcript in memory: tests, the eval and the standalone dev server. */
export class MemoryTranscript implements Transcript {
  days = new Map<string, StoredTurn[]>();
  turns(conversation: string): StoredTurn[] { return [...(this.days.get(conversation) ?? [])]; }
  append(conversation: string, turn: StoredTurn): void {
    const list = this.days.get(conversation) ?? [];
    list.push(turn);
    this.days.set(conversation, list);
  }
}
