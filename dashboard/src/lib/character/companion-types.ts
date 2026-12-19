// The companion's seams to Mana, as types. Row shapes mirror Mana's
// dashboard/src/types.ts (GoalRow, KeyResultRow, WeeklyCommitmentRow,
// IdeaRow) with only the fields the companion reads, so this repo builds
// without the cockpit and Mana's own rows satisfy them as they are.

export type IsoWeek = `${number}-W${number}`;
export type RowKind = "goal" | "kr" | "commitment" | "idea";
export interface RowRef { kind: RowKind; id: number }

export type GoalStatus = "active" | "paused" | "shipped" | "killed";
export interface GoalRow { id: number; title: string; status: GoalStatus; north_star: string | null; target_date: string | null; created_at: number }
export interface KeyResultRow { id: number; goal_id: number; title: string; done: 0 | 1; sort_order: number; target_date: string | null }
export interface CommitmentRow { id: number; week: IsoWeek; title: string; goal_id: number | null; key_result_id: number | null; done: 0 | 1; sort_order: number; created_at: number; owner?: "you" | "agent" }
export interface IdeaRow { id: number; text: string; hidden: number; created_at: number }

/** What Mana's executeOps returns (server.ts OpsResult). */
export type OpsResult =
  | { action: "load-week"; week: string }
  | { action: "refresh"; week?: string; noteId?: number | bigint; added?: { kind: RowKind; id: number } }
  | { action: "open-person"; person: number }
  | { action: "error"; error: string };

/**
 * Mana's planner, as the db.ts functions server.ts already imports. Reads
 * describe the screen and snapshot rows before an action; writes are only
 * used to undo one. `run` is Mana's own executor for a marker body
 * (executeOps(parseOpsMarker(body))), so actions behave exactly as they do
 * in the workshop.
 */
export interface Planner {
  isoWeek(): IsoWeek;
  /** Active, paused, shipped and killed goals alike. */
  goals(): GoalRow[];
  keyResults(goalId: number): KeyResultRow[];
  commitments(week: IsoWeek): CommitmentRow[];
  commitment(id: number): CommitmentRow | undefined;
  ideas(): IdeaRow[];
  run(body: string): OpsResult | null | Promise<OpsResult | null>;

  createIdea(text: string): number;
  setIdeaHidden(id: number, hidden: boolean): void;
  renameIdea(id: number, text: string): void;
  deleteIdea(id: number): void;
  reorderIdea(id: number, index: number): void;
  createCommitment(c: { week: IsoWeek; title: string; goalId: number | null; keyResultId: number | null; owner?: "you" | "agent" }): number;
  patchCommitment(id: number, fields: { title?: string; goalId?: number | null; keyResultId?: number | null }): void;
  setCommitmentDone(id: number, done: boolean): void;
  carryCommitment(id: number, week: IsoWeek): void;
  deleteCommitment(id: number): void;
  reorderCommitment(id: number, index: number): void;
  patchGoal(id: number, fields: { title?: string; status?: GoalStatus; northStar?: string; targetDate?: string }): void;
  /** patchGoal can't set a field back to null (it COALESCEs); undo needs to. */
  restoreGoalFields(id: number, fields: { north_star: string | null; target_date: string | null }): void;
  destroyGoal(id: number): void;
  createKeyResult(k: { goalId: number; title: string }): number;
  renameKeyResult(id: number, title: string): void;
  setKeyResultDone(id: number, done: boolean): void;
  setKeyResultTargetDate(id: number, date: string | null): void;
  deleteKeyResult(id: number): void;
  reorderKeyResult(id: number, index: number): void;
}

/** Where he is in the cockpit, as the client reports it. Small on purpose:
 * the server reads the rows itself instead of the client uploading them. */
export interface ViewState {
  /** Mana's right-pane mode: goals, canvas, grocery, finance, ... */
  pane: string;
  /** Which Shopping tab is active. */
  shoppingList?: "grocery" | "buy";
  /** The planner tab when pane is goals. */
  tab?: "week" | "ideas" | "goals" | null;
  /** The week the Weekly tab shows. */
  week?: IsoWeek | null;
  /** Mana's viewContext summary for other panes ("Finance · Budget tab · ..."). */
  summary?: string | null;
  /** The note open in the notes pane, as its file under Notes/ ("when-the-rope-runs-out.md"). The server reads it itself. */
  note?: string | null;
  /** The row or text he dragged the companion onto. It stays while the avatar sits there. */
  focus?: ScreenTouch | null;
  /** Text he highlighted on the page just before he wrote. Sent once. */
  highlight?: ScreenTouch | null;
  /** The row he last clicked, in the last two minutes. */
  touched?: ScreenTouch | null;
}

/** Something on his screen he showed it: the row's key (data-row-key, "commit:12") when there is one, and its visible text. */
export interface ScreenTouch { key: string | null; text: string; /** Workshop thread containing a chat message. */ thread?: number }

