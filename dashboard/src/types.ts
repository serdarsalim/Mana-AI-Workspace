// Shared types for the Mana cockpit.
//
// DB row shapes mirror dashboard/db/schema.sql exactly. Server functions
// return these; the wire format mirrors them too (SQLite ints/text pass
// through JSON unchanged). When the client rewrite lands, these types
// will be imported across the server/client boundary.

import type { LearnPath, NextPrize, Thing, Try } from "./learn-path";

// ── Primitive domain types ──────────────────────────────────────────────────

/** ISO 8601 week, e.g. "2026-W21". */
export type IsoWeek = `${number}-W${number}`;

/** YYYY-MM-DD calendar date (no time). */
export type IsoDate = string;

/** Unix seconds — what we store in *_at columns. */
export type UnixSeconds = number;

export type GoalStatus = "active" | "paused" | "shipped" | "killed";
export type ThreadKind = "chat" | "daily_check" | "weekly_close" | "goal_session";
export type MessageRole = "user" | "mentor" | "system";
export type GoalEventKind =
  | "created"
  | "rename"
  | "status"
  | "star"
  | "target_date"
  | "delete";
export type WeeklyVerdict = "honest" | "half-honest" | "drift";

// Personas are the agents the user can talk to inside Mana. Each thread is
// bound to exactly one persona at creation; the server loads the matching
// operating doc when building the system prompt for that thread.
//   - "house"          → the unified cockpit agent: one continuous thread that
//                        wears each keeper's voice based on the active pane, and
//                        sees every tool at once. The cockpit chat now runs on
//                        this; the single-tool keepers below survive for legacy
//                        threads, scheduled flows (daily_check / weekly_close),
//                        and notification routing.
//   - "mana"           → the Palace builder (owner-only).
//   - "goals-advisor"  → the Goals app advisor (default; available to all).
//   - "grocery-keeper" → the household grocery + pantry helper (shared tool).
// Add a new key here when registering a new app persona on the server.
export type PersonaKey = "house" | "mana" | "goals-advisor" | "grocery-keeper" | "office-keeper" | "finance-keeper" | "circle-keeper" | "learn-coach" | "publisher" | "companion";

// ── DB row shapes ───────────────────────────────────────────────────────────

export interface ThreadRow {
  id: number;
  title: string | null;
  kind: ThreadKind;
  persona: PersonaKey;
  /** Right-pane mode the chat was opened in; null for older chats. */
  tool: string | null;
  /** Unix seconds when pinned to the sidebar; null when not pinned. */
  pinned_at: UnixSeconds | null;
  focus_goal_id: number | null;
  started_at: UnixSeconds;
  last_msg_at: UnixSeconds;
  closed_at: UnixSeconds | null;
  summary: string | null;
  /** JSON-encoded in the DB; parsed on read. */
  metadata: ThreadMetadata;
  /** In the chat list: 1 on Mana's one running conversation with the owner (lib/mana-conversation.ts). */
  main?: 1 | null;
  /** In the chat list: set on a group chat (lib/group-chat.ts). */
  group?: GroupSettings;
}

/** A group chat's two models: the Claude one and the GPT one. */
export type GroupSide = "claude" | "gpt";
export interface GroupSettings {
  /** They get who he is and what Mana remembers. False: they know only what's said in the chat. */
  knows: boolean;
  /** The GPT model in it. */
  gpt: string;
}

export interface ThreadMetadata {
  claudeSessionId?: string;
  /** A group chat (lib/group-chat.ts). */
  group?: GroupSettings;
  [key: string]: unknown;
}

export interface MessageRow {
  id: number;
  thread_id: number;
  role: MessageRole;
  content: string;
  /** JSON array of tool invocations + results; parsed on read. */
  tool_calls: ToolCalls | null;
  visuals_rendered: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  created_at: UnixSeconds;
  /** 1 if wrapped in <private> tags. */
  private: 0 | 1;
}