/** One message in the day's conversation, as stored in Mana's chat history. */
export interface StoredTurn { role: "user" | "assistant"; text: string; at: string }

/** Where the companion's transcripts live: in Mana, a hidden thread per day. */
export interface Transcript {
  turns(conversation: string): StoredTurn[] | Promise<StoredTurn[]>;
  append(conversation: string, turn: StoredTurn): void | Promise<void>;
}

/** What the model runner yields: Mana's MentorEvent, minus ops. */
export type ModelEvent =
  | { type: "text"; text: string }
  | { type: "done"; tokensIn?: number | null; tokensOut?: number | null; contextTokens?: number | null; result?: string | null }
  | { type: "error"; error: string };

export interface ModelTurn {
  /** The model session; a new one after each rotation. */
  sessionId: string;
  /** false on a session's first turn. */
  resume: boolean;
  systemPrompt: string;
  userMessage: string;
  signal?: AbortSignal;
}

/** In Mana: runPersistentTurn from mentor.ts, with --tools "" --strict-mcp-config. */
export type RunModel = (turn: ModelTurn) => AsyncIterable<ModelEvent>;

/** What the bubble shows for an action: plain words, and whether it can be undone. */
export interface ActionNote {
  id: string; ok: boolean; note: string; undoable: boolean; refs: RowRef[];
  /** It changed this note (its file under Notes/): the notes pane shows the change now. */
  noteFile?: string;
  noteChange?: { kind: "create" | "update" | "rename" | "delete" | "restore"; from?: string; to?: string };
  /** Shopping changed, or he asked to change its view. */
  shopping?: import("./companion-grocery").ShoppingView;
  /** Open this note (its file under Notes/) in the notes pane: he asked for it. */
  openNote?: string;
  /** Where it landed, to show as a link: the post on his blog. */
  url?: string;
}

/** One line of a drafted doc change: kept, removed, added, or a gap between passages. */
export interface DiffLine { kind: "same" | "del" | "add" | "gap"; text: string }

/** A drafted change to one of the Workshop's agent docs, waiting for his yes. Nothing is written yet. */
export interface DraftNote {
  id: string; label: string; lines: DiffLine[];
  /** A change to this note (its file under Notes/): the notes pane saves what he typed before it lands. */
  noteFile?: string;
}

/** One of his notes that fits what he asked to open: its file under Notes/ and its title. */
export interface NoteHit { file: string; title: string }

/** Several notes fit what he asked to open, so he picks one. */
export interface NoteChoices {
  query: string; hits: NoteHit[];
  /** None has all of his words; these come closest. */
  partial: boolean;
}

/** A step that goes public (his blog), waiting for his tap. Nothing has happened yet. */
export interface ConfirmNote {
  id: string; kind: "publish" | "unpublish";
  /** The note's title. */
  label: string;
  /** What tapping the button does, in a sentence. */
  text: string;
  /** The button's word: "Publish", "Update post", "Unpublish". */
  button: string;
  /** The note (its file under Notes/): the notes pane saves what he typed before it goes out. */
  noteFile: string;
}

/** What the owl may show after a reply. Calm shows nothing: it stays attentive. */
export const MOODS = ["happy", "calm", "surprised", "sleepy", "proud", "confused", "sad"] as const;
export type Mood = typeof MOODS[number];
/** What the owl can do when he asks it to: gestures, whole reactions, a flight, and coming over to him. */
export const MOVES = ["hop", "nod", "tilt", "squint", "ruffle", "happy", "surprised", "sleepy", "proud", "confused", "sad", "fly", "come"] as const;
export type Move = typeof MOVES[number];

/** The turn's stream to the client (SSE frames on /api/companion/turn). */
export type CompanionEvent =
  | { type: "text"; text: string }
  | { type: "action"; action: ActionNote }
  | { type: "draft"; draft: DraftNote }
  /** Notes that fit what he asked to open, for him to pick from. */
  | { type: "notes"; found: NoteChoices }
  /** A publish or unpublish waiting for his tap. */
  | { type: "confirm"; confirm: ConfirmNote }
  | { type: "point"; ref: RowRef; title: string }
  /** The mood the reply carries, for the owl's face. Most replies have none. */
  | { type: "mood"; mood: Mood }
  /** Something he asked it to do with its body. */
  | { type: "move"; move: Move }
  /** A line from the server, not the model: a refused or failed action, or a correction. */
  | { type: "notice"; text: string }
  | { type: "error"; error: string }
  | { type: "done"; conversation: string; firstTokenMs: number | null; ms: number };

/** Mana's live feed event for the planner (lib/live.ts, type "agent"). */
export interface LiveAgentEvent { type: "agent"; view: "goals" | "week" | "ideas"; note: string; week?: IsoWeek; changed: RowRef[]; added?: RowRef; stay?: boolean }