export interface ToolCalls {
  mode?: "voice" | "text";
  attachments?: Attachment[];
  /** In a group chat, on an answer: which model gave it, and what it was called. */
  by?: GroupSide;
  name?: string;
  /** Why that answer didn't come, or broke off. */
  problem?: string;
  [key: string]: unknown;
}

export interface Attachment {
  url: string;
  mime?: string;
  ephemeral?: boolean;
}

export interface GoalRow {
  id: number;
  title: string;
  definition: string;
  north_star: string | null;
  status: GoalStatus;
  daily_focus: 0 | 1;
  target_date: IsoDate | null;
  created_at: UnixSeconds;
  closed_at: UnixSeconds | null;
  closure_note: string | null;
  /** Curated palette id (slate/red/orange/...). Drives marker tint. */
  color: string | null;
  /** Lucide icon name. Drives marker glyph. */
  symbol: string | null;
}

/** Tasks finished for a goal per week. A week with none is left out. */
export type DoneByWeek = Partial<Record<IsoWeek, number>>;

export interface KeyResultRow {
  id: number;
  goal_id: number;
  title: string;
  done: 0 | 1;
  sort_order: number;
  created_at: UnixSeconds;
  completed_at: UnixSeconds | null;
  /** Optional milestone date for this KR. ISO YYYY-MM-DD. */
  target_date: string | null;
  progress_source?: "publisher" | null;
  publisher_target?: number;
}

// Who does a weekly task: the owner ("you", the default) or an agent. Agents
// filter on "agent" to find work they may pick up.
export type CommitmentOwner = "you" | "agent";

export interface WeeklyCommitmentRow {
  id: number;
  week: IsoWeek;
  title: string;
  goal_id: number | null;
  key_result_id: number | null;
  done: 0 | 1;
  created_at: UnixSeconds;
  completed_at: UnixSeconds | null;
  sort_order: number;
  owner: CommitmentOwner;
  recurring: 0 | 1;
  weekly_target?: number | null;
  weekly_count?: number;
  /** Actual posts, including any beyond the target. Present only for Publisher-linked tasks. */
  publisher_count?: number;
  progress_source?: "publisher" | "manual" | null;
  series_id: number | null;
  /** How many times a pull moved it on to the next week unfinished. */
  carried?: number;
  /** Taken off the week with Undo; waits in the week's hidden fold until deleted for good. */
  hidden: 0 | 1;
}

export interface NorthStarRow {
  id: number;
  title: string;
  slug: string;
  symbol: string | null;
  color: string | null;
  created_at: UnixSeconds;
  archived_at: UnixSeconds | null;
}

export interface GoalEventRow {
  id: number;
  goal_id: number;
  event: GoalEventKind;
  from_value: string | null;
  to_value: string | null;
  changed_at: UnixSeconds;
}

export interface AuditRow {
  id: number;
  thread_id: number | null;
  message_id: number | null;
  tool: string;
  params: string | null;
  result: string | null;
  succeeded: 0 | 1;
  created_at: UnixSeconds;
}

export interface DailyCheckinRow {
  id: number;
  goal_id: number;
  date: IsoDate;
  did_progress: 0 | 1;
  mentor_message: string | null;
  user_response: string | null;
  thread_id: number | null;
  created_at: UnixSeconds;
}

export interface WeeklyCloseRow {
  id: number;
  week: IsoWeek;
  closed_at: UnixSeconds;
  thread_id: number | null;
  /** JSON; parsed by callers. */
  goal_state: string;
  stated_commitment: string | null;
  observed_reality: string | null;
  verdict: WeeklyVerdict;
  rule_written: string | null;
  next_commitment: string | null;
}

export interface SettingRow {
  key: string;
  value: string;
  updated_at: UnixSeconds;
}

// ── Notifications (the shared bell primitive) ───────────────────────────────
// The one thing the owner can do from a card; `label` is its button ("Open
// Finance"). `persona` opens that keeper's chat, `mode` a right-pane tool
// (with `hash`, a place in it: `#/app/whatsapp?chat=Ops` opens that chat),
// `url` a link, `note` a note in Notes. `agent` hands the follow-up to an
// agent's inbox (`to`, an office app name); its `brief` is the agent's context
// and never reaches the page. `none` is a legacy card with nothing to do.
// The kinds and their default actions: dashboard/src/lib/notification-kinds.ts.
export type NotificationAction = (
  | { type: "persona"; persona: PersonaKey }
  | { type: "url"; href: string }
  | { type: "mode"; mode: string; hash?: string } // open a right-pane tool panel (e.g. "inbox")
  | { type: "note"; file: string }
  | { type: "agent"; to: string; brief?: string }
  | { type: "none" }
) & { label?: string };

// ── Office (catalog of the owner's apps/projects — private, owner-only tool) ────
export type OfficeStatus = "active" | "paused" | "idea" | "shipped" | "archived";

export interface OfficeAppRow {
  id: number;
  user_login: string;
  name: string;
  path: string | null;
  purpose: string | null;
  goal: string | null;
  stack: string | null;
  repo: string | null;
  icon: string | null; // app's own logo as a data URL, filled by sync-portfolio
  docs: string | null; // JSON [{file, content?}] of the repo's markdown, filled by sync-portfolio
  shares?: string | null; // areas shared with other apps, one per line: "login: language-schools"
  backups?: string | null; // JSON BackupEntry[] (lib/backups.ts): what it backs up and how that's checked
  status: OfficeStatus;
  created_at: UnixSeconds;
  updated_at: UnixSeconds;
}

export interface NotificationRow {
  id: number;
  user_login: string;
  source: string;
  kind: string;
  title: string;
  body: string | null;
  action: string | null; // JSON-encoded NotificationAction
  dedup_key: string | null;
  created_at: UnixSeconds;
  read_at: UnixSeconds | null;
  dismissed_at: UnixSeconds | null;
  expires_at: UnixSeconds | null; // posted + 30 days at most; sooner when its moment passes
  acted_at: UnixSeconds | null; // he used the card's action
  from?: string; // in API responses: who it's from, shown on the card
}

// ── Finance (tool: tools/finance/ — private, per-user) ──────────────────────
// Currency model: rows store original_amount + original_currency; the base
// value is derived on read via lib/fx.ts. See 50_Knowledge/finance-tool-spec.md.
export type FinanceTxType = "expense" | "income";
export type FinanceAccountType = "asset" | "debt";
export type FinanceFrequency = "weekly" | "monthly" | "quarterly" | "yearly";

export interface FinanceCategoryRow {
  id: number;
  user_login: string;
  name: string;
  icon: string | null; // Lucide key
  active: 0 | 1; // 0 = archived
  display_order: number;
  created_at: UnixSeconds;
}

export interface FinanceAccountRow {
  id: number;
  user_login: string;
  name: string;
  type: FinanceAccountType;
  bucket: string | null; // Liquid Assets, Investments, Physical Assets, Debts
  subtype: string | null; // Bank Account, Cash, Crypto, Stocks, Vehicles, ...
  currency: string; // native currency
  archived: 0 | 1;
  created_at: UnixSeconds;
}

export interface FinanceTransactionRow {
  id: number;
  user_login: string;
  type: FinanceTxType;
  date: IsoDate;
  original_amount: number;
  original_currency: string;
  category_id: number | null;
  account_id: number | null;
  name: string | null;
  source: string | null;
  label: string | null;
  notes: string | null;
  recurring_id: number | null;
  period: string | null; // 'YYYY-MM' the fired transaction covers
  created_at: UnixSeconds;
}

export interface FinanceBudgetRow {
  id: number;
  user_login: string;
  month: string; // 'YYYY-MM'
  category_id: number;
  amount: number; // base currency target
}

export interface FinanceNetworthRow {
  id: number;
  user_login: string;
  date: string; // 'YYYY-MM-DD' — daily snapshot
  account_id: number;
  original_amount: number;
  original_currency: string;
  notes: string | null;
  created_at: UnixSeconds;
}

export interface FinanceRecurringRow {
  id: number;
  user_login: string;
  name: string;
  type: FinanceTxType;
  category_id: number | null;
  account_id: number | null;
  frequency: FinanceFrequency;
  original_amount: number;
  original_currency: string;
  start_date: IsoDate;
  end_date: IsoDate | null;
  last_fired_period: string | null;
  notes: string | null;
  created_at: UnixSeconds;
}

// ── Aggregated views ────────────────────────────────────────────────────────

export interface GoalWithKeyResults extends GoalRow {
  keyResults: KeyResultRow[];
}

export interface NorthStarSummary {
  northStar: NorthStarRow;
  goalsByStatus: Record<GoalStatus, GoalWithKeyResults[]>;
  stats: {
    totalGoals: number;
    shippedGoals: number;
    totalKRs: number;
    doneKRs: number;
    totalCommits: number;
    doneCommits: number;
  };
}

export interface GoalSummary {
  goal: GoalRow;
  keyResults: KeyResultRow[];
  commitments: WeeklyCommitmentRow[];
  events: GoalEventRow[];
  stats: {
    totalKRs: number;
    doneKRs: number;
    totalCommits: number;
    doneCommits: number;
  };
}

// ── Mentor streaming events (server → client SSE) ──────────────────────────

export type MentorEvent =
  // by: in a group chat, which of the two is talking.
  | { type: "text"; text: string; by?: GroupSide }
  // contextTokens: prompt size of the turn's LAST model call (what the window
  // holds now). startTokens: prompt size of its first call. contextWindow: the
  // answering model's window. tokensIn/cacheRead/cacheCreate are the CLI's
  // per-turn SUMS across tool-loop calls; don't use them for context size.
  // result: the turn's last message alone, without what it said between tool
  // calls. failed: why the turn went wrong (then result is no answer).
  | { type: "done"; tokensIn: number | null; tokensOut: number | null; cacheRead?: number | null; cacheCreate?: number | null; contextTokens?: number | null; startTokens?: number | null; contextWindow?: number | null; result?: string | null; costUsd?: number | null; failed?: string | null }
  | { type: "error"; error: string; by?: GroupSide }
  | { type: "ops"; action: OpsAction };

// `added` flags a row the agent just created so the client can highlight it
// (green) until the user clicks it or reloads. kind picks which section owns it.
export type OpsAddedKind = "idea" | "goal" | "kr" | "commitment";
export type OpsAction =
  | { action: "load-week"; week: IsoWeek }
  // `changed` = rows an agent just edited (live feed); they stay tinted until
  // seen. `removed` = rows it deleted or parked, shown struck through until seen.
  // `learn` = a learning path changed, which nothing else on screen shows.
  | { action: "refresh"; week?: IsoWeek; noteId?: number | bigint; added?: { kind: OpsAddedKind; id: number }; changed?: Array<{ kind: OpsAddedKind; id: number }>; removed?: Array<{ kind: OpsAddedKind; id: number; title: string }>; learn?: true }
  | { action: "open-person"; person: number }
  | { action: "error"; message: string };

// ── Mentor stream-json adapter ──────────────────────────────────────────────

export interface StreamMentorArgs {
  userMessage: string;
  claudeSessionId: string;
  resumeSession?: boolean;
  /** The owner's chats that aren't lean pass it to --allowedTools. It pre-approves and limits nothing; anybody
   * else's chat ignores it (lib/chat-start.ts). */
  allowedTools?: string;
  /** The folder the chat's process starts in and its prompt, memories and notes come from: the whole vault for the
   * owner, users/<slug>/ for a member. A chat that isn't the owner's doesn't start without one. */
  vaultRoot?: string;
  /** Optional Claude model id (e.g. "claude-sonnet-4-6"). When omitted, the
   * claude CLI inherits its own default. */
  model?: string;
  /** Optional CLI --effort ("low" | "medium" | "high"). Omit for default. */
  effort?: string;
  /** Which persona's operating doc gets injected as the system prompt.
   * Defaults to "goals-advisor" when omitted, matching the pre-routing era. */
  persona?: PersonaKey;
  /** Who is actually operating this session; every caller says it. Only isOwner: true makes it the owner's chat,
   * with the owner's context and Claude Code's own tools. Anybody else gets their own name, an explicit isolation
   * note so the agent never role-plays as the owner, and a process with nothing of the machine (lib/chat-start.ts).
   * login is who Mana's app tools act as. */
  operator: { name: string; isOwner: boolean; login?: string };
  /** Lean chat (new house threads): Mana's own memory and app tools looked up
   * on demand instead of state pasted into every message. See mentor.ts, "Lean chat". */
  lean?: boolean;
  /** What the user currently has on screen in the cockpit right pane (active
   * tool + sub-view summary). Injected into the turn as a <viewing-now> block
   * so the keeper can resolve "this" / "what I'm looking at". */
  viewContext?: { tool: string; summary: string; item?: number | null; note?: string | null } | null;
  /** Prior turns of this thread, oldest-first, for the OpenAI path only. The
   * Claude path keeps history natively via --resume; OpenAI's Responses API is
   * stateless, so without this a GPT model sees only the current message and
   * forgets everything earlier in the continuous thread. Ignored by Claude. */
  priorMessages?: Array<{ role: "user" | "assistant"; content: string }>;
  /** Abort signal — when fired (user hit Stop), the underlying claude child is
   * hard-killed and the turn finalizes with whatever partial it produced. */
  signal?: AbortSignal;
}

// ── Git history (settings panel) ────────────────────────────────────────────

export interface FileHistoryEntry {
  sha: string;
  shortSha: string;
  timestamp: UnixSeconds;
  message: string;
}

// ── Been to (travel map) ────────────────────────────────────────────────────
// Here rather than in lib/been-to.ts so the client can import them without
// pulling in the server's SQLite types.

export interface BeenToCountry {
  country_code: string; visited: number; lived: number; notes: string;
  pros: string[]; cons: string[]; created_at: number; updated_at: number;
}
export interface BeenToCity {
  id: number; country_code: string; name: string; latitude: number;
  longitude: number; notes: string; created_at: number; updated_at: number;
}

// ── Quran (lib/quran.ts; text from Tanzil, audio streamed from EveryAyah) ────
// The reciters the owner picked (2026-11-29). `folder` is EveryAyah's directory.
// His favourite recordings are separate (QuranRecording), each a stretch of ayahs.
export const QURAN_RECITERS = [
  { id: "matrood", name: "Abdullah Al-Matrood", folder: "Abdullah_Matroud_128kbps" },
  { id: "ghamdi", name: "Saad Al-Ghamdi", folder: "Ghamadi_40kbps" },
] as const;
export type QuranReciter = typeof QURAN_RECITERS[number]["id"];
/** One recording he kept: a reciter's take on ayahs from..to of a surah, cut into one file per ayah. `version` changes when it is recut. */
export interface QuranRecording { id: string; reciter: string; surah: number; from: number; to: number; version: string }
export interface QuranSurahMeta {
  n: number; ayahs: number; arabic: string; name: string; english: string; type: "Meccan" | "Medinan";
}
export interface QuranAyah { n: number; ar: string; en: string }
export interface QuranSurah { surah: number; version: string; ayahs: QuranAyah[]; notice: string }
/** The translations the reader offers, from Tanzil's files in data/quran. English also comes inside each surah (`QuranAyah.en`). */
export const QURAN_TRANSLATIONS = [
  { id: "en", file: "en.sahih", name: "Saheeh International", language: "English", label: "EN" },
  { id: "tr", file: "tr.diyanet", name: "Diyanet İşleri", language: "Türkçe", label: "TR" },
  { id: "de", file: "de.bubenheim", name: "Bubenheim & Elyas", language: "Deutsch", label: "DE" },
] as const;
export type QuranTranslationId = typeof QURAN_TRANSLATIONS[number]["id"];
/** One surah in one translation: `texts[i]` is ayah i + 1. */
export interface QuranTranslation { surah: number; id: QuranTranslationId; version: string; texts: string[]; notice: string }
/** Madani mushaf layout: [surah, ayah] each page (1 to 604) and juz (1 to 30) starts at, each list closed by [115, 1]. */
export interface QuranLayout { version: string; pages: [number, number][]; juz: [number, number][] }
/** Tajweed rules, as cpfair/quran-tajweed names them; the order is the rule index in data/quran/tajweed.json. */
export const QURAN_TAJWEED_RULES = [
  "ghunnah",
  "idghaam_ghunnah", "idghaam_no_ghunnah", "idghaam_mutajanisayn", "idghaam_mutaqaribayn", "idghaam_shafawi",
  "ikhfa", "ikhfa_shafawi",
  "iqlab",
  "madd_2", "madd_246", "madd_muttasil", "madd_munfasil", "madd_6",
  "qalqalah",
  "hamzat_wasl",
  "lam_shamsiyyah",
  "silent",
] as const;
export type QuranTajweedRule = typeof QURAN_TAJWEED_RULES[number];
/** `[ayah, start, end, rule]`: UTF-16 offsets into that ayah's `ar` as the surah route returns it (end exclusive), `rule` an index into `rules`. Spans can overlap. */
export type QuranTajweedSpan = [number, number, number, number];
export interface QuranTajweed { surah: number; version: string; rules: QuranTajweedRule[]; spans: QuranTajweedSpan[]; notice: string }
export interface QuranNote { surah: number; ayah: number; notes: string; updated_at: number }
/** Recite to find: what the Quran-trained Whisper heard and the ayah(s) it matches.
 * found: one clear ayah. choose: a near-tie, nearest his reading first. short:
 * too few letters to tell. none: nothing in the Quran close enough. */
export interface QuranFoundAyah { surah: number; ayah: number; score: number }
export type QuranFind =
  | { status: "found"; matches: [QuranFoundAyah] }
  | { status: "choose"; matches: QuranFoundAyah[] }
  | { status: "short" | "none"; matches: [] };
export type QuranListen = QuranFind & { heard: string };

export interface QuranBookmarkState {
  /** The current bookmark and the four most recently bookmarked pages, newest first. */
  pinnedPage: number | null;
  bookmarkHistory: { page: number; savedAt: number | null }[];
}

export interface QuranOverview extends QuranBookmarkState {
  version: string;
  surahs: QuranSurahMeta[];
  position: { surah: number; ayah: number } | null;
  reciter: QuranReciter;
  /** Notes per surah number. */
  noteCounts: Record<number, number>;
  /** His favourite recordings, Mana's own (data/quran/recordings), each listed with his notes. */
  recordings: QuranRecording[];
  /** The printed-mushaf script's data version (QCF page fonts and lines), null when it isn't built. */
  qcf: string | null;
}
/** A printed-mushaf line: the surah's title, its bismillah, or its words as [surah, ayah, glyphs split by spaces]; c=1 is a short line print centres. */
export type QuranQcfLine = ["s", number] | ["b", number] | { c: 0 | 1; w: Array<[number, number, string]> };
export interface QuranQcfPage { version: string; page: number; lines: QuranQcfLine[] }

// ── Books (lib/books.ts; the shelf is data/books/books.json, one EPUB a book) ──
/** A book on the shelf. `version` changes when the file is rebuilt, so its URL caches for a year. */
export interface Book {
  slug: string; title: string; author: string; year: number;
  version: string; bytes: number; words: number | null;
  source: string; sourceUrl: string; rights: string;
  cover: { bg: string; ink: string };
  /** The text's language ("en", "de"); books sharing a `group` are editions of one book, one cover on the shelf. */
  lang?: string; group?: string;
  /** On the private shelf (the data folder, outside git): only the owner sees it, never the public site. */
  private?: boolean;
  /** A book on the shelf without its text (still under copyright): a cover, a few lines about it and a link. */
  noText?: boolean; about?: string; link?: string;
}
/** Where he stopped in a book: an EPUB CFI, how far through it (0 to 1) and the chapter's name. */
export interface BookSpot { book: string; cfi: string; fraction: number; chapter: string; updated_at: number }
/** His bookmark in a book: the bookmarked page's first spot. */
export interface BookBookmark { book: string; cfi: string; fraction: number; saved_at: number }
/** `bookmarkHistory`: his last four bookmarks in each book, newest first. */
export interface BooksOverview { books: Book[]; spots: BookSpot[]; bookmarks: BookBookmark[]; bookmarkHistory: BookBookmark[] }
/** A passage he marked: a highlight, or a note when `note` has text. */
export interface BookNote { id: number; book: string; cfi: string; quote: string; note: string; chapter: string; fraction: number; created_at: number; updated_at: number }

// ── Lap Book (lib/lapbook.ts; data/lapbook: books.json, each card's picture and recorded word) ──
/**
 * A page: one picture and its word. `bg` is the page's colour and `fg` the word's on a dark page;
 * `snd` names the little sound played when the spoken word is off. `v` changes with either file,
 * so `img` and `audio` (their URLs) are cached for a year.
 */
export interface LapCard { k: string; w: string; bg: string; fg?: string; snd: string; v: string; img: string; audio: string }
/** One country's book in its language ("tr", "ms", "de"); `todo` lists words still waiting for a picture. */
export interface LapBook { id: string; name: string; lang: string; cards: LapCard[]; todo: string[] }

// ── Learning paths (lib/learn-paths.ts; what a path is made of: learn-path.ts) ──
/** What he asked Claude to write a path for. `now`: what he can do already. `minutes`: how long he has at a time. */
export interface LearnBrief { goal: string; now?: string; minutes?: number }
export type LearnPathStatus = "writing" | "ready" | "failed";
/**
 * One path with everything its screen needs. `tries` are the ones at stops the path has now. `writing` is
 * the planned chapter Claude is writing right now, `error` why the last writing failed (a path that was
 * ready stays ready). `brief` comes only while there is no path to show, so a failed one can be asked for
 * again.
 */
export interface LearnPathView { id: number; status: LearnPathStatus; path: LearnPath | null; tries: Try[]; writing?: string; error?: string; brief?: LearnBrief }
/** `next` is there when the path has days on it and a prize he doesn't have yet. */
export interface LearnPathSummary { id: number; title: string; goal: string; status: LearnPathStatus; stops: number; done: number; updated: UnixSeconds; next?: NextPrize }
/** A path that comes with Mana (tools/learn/paths). `things` are its prizes, one per chapter. */
export interface LearnStarter { name: string; title: string; goal: string; stops: number; minutes: number; things: Thing[] }
/** GET /api/learn/paths. `open` is the path he opened last. */
export interface LearnPaths { paths: LearnPathSummary[]; open: LearnPathView | null; starters: LearnStarter[] }

// ── Calendar (read through n8n; lib/calendar.ts) ─────────────────────────────
export type CalendarResponse = "accepted" | "declined" | "tentative" | "needsAction";
export interface CalendarAttendee {
  email: string;
  name: string | null;
  response: CalendarResponse;
  self: boolean;
  organizer: boolean;
}
export interface CalendarEvent {
  /** Google's event id on `calendarId`. */
  id: string;
  calendarId: string;
  /** iCalUID: the same invite on both calendars shares it. */
  uid: string;
  title: string;
  /** ISO timestamps; for all-day events, midnight on the owner's clock. */
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  meetUrl: string | null;
  htmlLink: string | null;
  organizer: string | null;
  attendees: CalendarAttendee[];
  /** The owner's own answer; null when he organises it or there are no guests. */
  myResponse: CalendarResponse | null;
}
export interface CalendarWeek {
  week: IsoWeek;
  /** "live" from Google, "sample" in dev, "off" when the n8n link isn't set up. */
  source: "live" | "sample" | "off";
  events: CalendarEvent[];
  error?: string;
  fetchedAt: number;
}
