// SQLite wrapper. One Database instance, prepared statements cached.
// All times stored as unix seconds (Math.floor(Date.now() / 1000)).
//
// Schema is auto-applied on boot — schema.sql uses CREATE * IF NOT EXISTS
// throughout so this is idempotent and safe to run every startup. No more
// manual `node db/init.js` step after schema changes.

import { matchingKR, taskProgress, taskTarget } from "../weekly-progress";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import Database from "better-sqlite3";
import { guessGroceryEmoji } from "./grocery-emoji";
import { createMemberStore } from "./members";
import { OWNER } from "./owner";
import { zonedToSec } from "./zone";
import { manaPaths } from "./paths";
import { NOTIFICATION_KINDS, NOTIFICATION_TTL_SECONDS, shapeCard } from "./notification-kinds";
import type {
  ThreadRow,
  ThreadMetadata,
  ThreadKind,
  PersonaKey,
  MessageRow,
  MessageRole,
  ToolCalls,
  DoneByWeek,
  GoalRow,
  GoalStatus,
  GoalEventRow,
  GoalEventKind,
  KeyResultRow,
  WeeklyCommitmentRow,
  CommitmentOwner,
  NorthStarRow,
  NorthStarSummary,
  NotificationRow,
  NotificationAction,
  OfficeAppRow,
  OfficeStatus,
  GoalSummary,
  GoalWithKeyResults,
  IsoWeek,
  IsoDate,
  UnixSeconds,
  FinanceCategoryRow,
  FinanceAccountRow,
  FinanceAccountType,
  FinanceTransactionRow,
  FinanceTxType,
  FinanceBudgetRow,
  FinanceNetworthRow,
  FinanceRecurringRow,
  FinanceFrequency,
} from "../types";

// The DB is the owner's data (paths.ts); its schema ships with the code.
const { db: DB_PATH, dashboard: DASHBOARD_ROOT } = manaPaths();
const SCHEMA_PATH = path.join(DASHBOARD_ROOT, "db", "schema.sql");

export const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

try {
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
} catch (e) {
  console.error("schema apply failed:", errMsg(e));
}

// SQLite doesn't support ALTER TABLE ... ADD COLUMN IF NOT EXISTS, so we
// detect and add manually. Idempotent: queries the column list first.
interface PragmaColumn {
  cid: number;
  name: string;
  type: string;
  notnull: 0 | 1;
  dflt_value: string | null;
  pk: 0 | 1;
}
function ensureColumn(table: string, column: string, definition: string): void {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as PragmaColumn[];
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  } catch (e) {
    console.error(`ensureColumn(${table}.${column}) failed:`, errMsg(e));
  }
}
ensureColumn("north_stars", "symbol", "TEXT");
ensureColumn("north_stars", "color", "TEXT");
ensureColumn("weekly_commitments", "key_result_id", "INTEGER REFERENCES key_results(id) ON DELETE SET NULL");
ensureColumn("goals", "color", "TEXT");
ensureColumn("goals", "symbol", "TEXT");
ensureColumn("key_results", "target_date", "TEXT");
ensureColumn("weekly_commitments", "sort_order", "INTEGER DEFAULT 0");
ensureColumn("ideas", "sort_order", "INTEGER DEFAULT 0");
// Task owner: 'you' (default, backfills existing rows) or 'agent'.
ensureColumn("weekly_commitments", "owner", "TEXT NOT NULL DEFAULT 'you'");
// Weekly repeat: a recurring task gets a fresh unticked copy each new week.
// series_id ties the copies together (the first row's id).
// Preserve previously recognized Publisher tasks once when introducing explicit tracking.
const hadPublisherSource = (db.prepare("PRAGMA table_info(weekly_commitments)").all() as PragmaColumn[]).some(c => c.name === "progress_source");
ensureColumn("weekly_commitments", "progress_source", "TEXT");
ensureColumn("key_results", "progress_source", "TEXT");
ensureColumn("key_results", "publisher_target", "INTEGER NOT NULL DEFAULT 1");
ensureColumn("weekly_commitments", "weekly_target", "INTEGER");
ensureColumn("weekly_commitments", "weekly_count", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("weekly_commitments", "recurring", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("weekly_commitments", "series_id", "INTEGER");
if (!hadPublisherSource) {
  // This one-time conversion preserves the old title-based behavior. Future
  // tasks and key results use the selected source regardless of their names.
  const legacyTarget = (value: string): number | null => {
    const title = value.trim().toLowerCase().replace(/[.!]+$/, "").replace(/\s+/g, " ");
    const action = title.replace(/(?:[ /](?:this week|a week|per week|weekly|week))$/, "");
    const quantity = action.match(/\b(\d{1,3})\s*(?:times|x|×)?(?= |$)/);
    const base = action.replace(quantity?.[0] ?? "", "").replace(/ +/g, " ").trim();
    return /^(?:post (?:on|to) linkedin|(?:publish |make )?(?:a )?linkedin posts?|publish (?:a )?posts? on linkedin)$/.test(base)
      ? Number(quantity?.[1]) || 1 : null;
  };
  const results = db.prepare("SELECT id, title FROM key_results").all() as { id: number; title: string }[];
  const markResult = db.prepare("UPDATE key_results SET progress_source = 'publisher', publisher_target = ? WHERE id = ?");
  for (const row of results) {
    const target = legacyTarget(row.title);
    if (target !== null) markResult.run(target, row.id);
  }
  const tasks = db.prepare("SELECT id, title, key_result_id FROM weekly_commitments").all() as { id: number; title: string; key_result_id: number | null }[];
  const markTask = db.prepare("UPDATE weekly_commitments SET progress_source = 'publisher', weekly_target = COALESCE(weekly_target, ?) WHERE id = ?");
  for (const row of tasks) {
    const target = legacyTarget(row.title);
    if (target === null) continue;
    const linked = row.key_result_id == null ? null : db.prepare("SELECT progress_source, publisher_target FROM key_results WHERE id = ?")
      .get(row.key_result_id) as { progress_source: string | null; publisher_target: number } | undefined;
    if (linked?.progress_source !== "publisher") markTask.run(target, row.id);
    else if (target > 1 && target !== linked.publisher_target) {
      db.prepare("UPDATE weekly_commitments SET weekly_target = COALESCE(weekly_target, ?) WHERE id = ?").run(target, row.id);
    }
  }
}

// How many times the task was moved on to a later week unfinished, so the week
// can call out one that keeps getting pulled and never done.
ensureColumn("weekly_commitments", "carried", "INTEGER NOT NULL DEFAULT 0");
// Hidden: taken off the week without being deleted (the week's "hidden" fold,
// The owner 2026-12-07: a delete is a hide with Undo; the real delete waits in
// the fold). Agents, stats and carry-over treat a hidden task as gone.
ensureColumn("weekly_commitments", "hidden", "INTEGER NOT NULL DEFAULT 0");
// Per-thread persona binding (step 5). Existing threads back-fill to
// goals-advisor — that's what every conversation pre-Mana-rename was talking
// to. SQLite requires a literal DEFAULT when adding a NOT NULL column.
ensureColumn("threads", "persona", "TEXT NOT NULL DEFAULT 'goals-advisor'");
// The tool (right-pane mode) a chat was opened in, so the sidebar can file it
// under that tool. Null for chats from before this existed.
ensureColumn("threads", "tool", "TEXT");
// Set when the chat is pinned to the top of the sidebar; null when not.
ensureColumn("threads", "pinned_at", "INTEGER");

// Multi-user scoping. Every user-facing row carries the tailscale login of
// the owner. Denormalized on child tables (key_results, messages, goal_events)
// so queries can filter without joins. Existing rows backfilled to the owner
// at first boot post-migration. The owner comes from the owner file (lib/owner.ts).
const OWNER_BACKFILL = OWNER.login;
for (const t of ["threads", "messages", "goals", "key_results", "weekly_commitments", "goal_events"]) {
  ensureColumn(t, "user_login", "TEXT");
}
for (const t of ["threads", "messages", "goals", "key_results", "weekly_commitments", "goal_events"]) {
  try {
    db.prepare(`UPDATE ${t} SET user_login = ? WHERE user_login IS NULL`).run(OWNER_BACKFILL);
  } catch (e) {
    console.error(`backfill ${t}.user_login failed:`, errMsg(e));
  }
}

db.transaction(() => {
  // Old manual moves could put two occurrences in one week. Keep the active
  // occurrence in its series and preserve any extra rows as standalone tasks.
  db.exec(`
    WITH ranked AS (
      SELECT id, ROW_NUMBER() OVER (
        PARTITION BY user_login, series_id, week
        ORDER BY recurring DESC, done DESC, id
      ) AS position
      FROM weekly_commitments WHERE series_id IS NOT NULL
    )
    UPDATE weekly_commitments SET series_id = NULL, recurring = 0
    WHERE id IN (SELECT id FROM ranked WHERE position > 1);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_commit_series_week
      ON weekly_commitments(user_login, series_id, week);
  `);
}).immediate();

// Per-request user context — set by the server's route handler. Every
// scoped query reads currentUser() rather than taking it as a parameter,
// keeping public function signatures unchanged.
const _userContext = new AsyncLocalStorage<string>();
export function runAsUser<T>(login: string, fn: () => T): T {
  return _userContext.run(login.toLowerCase(), fn);
}
// Out-of-context callers (CLI scripts, boot-time work) fall back to the
// configured owner so nothing silently writes ownerless rows.
export function currentUser(): string {
  return _userContext.getStore() || OWNER_BACKFILL;
}
/** Whether this code runs for the owner and was told so: inside runAsUser with his login. Out of context it is
 *  false, where currentUser() falls back to him. For what only the owner gets, like a model call that isn't sealed
 *  (lib/ai/claude.ts). */
export function runsAsOwner(): boolean {
  return _userContext.getStore() === OWNER_BACKFILL;
}

// One-time migration: copy color + symbol from each goal's linked north star
// down onto the goal row, so the UI can render markers without the join.
// Only fires for goals that don't already have color/symbol set, so re-runs
// are no-ops.
try {
  const migrateGoalIdentity = db.prepare<[], never>(`
    UPDATE goals
    SET color  = COALESCE(color,  (SELECT color  FROM north_stars WHERE slug = goals.north_star)),
        symbol = COALESCE(symbol, (SELECT symbol FROM north_stars WHERE slug = goals.north_star))
    WHERE north_star IS NOT NULL
      AND (color IS NULL OR symbol IS NULL)
  `);
  migrateGoalIdentity.run();
} catch (e) {
  console.error("goal identity backfill failed:", e instanceof Error ? e.message : String(e));
}

// Seed north stars on first boot. Vault has the canonical list — these match.
try {
  const row = db.prepare(`SELECT COUNT(*) as n FROM north_stars`).get() as { n: number } | undefined;
  const count = row?.n ?? 0;
  if (count === 0) {
    const ins = db.prepare(`INSERT INTO north_stars (title, slug, created_at) VALUES (?, ?, ?)`);
    const ts = Math.floor(Date.now() / 1000);
    ins.run("master-class automation engineer", "automation", ts);
    ins.run("master-class storyteller", "storytelling", ts);
  }
} catch (e) {
  console.error("north_stars seed failed:", errMsg(e));
}

const now = (): UnixSeconds => Math.floor(Date.now() / 1000);

// ── threads ──────────────────────────────────────────────────────────────────

interface InsThreadParams {
  title: string | null;
  kind: ThreadKind;
  persona: PersonaKey;
  tool: string | null;
  focus_goal_id: number | null;
  ts: UnixSeconds;
  metadata: string;
  user_login: string;
}
const insThread = db.prepare<InsThreadParams>(`
  INSERT INTO threads (title, kind, persona, tool, focus_goal_id, started_at, last_msg_at, metadata, user_login)
  VALUES (@title, @kind, @persona, @tool, @focus_goal_id, @ts, @ts, @metadata, @user_login)
`);

export interface CreateThreadArgs {
  title?: string | null;
  kind?: ThreadKind;
  persona?: PersonaKey;
  tool?: string | null;
  focusGoalId?: number | null;
  claudeSessionId?: string | null;
  /** The chat runs lean: Mana's own tools, looked up on demand (mentor.ts). */
  lean?: boolean;
}
export interface CreateThreadResult {
  id: number | bigint;
  claudeSessionId: string;
}
export function createThread(
  { title = null, kind = "chat", persona = "goals-advisor", tool = null, focusGoalId = null, claudeSessionId = null, lean = false }: CreateThreadArgs = {}
): CreateThreadResult {
  const sessionId = claudeSessionId || randomUUID();
  const metadata = JSON.stringify(lean ? { claudeSessionId: sessionId, lean: true } : { claudeSessionId: sessionId });
  const info = insThread.run({
    title,
    kind,
    persona,
    tool,
    focus_goal_id: focusGoalId,
    ts: now(),
    metadata,
    user_login: currentUser(),
  });
  return { id: info.lastInsertRowid, claudeSessionId: sessionId };
}

// Raw row as stored in SQLite — metadata is a JSON string.
type ThreadRowRaw = Omit<ThreadRow, "metadata"> & { metadata: string | null };

const getThread = db.prepare<{ id: number | bigint; user_login: string }, ThreadRowRaw>(
  `SELECT * FROM threads WHERE id = @id AND user_login = @user_login`,
);
export function readThread(id: number | bigint): ThreadRow | null {
  const row = getThread.get({ id, user_login: currentUser() });
  if (!row) return null;
  let metadata: ThreadMetadata = {};
  if (row.metadata) {
    try {
      metadata = JSON.parse(row.metadata) as ThreadMetadata;
    } catch {
      metadata = {};
    }
  }
  return { ...row, metadata };
}

interface TouchThreadParams {
  id: number | bigint;
  ts: UnixSeconds;
  title: string | null;
  user_login: string;
}
const touchThread = db.prepare<TouchThreadParams>(
  `UPDATE threads SET last_msg_at = @ts, title = COALESCE(title, @title) WHERE id = @id AND user_login = @user_login`
);
export function bumpThread(id: number | bigint, title: string | null = null): void {
  touchThread.run({ id, ts: now(), title, user_login: currentUser() });
}

export type ThreadListItem = Pick<
  ThreadRow,
  "id" | "title" | "kind" | "persona" | "tool" | "pinned_at" | "started_at" | "last_msg_at" | "closed_at" | "main"
>;
const MAIN_COL = "CASE WHEN json_valid(metadata) AND json_extract(metadata, '$.main') = 1 THEN 1 END AS main";
const THREAD_LIST_COLS = `id, title, kind, persona, tool, pinned_at, started_at, last_msg_at, closed_at, ${MAIN_COL}`;
const listThreadsStmt = db.prepare<{ limit: number; user_login: string }, ThreadListItem>(`
  SELECT ${THREAD_LIST_COLS}
  FROM threads
  WHERE user_login = @user_login AND persona != 'companion'
  ORDER BY main DESC, last_msg_at DESC
  LIMIT @limit
`);
export function listThreads(limit = 20): ThreadListItem[] {
  return listThreadsStmt.all({ limit, user_login: currentUser() });
}

const pinThreadStmt = db.prepare<{ id: number; pinned_at: number | null; user_login: string }>(
  `UPDATE threads SET pinned_at = @pinned_at WHERE id = @id AND user_login = @user_login`,
);
export function setThreadPinned(id: number, pinned: boolean): boolean {
  return pinThreadStmt.run({ id, pinned_at: pinned ? now() : null, user_login: currentUser() }).changes > 0;
}

// Deleting a chat removes its messages (cascade) and their search index rows
// (trigger). Rows elsewhere that point at it (goal events, notifications) keep
// existing with the link cleared. Memory distilled from it lives in the memory
// store and stays.
const deleteThreadStmt = db.prepare<{ id: number; user_login: string }>(
  `DELETE FROM threads WHERE id = @id AND user_login = @user_login`,
);
export function deleteThread(id: number): boolean {
  return deleteThreadStmt.run({ id, user_login: currentUser() }).changes > 0;
}

const renameThreadStmt = db.prepare<{ id: number; title: string; user_login: string }>(
  `UPDATE threads SET title = @title WHERE id = @id AND user_login = @user_login`,
);
export function renameThread(id: number, title: string): boolean {
  return renameThreadStmt.run({ id, title, user_login: currentUser() }).changes > 0;
}

// Swaps the stand-in title for a better one, but only if it's still the
// stand-in: a rename in the meantime wins.
const retitleThreadStmt = db.prepare<{ id: number; from: string; to: string; user_login: string }>(
  `UPDATE threads SET title = @to WHERE id = @id AND title = @from AND user_login = @user_login`,
);
export function retitleThread(id: number, from: string, to: string): boolean {
  return retitleThreadStmt.run({ id, from, to, user_login: currentUser() }).changes > 0;
}

// Chat search for the sidebar's search window: title matches plus message
// text through the messages_fts index. Each word matches as a prefix, all
// words must appear. Private messages stay out, as they do everywhere else.
export interface ThreadSearchHit extends ThreadListItem {
  snippet: string | null;
}
const searchTitlesStmt = db.prepare<{ like: string; user_login: string }, ThreadListItem>(`
  SELECT ${THREAD_LIST_COLS}
  FROM threads
  WHERE user_login = @user_login AND persona != 'companion' AND title LIKE @like ESCAPE '\\'
  ORDER BY last_msg_at DESC
  LIMIT 30
`);
const searchMessagesStmt = db.prepare<{ match: string; user_login: string }, ThreadListItem & { snippet: string }>(`
  SELECT t.id, t.title, t.kind, t.persona, t.tool, t.pinned_at, t.started_at, t.last_msg_at, t.closed_at,
         CASE WHEN json_valid(t.metadata) AND json_extract(t.metadata, '$.main') = 1 THEN 1 END AS main,
         snippet(messages_fts, 0, '', '', '…', 12) AS snippet
  FROM messages_fts
  JOIN messages m ON m.id = messages_fts.rowid
  JOIN threads t ON t.id = m.thread_id
  WHERE messages_fts MATCH @match AND m.private = 0
    AND t.user_login = @user_login AND t.persona != 'companion'
  ORDER BY m.created_at DESC
  LIMIT 200
`);
export function searchThreads(query: string): ThreadSearchHit[] {
  const words = query.trim().split(/\s+/).map((w) => w.replace(/"/g, "")).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  const user_login = currentUser();
  const like = `%${query.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const hits = new Map<number, ThreadSearchHit>();
  for (const t of searchTitlesStmt.all({ like, user_login })) hits.set(t.id, { ...t, snippet: null });
  try {
    const match = words.map((w) => `"${w}"*`).join(" ");
    for (const row of searchMessagesStmt.all({ match, user_login })) {
      if (hits.size >= 30) break;
      if (!hits.has(row.id)) hits.set(row.id, row);
    }
  } catch (e) {
    console.error("searchThreads: fts query failed:", errMsg(e));
  }
  return [...hits.values()];
}

// ── messages ─────────────────────────────────────────────────────────────────

interface InsMessageParams {
  thread_id: number | bigint;
  role: MessageRole;
  content: string;
  tool_calls: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  ts: UnixSeconds;
  private: 0 | 1;
  user_login: string;
}
const insMessage = db.prepare<InsMessageParams>(`
  INSERT INTO messages (thread_id, role, content, tool_calls, tokens_in, tokens_out, created_at, private, user_login)
  VALUES (@thread_id, @role, @content, @tool_calls, @tokens_in, @tokens_out, @ts, @private, @user_login)
`);

export interface AddMessageArgs {
  threadId: number | bigint;
  role: MessageRole;
  content: string;
  toolCalls?: ToolCalls | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  isPrivate?: boolean;
}
export function addMessage(
  { threadId, role, content, toolCalls = null, tokensIn = null, tokensOut = null, isPrivate = false }: AddMessageArgs
): number | bigint {
  const info = insMessage.run({
    thread_id: threadId,
    role,
    content,
    tool_calls: toolCalls ? JSON.stringify(toolCalls) : null,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
    ts: now(),
    private: isPrivate ? 1 : 0,
    user_login: currentUser(),
  });
  bumpThread(threadId);
  return info.lastInsertRowid;
}

interface MessageListRowRaw {
  id: number;
  role: MessageRole;
  content: string;
  tool_calls: string | null;
  created_at: UnixSeconds;
}
export interface MessageListItem {
  id: number;
  role: MessageRole;
  content: string;
  tool_calls: ToolCalls | null;
  created_at: UnixSeconds;
}
const listMessages = db.prepare<{ thread_id: number | bigint; user_login: string }, MessageListRowRaw>(`
  SELECT id, role, content, tool_calls, created_at
  FROM messages
  WHERE thread_id = @thread_id AND user_login = @user_login
  ORDER BY created_at ASC, id ASC
`);
const asListItem = (m: MessageListRowRaw): MessageListItem => ({ ...m, tool_calls: m.tool_calls ? (JSON.parse(m.tool_calls) as ToolCalls) : null });
export function getMessages(threadId: number | bigint): MessageListItem[] {
  return listMessages.all({ thread_id: threadId, user_login: currentUser() }).map(asListItem);
}

const messagePageStmt = db.prepare<{ thread_id: number; before: number; n: number; user_login: string }, MessageListRowRaw>(`
  SELECT id, role, content, tool_calls, created_at
  FROM messages
  WHERE thread_id = @thread_id AND user_login = @user_login AND id < @before
  ORDER BY id DESC LIMIT @n
`);
/** A chat's last n messages, oldest first, or the n before the message `before`. more: there are earlier ones. Mana's
 *  running conversation never ends, so the chat opens on its end and asks for the rest. */
export function messagePage(threadId: number, n: number, before = Number.MAX_SAFE_INTEGER): { messages: MessageListItem[]; more: boolean } {
  const rows = messagePageStmt.all({ thread_id: threadId, before, n: n + 1, user_login: currentUser() });
  return { messages: rows.slice(0, n).reverse().map(asListItem), more: rows.length > n };
}

const countMentorMessages = db.prepare<{ thread_id: number | bigint; user_login: string }, { n: number }>(
  `SELECT COUNT(*) as n FROM messages WHERE thread_id = @thread_id AND role = 'mentor' AND user_login = @user_login`
);
export function mentorMessageCount(threadId: number | bigint): number {
  return countMentorMessages.get({ thread_id: threadId, user_login: currentUser() })?.n ?? 0;
}

// Update a message's content (used to incrementally persist streaming mentor
// replies so a mid-stream page refresh still shows what was delivered).
const updateMessageContent = db.prepare<{ id: number | bigint; content: string; tokens_in: number | null; tokens_out: number | null; user_login: string }, never>(
  `UPDATE messages SET content = @content, tokens_in = COALESCE(@tokens_in, tokens_in), tokens_out = COALESCE(@tokens_out, tokens_out) WHERE id = @id AND user_login = @user_login`,
);
export function patchMessageContent(
  id: number | bigint,
  content: string,
  tokensIn: number | null = null,
  tokensOut: number | null = null,
): void {
  updateMessageContent.run({ id, content, tokens_in: tokensIn, tokens_out: tokensOut, user_login: currentUser() });
}

// All messages from the current user since a unix timestamp, oldest first.
// Joins thread title so the distillation prompt has session-level context.
interface RecentMessageRow {
  id: number;
  thread_id: number;
  thread_title: string | null;
  role: MessageRole;
  content: string;
  created_at: UnixSeconds;
}
const recentMessagesStmt = db.prepare<{ since: UnixSeconds; user_login: string }, RecentMessageRow>(`
  SELECT m.id, m.thread_id, t.title AS thread_title, m.role, m.content, m.created_at
  FROM messages m
  JOIN threads t ON t.id = m.thread_id
  WHERE m.user_login = @user_login AND m.created_at >= @since
  ORDER BY m.created_at ASC
`);
// One message the current user wrote, by id (releasing a held memory source).
const userMessageStmt = db.prepare<{ id: number; user_login: string }, { content: string }>(
  `SELECT content FROM messages WHERE id = @id AND user_login = @user_login AND role = 'user'`,
);
export function userMessageContent(id: number): string | null {
  return userMessageStmt.get({ id, user_login: currentUser() })?.content ?? null;
}

export function recentMessages(sinceTs: number): RecentMessageRow[] {
  return recentMessagesStmt.all({ since: sinceTs, user_login: currentUser() });
}

// Returns every distinct user_login that has at least one chat — used by
// the nightly distillation to know whose vaults to walk.
const distinctUsersStmt = db.prepare<[], { user_login: string }>(
  `SELECT DISTINCT user_login FROM messages WHERE user_login IS NOT NULL`,
);
export function allUserLogins(): string[] {
  return distinctUsersStmt.all().map((r) => r.user_login).filter(Boolean);
}

// ── audit ────────────────────────────────────────────────────────────────────

interface InsAuditParams {
  thread_id: number | bigint | null;
  message_id: number | bigint | null;
  tool: string;
  params: string | null;
  result: string | null;
  succeeded: 0 | 1;
  ts: UnixSeconds;
}
const insAudit = db.prepare<InsAuditParams>(`
  INSERT INTO audit (thread_id, message_id, tool, params, result, succeeded, created_at)
  VALUES (@thread_id, @message_id, @tool, @params, @result, @succeeded, @ts)
`);

export interface LogAuditArgs {
  threadId?: number | bigint | null;
  messageId?: number | bigint | null;
  tool: string;
  params?: unknown;
  result?: unknown;
  succeeded?: boolean;
}
export function logAudit(
  { threadId = null, messageId = null, tool, params = null, result = null, succeeded = true }: LogAuditArgs
): void {
  insAudit.run({
    thread_id: threadId,
    message_id: messageId,
    tool,
    params: params != null ? JSON.stringify(params) : null,
    result: result != null ? JSON.stringify(result) : null,
    succeeded: succeeded ? 1 : 0,
    ts: now(),
  });
}

// ── goals ────────────────────────────────────────────────────────────────────

interface InsGoalParams {
  title: string;
  definition: string;
  north_star: string | null;
  status: GoalStatus;
  daily_focus: 0 | 1;
  target_date: IsoDate | null;
  ts: UnixSeconds;
  user_login: string;
}
const insGoal = db.prepare<InsGoalParams>(`
  INSERT INTO goals (title, definition, north_star, status, daily_focus, target_date, created_at, user_login)
  VALUES (@title, @definition, @north_star, @status, @daily_focus, @target_date, @ts, @user_login)
`);

export interface CreateGoalArgs {
  title: string;
  definition: string;
  northStar?: string | null;
  dailyFocus?: boolean;
  targetDate?: IsoDate | null;
}
export function createGoal(
  { title, definition, northStar = null, dailyFocus = true, targetDate = null }: CreateGoalArgs
): number | bigint {
  const info = insGoal.run({
    title,
    definition,
    north_star: northStar,
    status: "active",
    daily_focus: dailyFocus ? 1 : 0,
    target_date: targetDate,
    ts: now(),
    user_login: currentUser(),
  });
  insGoalEvent.run({
    goal_id: info.lastInsertRowid,
    event: "created",
    from_value: null,
    to_value: title,
    ts: now(),
    user_login: currentUser(),
  });
  return info.lastInsertRowid;
}

const listActiveGoals = db.prepare<{ user_login: string }, GoalRow>(
  `SELECT * FROM goals WHERE status = 'active' AND user_login = @user_login ORDER BY created_at ASC`
);
export function activeGoals(): GoalRow[] {
  return listActiveGoals.all({ user_login: currentUser() });
}

// "Off the active board" = anything not active. Shipped, killed, paused
// all hide from the main list; the archived toggle reveals them all so
// nothing becomes unreachable.
const listArchivedGoals = db.prepare<{ user_login: string }, GoalRow>(
  `SELECT * FROM goals WHERE status IN ('killed','shipped','paused') AND user_login = @user_login ORDER BY closed_at DESC, created_at ASC`
);
export function archivedGoals(): GoalRow[] {
  return listArchivedGoals.all({ user_login: currentUser() });
}

// Hard delete — removes the row entirely. FK cascades to key_results and
// goal_events. Use only after archive (status='killed') — the cockpit UI
// gates this behind a separate "delete permanently" confirm.
const destroyGoalStmt = db.prepare<{ id: number | bigint; user_login: string }>(
  `DELETE FROM goals WHERE id = @id AND user_login = @user_login`,
);
export function destroyGoal(id: number | bigint): void {
  destroyGoalStmt.run({ id, user_login: currentUser() });
}

const getGoalStmt = db.prepare<{ id: number | bigint; user_login: string }, GoalRow>(
  `SELECT * FROM goals WHERE id = @id AND user_login = @user_login`,
);
interface InsGoalEventParams {
  goal_id: number | bigint;
  event: GoalEventKind;
  from_value: string | null;
  to_value: string | null;
  ts: UnixSeconds;
  user_login: string;
}
const insGoalEvent = db.prepare<InsGoalEventParams>(`
  INSERT INTO goal_events (goal_id, event, from_value, to_value, changed_at, user_login)
  VALUES (@goal_id, @event, @from_value, @to_value, @ts, @user_login)
`);
interface UpdateGoalParams {
  id: number | bigint;
  title: string | null;
  definition: string | null;
  north_star: string | null;
  target_date: IsoDate | null;
  status: GoalStatus | null;
  color: string | null;
  symbol: string | null;
  ts: UnixSeconds;
  user_login: string;
}
const updateGoal = db.prepare<UpdateGoalParams>(`
  UPDATE goals
  SET title = COALESCE(@title, title),
      definition = COALESCE(@definition, definition),
      north_star = COALESCE(@north_star, north_star),
      target_date = COALESCE(@target_date, target_date),
      status = COALESCE(@status, status),
      color = COALESCE(@color, color),
      symbol = COALESCE(@symbol, symbol),
      closed_at = CASE WHEN @status IN ('shipped','killed') THEN @ts ELSE closed_at END
  WHERE id = @id AND user_login = @user_login
`);

export interface PatchGoalFields {
  title?: string | null;
  definition?: string | null;
  northStar?: string | null;
  targetDate?: IsoDate | null;
  status?: GoalStatus | null;
  color?: string | null;
  symbol?: string | null;
}
export function patchGoal(id: number | bigint, fields: PatchGoalFields): void {
  const user_login = currentUser();
  const before = getGoalStmt.get({ id, user_login });
  if (!before) return;
  updateGoal.run({
    id,
    title: fields.title ?? null,
    definition: fields.definition ?? null,
    north_star: fields.northStar ?? null,
    target_date: fields.targetDate ?? null,
    status: fields.status ?? null,
    color: fields.color ?? null,
    symbol: fields.symbol ?? null,
    ts: now(),
    user_login,
  });
  const after = getGoalStmt.get({ id, user_login });
  if (!after) return;
  // Log any field that actually changed.
  const events: Array<[keyof GoalRow, GoalEventKind]> = [
    ["title", "rename"],
    ["north_star", "star"],
    ["target_date", "target_date"],
    ["status", "status"],
  ];
  for (const [field, ev] of events) {
    const b = before[field];
    const a = after[field];
    if (b !== a) {
      insGoalEvent.run({
        goal_id: id,
        event: ev,
        from_value: b == null ? null : String(b),
        to_value: a == null ? null : String(a),
        ts: now(),
        user_login,
      });
    }
  }
}

const restoreGoalStmt = db.prepare<{ id: number | bigint; north_star: string | null; target_date: string | null; user_login: string }>(
  `UPDATE goals SET north_star = @north_star, target_date = @target_date WHERE id = @id AND user_login = @user_login`,
);
/** Sets north_star and target_date as given, nulls included. The companion's undo uses it. */
export function restoreGoalFields(id: number | bigint, f: { north_star: string | null; target_date: string | null }): void {
  restoreGoalStmt.run({ id, north_star: f.north_star, target_date: f.target_date, user_login: currentUser() });
}

const listGoalEvents = db.prepare<{ goal_id: number | bigint; user_login: string }, GoalEventRow>(
  `SELECT * FROM goal_events WHERE goal_id = @goal_id AND user_login = @user_login ORDER BY changed_at DESC`
);
export function goalEvents(goalId: number | bigint): GoalEventRow[] {
  return listGoalEvents.all({ goal_id: goalId, user_login: currentUser() });
}

// ── key results ──────────────────────────────────────────────────────────────

interface InsKRParams {
  goal_id: number | bigint;
  title: string;
  sort_order: number;
  ts: UnixSeconds;
  user_login: string;
}
const insKR = db.prepare<InsKRParams>(`
  INSERT INTO key_results (goal_id, title, sort_order, created_at, user_login)
  VALUES (@goal_id, @title, @sort_order, @ts, @user_login)
`);
export interface CreateKeyResultArgs {
  goalId: number | bigint;
  title: string;
  sortOrder?: number;
}
export function createKeyResult({ goalId, title, sortOrder = 0 }: CreateKeyResultArgs): number | bigint {
  const info = insKR.run({
    goal_id: goalId,
    title,
    sort_order: sortOrder,
    ts: now(),
    user_login: currentUser(),
  });
  return info.lastInsertRowid;
}

const listKRs = db.prepare<{ goal_id: number | bigint; user_login: string }, KeyResultRow>(
  `SELECT * FROM key_results WHERE goal_id = @goal_id AND user_login = @user_login ORDER BY sort_order ASC, id ASC`
);
export function keyResults(goalId: number | bigint): KeyResultRow[] {
  return listKRs.all({ goal_id: goalId, user_login: currentUser() });
}

interface ToggleKRParams {
  id: number | bigint;
  done: 0 | 1;
  ts: UnixSeconds;
  user_login: string;
}
const toggleKR = db.prepare<ToggleKRParams>(`
  UPDATE key_results
  SET done = @done,
      completed_at = CASE WHEN @done = 1 THEN @ts ELSE NULL END
  WHERE id = @id AND user_login = @user_login
`);
export function setKeyResultDone(id: number | bigint, done: boolean | 0 | 1): void {
  toggleKR.run({ id, done: done ? 1 : 0, ts: now(), user_login: currentUser() });
}

const delKR = db.prepare<{ id: number | bigint; user_login: string }>(
  `DELETE FROM key_results WHERE id = @id AND user_login = @user_login`,
);
export function deleteKeyResult(id: number | bigint): void {
  delKR.run({ id, user_login: currentUser() });
}

const renameKR = db.prepare<{ id: number | bigint; title: string; user_login: string }>(
  `UPDATE key_results SET title = @title WHERE id = @id AND user_login = @user_login`
);
export function renameKeyResult(id: number | bigint, title: string): void {
  const t = String(title || "").trim();
  if (!t) return;
  renameKR.run({ id, title: t, user_login: currentUser() });
}

const setKRDate = db.prepare<{ id: number | bigint; target_date: string | null; user_login: string }>(
  `UPDATE key_results SET target_date = @target_date WHERE id = @id AND user_login = @user_login`
);
export function setKeyResultSource(id: number | bigint, source: "publisher" | null, target?: number): void {
  if (target !== undefined && (!Number.isInteger(target) || target < 1 || target > 999)) return;
  db.prepare("UPDATE key_results SET progress_source = ?, publisher_target = COALESCE(?, publisher_target) WHERE id = ? AND user_login = ?")
    .run(source, target ?? null, id, currentUser());
}

export function setKeyResultTargetDate(id: number | bigint, date: string | null): void {
  const v = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
  setKRDate.run({ id, target_date: v, user_login: currentUser() });
}

const setKRSort = db.prepare<{ id: number | bigint; sort_order: number; user_login: string }>(
  `UPDATE key_results SET sort_order = @sort_order WHERE id = @id AND user_login = @user_login`
);
export function setKeyResultSortOrder(id: number | bigint, sortOrder: number): void {
  setKRSort.run({ id, sort_order: sortOrder, user_login: currentUser() });
}

const setKRGoal = db.prepare<{ id: number | bigint; goal_id: number | bigint; user_login: string }>(
  `UPDATE key_results SET goal_id = @goal_id WHERE id = @id AND user_login = @user_login`
);
const setKRTasksGoal = db.prepare<{ id: number | bigint; goal_id: number | bigint; user_login: string }>(
  `UPDATE weekly_commitments SET goal_id = @goal_id WHERE key_result_id = @id AND user_login = @user_login`
);

/** Drop a KR at an arbitrary target index within its goal. Renumbers every
 * sibling 0..N so the list stays stable.
 *
 * goalId names another goal of his: the KR moves there, to targetIndex among
 * that goal's KRs (past the end: last), and its tasks follow it, since a task
 * under a KR carries the KR's goal too. Both goals are renumbered. A goal that
 * isn't his moves nothing. */
export function reorderKeyResult(id: number | bigint, targetIndex: number, goalId?: number | bigint | null): void {
  const row = getKRGoal.get({ id, user_login: currentUser() });
  if (!row) return;
  if (goalId != null && Number(goalId) !== Number(row.goal_id)) {
    const user_login = currentUser();
    if (!getGoalStmt.get({ id: goalId, user_login })) return;
    const left = keyResults(row.goal_id).filter((k) => Number(k.id) !== Number(id));
    const joined: (number | bigint)[] = keyResults(goalId).map((k) => k.id);
    joined.splice(Math.max(0, Math.min(targetIndex, joined.length)), 0, id);
    db.transaction(() => {
      setKRGoal.run({ id, goal_id: goalId, user_login });
      setKRTasksGoal.run({ id, goal_id: goalId, user_login });
      left.forEach((k, i) => setKRSort.run({ id: k.id, sort_order: i, user_login }));
      joined.forEach((k, i) => setKRSort.run({ id: k, sort_order: i, user_login }));
    })();
    return;
  }
  const krs = keyResults(row.goal_id);
  const fromIdx = krs.findIndex((k) => Number(k.id) === Number(id));
  if (fromIdx < 0) return;
  const clamped = Math.max(0, Math.min(targetIndex, krs.length - 1));
  if (clamped === fromIdx) return;
  const next = krs.slice();
  const [moved] = next.splice(fromIdx, 1);
  if (!moved) return;
  next.splice(clamped, 0, moved);
  const tx = db.transaction(() => {
    for (let i = 0; i < next.length; i++) {
      setKRSort.run({ id: next[i]!.id, sort_order: i, user_login: currentUser() });
    }
  });
  tx();
}

/** Move a KR one step up or down within its goal. Renumbers in-place so the
 * KR list stays stable (no gaps that drift over time). */
export function moveKeyResult(id: number | bigint, direction: "up" | "down"): void {
  const row = getKRGoal.get({ id, user_login: currentUser() });
  if (!row) return;
  const krs = keyResults(row.goal_id);
  const idx = krs.findIndex((k) => Number(k.id) === Number(id));
  if (idx < 0) return;
  const swap = direction === "up" ? idx - 1 : idx + 1;
  if (swap < 0 || swap >= krs.length) return;
  // Reassign every sort_order in order, swapping idx and swap. Idempotent.
  const next = krs.slice();
  const tmp = next[idx]!;
  next[idx] = next[swap]!;
  next[swap] = tmp;
  const tx = db.transaction(() => {
    for (let i = 0; i < next.length; i++) {
      setKRSort.run({ id: next[i]!.id, sort_order: i, user_login: currentUser() });
    }
  });
  tx();
}

// ── weekly commitments ───────────────────────────────────────────────────────

interface InsCommitParams {
  week: IsoWeek;
  title: string;
  goal_id: number | bigint | null;
  key_result_id: number | bigint | null;
  ts: UnixSeconds;
  user_login: string;
  sort_order: number;
  owner: CommitmentOwner;
}
const insCommit = db.prepare<InsCommitParams>(`
  INSERT INTO weekly_commitments (week, title, goal_id, key_result_id, created_at, user_login, sort_order, owner)
  VALUES (@week, @title, @goal_id, @key_result_id, @ts, @user_login, @sort_order, @owner)
`);
const maxSortOrderStmt = db.prepare<{ week: IsoWeek; user_login: string }, { max_sort: number | null }>(
  `SELECT MAX(sort_order) AS max_sort FROM weekly_commitments WHERE week = @week AND user_login = @user_login`
);
const getKRGoal = db.prepare<{ id: number | bigint; user_login: string }, { goal_id: number }>(
  `SELECT goal_id FROM key_results WHERE id = @id AND user_login = @user_login`
);

export interface CreateWeeklyCommitmentArgs {
  week: IsoWeek;
  title: string;
  goalId?: number | bigint | null;
  keyResultId?: number | bigint | null;
  owner?: CommitmentOwner;
  recurring?: boolean;
}
export function createWeeklyCommitment(
  { week, title, goalId = null, keyResultId = null, owner = "you", recurring = false }: CreateWeeklyCommitmentArgs
): number | bigint {
  const user_login = currentUser();
  if (goalId && !keyResultId) keyResultId = matchingKR(title, keyResults(goalId));
  // If linked to a KR, derive parent goal automatically so the row carries
  // both refs and the marker/aggregation logic Just Works.
  let resolvedGoalId: number | bigint | null = goalId;
  if (keyResultId) {
    const kr = getKRGoal.get({ id: keyResultId, user_login });
    if (kr) resolvedGoalId = kr.goal_id;
  }
  return db.transaction(() => {
    const maxRow = maxSortOrderStmt.get({ week, user_login });
    const sort_order = (maxRow?.max_sort ?? -1) + 1;
    const info = insCommit.run({
      week,
      title,
      goal_id: resolvedGoalId,
      key_result_id: keyResultId,
      ts: now(),
      user_login,
      sort_order,
      owner,
    });
    if (recurring) setCommitmentRecurring(info.lastInsertRowid, true);
    return info.lastInsertRowid;
  }).immediate();
}

// Order by creation order only — keeps a commit in its original slot when
// toggled done, so the list doesn't reshuffle as the week progresses.
const listCommitsForWeek = db.prepare<{ week: IsoWeek; user_login: string }, WeeklyCommitmentRow>(
  `SELECT * FROM weekly_commitments WHERE week = @week AND user_login = @user_login ORDER BY sort_order ASC NULLS LAST, created_at ASC`
);
/** The week's tasks. Hidden ones only when asked for: the cockpit shows them in a fold; everyone else treats them as gone. */
export function weeklyCommitments(week: IsoWeek, opts: { includeHidden?: boolean } = {}): WeeklyCommitmentRow[] {
  const rows = listCommitsForWeek.all({ week, user_login: currentUser() });
  return opts.includeHidden ? rows : rows.filter((c) => !c.hidden);
}

// A task belongs to a goal directly or through its key result.
const doneTasksByGoal = db.prepare<{ since: IsoWeek; user_login: string }, { goal_id: number; week: IsoWeek; n: number }>(
  `SELECT COALESCE(c.goal_id, k.goal_id) AS goal_id, c.week, COUNT(*) AS n
     FROM weekly_commitments c LEFT JOIN key_results k ON k.id = c.key_result_id
    WHERE c.done = 1 AND c.week >= @since AND c.user_login = @user_login AND COALESCE(c.goal_id, k.goal_id) IS NOT NULL
    GROUP BY 1, 2`
);
/** Tasks finished per goal and week, from the week given on. Weeks with none are left out. */
export function doneByWeek(since: IsoWeek): Map<number, DoneByWeek> {
  const out = new Map<number, DoneByWeek>();
  for (const r of doneTasksByGoal.all({ since, user_login: currentUser() })) {
    const weeks = out.get(r.goal_id) ?? {};
    weeks[r.week] = r.n;
    out.set(r.goal_id, weeks);
  }
  return out;
}

// Tracking is explicitly selected on a task or its key result. A task can
// override an inherited source with "manual". Titles only supply the target.
function linkedInTarget(task: WeeklyCommitmentRow): number | null {
  const source = task.progress_source ?? (task.key_result_id == null ? null :
    (db.prepare("SELECT progress_source FROM key_results WHERE id = ? AND user_login = ?")
      .get(task.key_result_id, currentUser()) as { progress_source: string | null } | undefined)?.progress_source);
  if (source !== "publisher") return null;
  if (task.weekly_target != null || task.progress_source != null || task.key_result_id == null) return taskTarget(task);
  const kr = db.prepare("SELECT publisher_target FROM key_results WHERE id = ? AND user_login = ?")
    .get(task.key_result_id, currentUser()) as { publisher_target: number } | undefined;
  return kr?.publisher_target ?? 1;
}

/** Reconcile once per week read or Publisher change. Count posted rows by
 * publication time, never by import time or the number of sync events. */
export function syncPublisherProgress(week: IsoWeek, rows = weeklyCommitments(week)): boolean {
  const targets = rows.filter(c => !c.hidden && linkedInTarget(c) !== null);
  if (!targets.length) return false;
  // Publisher is an optional tool. Leave manual tasks alone without its table.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publisher_drafts'").get()) return false;
  ensurePublisherSchema();
  const start = plannerWeekStart(week);
  const login = currentUser();
  const posts = db.prepare<[string, number, number], { at: number }>(`
    SELECT MIN(posted_at) AS at FROM publisher_drafts
    WHERE user_login = ? AND status = 'posted' AND COALESCE(format, 'post') = 'post'
      AND posted_at >= ? AND posted_at < ?
    GROUP BY COALESCE(NULLIF(li_activity_urn,''), NULLIF(post_urn,''), NULLIF(post_url,''), id)
    ORDER BY at`).all(login, start, start + 7 * 86400);
  const save = db.prepare(`UPDATE weekly_commitments SET weekly_count = ?, done = ?, completed_at = ?
    WHERE id = ? AND user_login = ? AND week = ?`);
  let changed = false;
  for (const task of targets) {
    const target = linkedInTarget(task)!;
    const count = posts.length;
    const done = count >= target ? 1 : 0;
    const completed = posts[target - 1]?.at ?? null;
    task.publisher_count = posts.length;
    task.weekly_target = target;
    if (task.weekly_count === count && task.done === done && task.completed_at === completed) continue;
    save.run(count, done, completed, task.id, login, week);
    Object.assign(task, { weekly_count: count, done, completed_at: completed });
    changed = true;
  }
  return changed;
}

// One clipper import can write multiple posts and correct their dates in
// the same turn. Wait for those timestamps before notifying open Weekly tabs.
let publisherListener: ((login: string) => void) | undefined;
export function onPublishedPostsChanged(fn: (login: string) => void): void {
  publisherListener = fn;
}
const pendingPublishers = new Set<string>();
function publishedPostsChanged() {
  const login = currentUser();
  if (!publisherListener || pendingPublishers.has(login)) return;
  pendingPublishers.add(login);
  queueMicrotask(() => {
    pendingPublishers.delete(login);
    try { runAsUser(login, () => publisherListener?.(login)); }
    catch (err) { console.error("[publisher] weekly progress:", err); }
  });
}

interface ToggleCommitParams {
  id: number | bigint;
  done: 0 | 1;
  ts: UnixSeconds;
  user_login: string;
}
const toggleCommit = db.prepare<ToggleCommitParams>(`
  UPDATE weekly_commitments
  SET done = @done, weekly_count = 0,
      completed_at = CASE WHEN @done = 1 THEN @ts ELSE NULL END
  WHERE id = @id AND user_login = @user_login
`);
export function setCommitmentDone(id: number | bigint, done: boolean | 0 | 1): void {
  toggleCommit.run({ id, done: done ? 1 : 0, ts: now(), user_login: currentUser() });
}

const setCommitHidden = db.prepare<{ id: number | bigint; hidden: 0 | 1; user_login: string }>(
  `UPDATE weekly_commitments SET hidden = @hidden WHERE id = @id AND user_login = @user_login`,
);
const setCommitSeriesHiddenFromWeek = db.prepare<{ series_id: number; week: IsoWeek; hidden: 0 | 1; user_login: string }>(
  `UPDATE weekly_commitments SET hidden = @hidden
   WHERE series_id = @series_id AND week >= @week AND user_login = @user_login`,
);
/**
 * Hide a task (or show it again). A repeating task hides from its week on,
 * the way the old delete removed "this and future"; a hidden row never seeds
 * the next week, so hiding stops the repeat and showing it resumes it.
 */
export function setCommitmentHidden(id: number | bigint, hidden: boolean): void {
  const user_login = currentUser();
  const row = getCommitStmt.get({ id, user_login });
  if (!row) return;
  const h: 0 | 1 = hidden ? 1 : 0;
  if (row.series_id == null) setCommitHidden.run({ id, hidden: h, user_login });
  else setCommitSeriesHiddenFromWeek.run({ series_id: row.series_id, week: row.week, hidden: h, user_login });
}

const delCommit = db.prepare<{ id: number | bigint; user_login: string }>(
  `DELETE FROM weekly_commitments WHERE id = @id AND user_login = @user_login`,
);
export function deleteCommitment(id: number | bigint): void {
  delCommit.run({ id, user_login: currentUser() });
}

// A recurring commitment is a chain of real weekly rows. Removing only the
// visible row leaves the preceding copy as the latest active template, so the
// task is spawned again the next time this or a later week is opened.
//
// Delete the selected occurrence and every materialised occurrence after it,
// then end the surviving history's recurrence. Earlier rows, including their
// checked/unchecked state and completion timestamps, are otherwise untouched.
const delCommitSeriesFromWeek = db.prepare<{ series_id: number; week: IsoWeek; user_login: string }>(
  `DELETE FROM weekly_commitments
   WHERE series_id = @series_id AND week >= @week AND user_login = @user_login`,
);
const endCommitSeriesBeforeWeek = db.prepare<{ series_id: number; week: IsoWeek; user_login: string }>(
  `UPDATE weekly_commitments SET recurring = 0
   WHERE series_id = @series_id AND week < @week AND user_login = @user_login`,
);
export function deleteCommitmentAndFuture(id: number | bigint): number {
  const user_login = currentUser();
  const row = getCommitStmt.get({ id, user_login });
  if (!row) return 0;
  if (row.series_id == null) return delCommit.run({ id, user_login }).changes;

  return db.transaction(() => {
    const removed = delCommitSeriesFromWeek.run({
      series_id: row.series_id!,
      week: row.week,
      user_login,
    }).changes;
    endCommitSeriesBeforeWeek.run({
      series_id: row.series_id!,
      week: row.week,
      user_login,
    });
    return removed;
  })();
}

// Move a commitment from one week to another. Preserves goal_id / kr_id /
// done state — but typically called on undone tasks during Monday carry-over
// or Friday weekly close. Same row, new week field.
// Moving it on to a later week while unfinished counts as one more pull.
const moveCommit = db.prepare<{ id: number | bigint; week: IsoWeek; user_login: string }>(
  `UPDATE weekly_commitments AS source
   SET carried = carried + CASE WHEN @week > week AND done = 0 AND recurring = 0 THEN 1 ELSE 0 END, week = @week
   WHERE id = @id AND user_login = @user_login
     AND NOT EXISTS (
       SELECT 1 FROM weekly_commitments AS dest
       WHERE dest.user_login = @user_login AND dest.series_id = source.series_id
         AND dest.week = @week AND dest.id <> source.id
     )`,
);
export function carryCommitment(id: number | bigint, week: IsoWeek): boolean {
  return moveCommit.run({ id, week, user_login: currentUser() }).changes === 1;
}

const getCommitStmt = db.prepare<{ id: number | bigint; user_login: string }, WeeklyCommitmentRow>(
  `SELECT * FROM weekly_commitments WHERE id = @id AND user_login = @user_login`,
);
// Single-row lookup: MCP edit tools read the current title/links before
// changing them, so they can validate the id and describe the change.
export function getCommitment(id: number | bigint): WeeklyCommitmentRow | undefined {
  return getCommitStmt.get({ id, user_login: currentUser() });
}

// Monday pull: move last week's unfinished tasks into this week. Same rows
// (goal/KR links kept), new week field.
//
// A repeating task never moves. Its series already gives every week its own
// copy, so moving last week's unfinished one used to leave this week with two
// (2026-11-29: "it always happens on a Monday when I click pull").
// Last week's copy stays where it is, unticked, as the week it was missed, and
// this week gets its copy from the series. The same goes for a task whose
// series was switched off but already has a copy in `toWeek`, and for a
// one-off whose twin was planned into `toWeek` ahead of time.
const seriesRowsInWeek = db.prepare<{ series_id: number; week: IsoWeek; user_login: string }, { n: number }>(
  `SELECT COUNT(*) AS n FROM weekly_commitments WHERE series_id = @series_id AND week = @week AND user_login = @user_login`,
);
/** What a pull from `fromWeek` into `toWeek` would move (the pull button's count). */
export function carryableUndone(fromWeek: IsoWeek, toWeek: IsoWeek): WeeklyCommitmentRow[] {
  if (fromWeek === toWeek) return [];
  const user_login = currentUser();
  // A task already in `toWeek` under the same title, goal, KR and owner (one
  // planned ahead for every week, not set to repeat) stays put too: moving
  // last week's copy in made two (2026-12-01).
  const there = new Set(weeklyCommitments(toWeek).map(recurringMatchKey));
  return weeklyCommitments(fromWeek).filter((c) => !c.done && !c.recurring && !there.has(recurringMatchKey(c))
    && (c.series_id == null || seriesRowsInWeek.get({ series_id: c.series_id, week: toWeek, user_login })!.n === 0));
}
/** Returns how many moved. Repeating tasks get this week's copy from their series instead. */
export function carryOverUndone(fromWeek: IsoWeek, toWeek: IsoWeek): number {
  if (fromWeek === toWeek) return 0;
  const user_login = currentUser();
  return db.transaction(() => {
    if (toWeek > fromWeek) spawnRecurring(toWeek);
    const moving = carryableUndone(fromWeek, toWeek);
    for (const c of moving) moveCommit.run({ id: c.id, week: toWeek, user_login });
    return moving.length;
  }).immediate();
}

// Repeat changes the schedule from the selected week forward.
const setCommitRecurring = db.prepare<{ id: number | bigint; on: 0 | 1; user_login: string }>(
  `UPDATE weekly_commitments SET recurring = @on, series_id = COALESCE(series_id, CASE WHEN @on = 1 THEN id END)
   WHERE id = @id AND user_login = @user_login`,
);
const setSeriesRecurringFrom = db.prepare<{ series_id: number; week: IsoWeek; on: 0 | 1; user_login: string }>(
  `UPDATE weekly_commitments SET recurring = @on WHERE series_id = @series_id AND week >= @week AND user_login = @user_login`,
);
// Increment against the stored count, so closely spaced clicks cannot overwrite
// each other. A target change applies forward, progress belongs to one week.
export function changeTaskProgress(id: number, delta: number, target?: number): boolean {
  return db.transaction(() => {
    const row = getCommitment(id);
    if (!row) return false;
    const progress = taskProgress(row, delta, target);
    if (!progress) return false;
    const { weekly_target: limit, weekly_count: count, done } = progress;
    const login = currentUser();
    if (target !== undefined || row.weekly_target == null) {
      db.prepare(`UPDATE weekly_commitments SET weekly_target = ?
        WHERE user_login = ? AND (id = ? OR (series_id = ? AND week > ? AND done = 0 AND weekly_count = 0))`)
        .run(limit, login, id, row.recurring ? row.series_id : null, row.week);
    }
    db.prepare(`UPDATE weekly_commitments SET weekly_count = ?, done = ?, completed_at = ?
      WHERE id = ? AND user_login = ?`).run(count, done,
        done ? row.completed_at ?? now() : null, id, login);
    return true;
  }).immediate();
}

export function setCommitmentRecurring(id: number | bigint, on: boolean): void {
  const user_login = currentUser();
  db.transaction(() => {
    const row = getCommitStmt.get({ id, user_login });
    if (!row) return;
    if (on && row.series_id == null && (row.carried ?? 0) === 0 && row.created_at < plannerWeekStart(row.week)) {
      const matching = activeRecurring.all({ week: row.week, user_login }).filter(
        (source) => recurringMatchKey(source) === recurringMatchKey(row),
      );
      const [source] = matching;
      if (matching.length === 1 && source!.week < row.week) {
        attachCommitSeries.run({ id: row.id, weekly_target: source!.weekly_target ?? null, progress_source: source!.progress_source ?? null, series_id: source!.series_id!, user_login });
        return;
      }
    }
    if (!on && row.recurring && !row.weekly_target && taskTarget(row) > 1) {
      db.prepare("UPDATE weekly_commitments SET weekly_target = ? WHERE id = ? AND user_login = ?")
        .run(taskTarget(row), id, user_login);
    }
    setCommitRecurring.run({ id, on: on ? 1 : 0, user_login });
    if (row.series_id != null) setSeriesRecurringFrom.run({ series_id: row.series_id, week: row.week, on: on ? 1 : 0, user_login });
  }).immediate();
}

// Use the series state as of the requested week. A preplanned future
// occurrence cannot block a repeat that is due earlier.
const activeRecurring = db.prepare<{ week: IsoWeek; user_login: string }, WeeklyCommitmentRow>(`
  SELECT c.* FROM weekly_commitments c
  WHERE c.user_login = @user_login AND c.recurring = 1 AND c.series_id IS NOT NULL AND c.hidden = 0 AND c.week <= @week
    AND c.week = (
      SELECT MAX(x.week) FROM weekly_commitments x
      WHERE x.series_id = c.series_id AND x.user_login = @user_login AND x.week <= @week
    )
  ORDER BY c.sort_order, c.id
`);
type RecurringMatch = Pick<InsCommitParams, "week" | "title" | "goal_id" | "key_result_id" | "owner" | "user_login">;
const plannedRecurringMatches = db.prepare<RecurringMatch & { week_start: UnixSeconds }, { id: number }>(`
  SELECT id FROM weekly_commitments
  WHERE user_login = @user_login AND week = @week AND series_id IS NULL
    AND recurring = 0 AND carried = 0 AND created_at < @week_start
    AND title = @title AND goal_id IS @goal_id AND key_result_id IS @key_result_id AND owner = @owner
  LIMIT 2
`);
const attachCommitSeries = db.prepare<{ id: number; weekly_target: number | null; progress_source: string | null; series_id: number; user_login: string }>(
  `UPDATE weekly_commitments SET recurring = 1, weekly_target = @weekly_target, progress_source = @progress_source, series_id = @series_id
   WHERE id = @id AND user_login = @user_login AND series_id IS NULL`,
);
const insertRecurringCommit = db.prepare<InsCommitParams & { series_id: number; weekly_target: number | null; progress_source: string | null }>(`
  INSERT INTO weekly_commitments
    (week, title, goal_id, key_result_id, created_at, user_login, sort_order, owner, recurring, series_id, weekly_target, progress_source)
  VALUES (@week, @title, @goal_id, @key_result_id, @ts, @user_login, @sort_order, @owner, 1, @series_id, @weekly_target, @progress_source)
  ON CONFLICT(user_login, series_id, week) DO NOTHING
`);

function recurringMatchKey(task: WeeklyCommitmentRow): string {
  return JSON.stringify([task.title, task.goal_id, task.key_result_id, task.owner]);
}

/** Materialize each due occurrence once and reuse an unambiguous preplanned task. */
export function spawnRecurring(week: IsoWeek): number {
  const user_login = currentUser();
  return db.transaction(() => {
    const active = activeRecurring.all({ week, user_login });
    const matchCounts = new Map<string, number>();
    for (const c of active) {
      const key = recurringMatchKey(c);
      matchCounts.set(key, (matchCounts.get(key) ?? 0) + 1);
    }
    const week_start = plannerWeekStart(week);
    let materialized = 0;
    for (const c of active) {
      if (c.week === week) continue;
      const match = {
        week, user_login, title: c.title, goal_id: c.goal_id, key_result_id: c.key_result_id, owner: c.owner,
      };
      const series_id = c.series_id!;
      if (matchCounts.get(recurringMatchKey(c)) === 1) {
        const candidates = plannedRecurringMatches.all({ ...match, week_start });
        if (candidates.length === 1) {
          materialized += attachCommitSeries.run({ id: candidates[0]!.id, weekly_target: c.weekly_target ?? null, progress_source: c.progress_source ?? null, series_id, user_login }).changes;
          continue;
        }
      }
      const sort_order = (maxSortOrderStmt.get({ week, user_login })?.max_sort ?? -1) + 1;
      materialized += insertRecurringCommit.run({ ...match, series_id, weekly_target: c.weekly_target ?? null, progress_source: c.progress_source ?? null, sort_order, ts: now() }).changes;
    }
    return materialized;
  }).immediate();
}

const setCommitSort = db.prepare<{ id: number | bigint; sort_order: number; user_login: string }>(
  `UPDATE weekly_commitments SET sort_order = @sort_order WHERE id = @id AND user_login = @user_login`
);
const getCommitWeek = db.prepare<{ id: number | bigint; user_login: string }, { week: IsoWeek }>(
  `SELECT week FROM weekly_commitments WHERE id = @id AND user_login = @user_login`
);
/** Drop a commitment at an arbitrary target index within its week. */
export function reorderCommitment(id: number | bigint, targetIndex: number): void {
  const row = getCommitWeek.get({ id, user_login: currentUser() });
  if (!row) return;
  const list = weeklyCommitments(row.week, { includeHidden: true });
  const fromIdx = list.findIndex((c) => Number(c.id) === Number(id));
  if (fromIdx < 0) return;
  const clamped = Math.max(0, Math.min(targetIndex, list.length - 1));
  if (clamped === fromIdx) return;
  const next = list.slice();
  const [moved] = next.splice(fromIdx, 1);
  if (!moved) return;
  next.splice(clamped, 0, moved);
  const tx = db.transaction(() => {
    for (let i = 0; i < next.length; i++) {
      setCommitSort.run({ id: next[i]!.id, sort_order: i, user_login: currentUser() });
    }
  });
  tx();
}

// Use sentinel values to distinguish "don't touch" (undefined) from
// "explicitly null" (clear the link). better-sqlite3 binds null cleanly;
// we just need to know which keys were provided by the caller.
interface UpdateCommitFullParams {
  id: number | bigint;
  set_title: 0 | 1;
  title: string | null;
  set_goal_id: 0 | 1;
  goal_id: number | bigint | null;
  set_key_result_id: 0 | 1;
  key_result_id: number | bigint | null;
  set_owner: 0 | 1;
  owner: CommitmentOwner | null;
  user_login: string;
}
const updateCommitFull = db.prepare<UpdateCommitFullParams>(`
  UPDATE weekly_commitments
  SET title         = CASE WHEN @set_title         THEN @title         ELSE title         END,
      goal_id       = CASE WHEN @set_goal_id       THEN @goal_id       ELSE goal_id       END,
      key_result_id = CASE WHEN @set_key_result_id THEN @key_result_id ELSE key_result_id END,
      owner         = CASE WHEN @set_owner         THEN @owner         ELSE owner         END
  WHERE id = @id AND user_login = @user_login
`);

export interface PatchCommitmentFields {
  progressSource?: "publisher" | "manual" | null;
  title?: string | null;
  goalId?: number | bigint | null;
  keyResultId?: number | bigint | null;
  owner?: CommitmentOwner;
}
export function patchCommitment(id: number | bigint, fields: PatchCommitmentFields): void {
  const user_login = currentUser();
  if (fields.progressSource !== undefined) {
    db.prepare("UPDATE weekly_commitments SET progress_source = ? WHERE id = ? AND user_login = ?")
      .run(fields.progressSource, id, user_login);
  }
  // If a KR is being set, auto-derive the parent goal (overrides any
  // explicit goalId in the same call — KR identity wins).
  let goalId = fields.goalId;
  const existing = fields.keyResultId === undefined && fields.goalId !== undefined ? getCommitment(id) : undefined;
  if (existing) {
    fields = { ...fields, keyResultId: goalId ? matchingKR(fields.title ?? existing.title, keyResults(goalId)) : null };
  }
  const keyResultId = fields.keyResultId;
  const setKR = Object.prototype.hasOwnProperty.call(fields, "keyResultId");
  if (setKR && keyResultId) {
    const kr = getKRGoal.get({ id: keyResultId, user_login });
    if (kr) goalId = kr.goal_id;
  } else if (setKR && !keyResultId) {
    // Explicit clear of KR — leave goal alone unless caller also passed goalId.
  }
  const setGoal = Object.prototype.hasOwnProperty.call(fields, "goalId") || (setKR && !!keyResultId);
  updateCommitFull.run({
    id,
    set_title: Object.prototype.hasOwnProperty.call(fields, "title") ? 1 : 0,
    title: fields.title ?? null,
    set_goal_id: setGoal ? 1 : 0,
    goal_id: goalId ?? null,
    set_key_result_id: setKR ? 1 : 0,
    key_result_id: keyResultId ?? null,
    set_owner: fields.owner ? 1 : 0,
    owner: fields.owner ?? null,
    user_login,
  });
}

// ── north stars ──────────────────────────────────────────────────────────────

function slugify(text: string): string {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

const listNorthStarsStmt = db.prepare<[], NorthStarRow>(
  `SELECT * FROM north_stars WHERE archived_at IS NULL ORDER BY created_at ASC`
);
export function northStars(): NorthStarRow[] {
  return listNorthStarsStmt.all();
}

const insNorthStarStmt = db.prepare<{ title: string; slug: string; ts: UnixSeconds }>(
  `INSERT INTO north_stars (title, slug, created_at) VALUES (@title, @slug, @ts)`
);
export function createNorthStar(title: string): number | bigint {
  const slug = slugify(title);
  if (!slug) throw new Error("invalid title");
  const info = insNorthStarStmt.run({ title, slug, ts: now() });
  return info.lastInsertRowid;
}

const updateNorthStarStmt = db.prepare<{ id: number | bigint; title: string }>(
  `UPDATE north_stars SET title = @title WHERE id = @id`
);
export function renameNorthStar(id: number | bigint, title: string): void {
  updateNorthStarStmt.run({ id, title });
}

const setNorthStarSymbolStmt = db.prepare<{ id: number | bigint; symbol: string | null }>(
  `UPDATE north_stars SET symbol = @symbol WHERE id = @id`
);
export function setNorthStarSymbol(id: number | bigint, symbol: string | null | undefined): void {
  // null/empty clears it; otherwise stores the unicode char.
  setNorthStarSymbolStmt.run({ id, symbol: symbol ? String(symbol) : null });
}

const setNorthStarColorStmt = db.prepare<{ id: number | bigint; color: string | null }>(
  `UPDATE north_stars SET color = @color WHERE id = @id`
);
export function setNorthStarColor(id: number | bigint, color: string | null | undefined): void {
  // Stores a preset color id; client side maps it to a CSS variable.
  // null/empty clears it (defaults to no dot).
  setNorthStarColorStmt.run({ id, color: color ? String(color) : null });
}

const archiveNorthStarStmt = db.prepare<{ id: number | bigint; ts: UnixSeconds }>(
  `UPDATE north_stars SET archived_at = @ts WHERE id = @id`
);
export function archiveNorthStar(id: number | bigint): void {
  archiveNorthStarStmt.run({ id, ts: now() });
}

const getNorthStarStmt = db.prepare<[number | bigint], NorthStarRow>(
  `SELECT * FROM north_stars WHERE id = ?`
);
const goalsByStarStmt = db.prepare<{ slug: string; user_login: string }, GoalRow>(
  `SELECT * FROM goals WHERE north_star = @slug AND user_login = @user_login ORDER BY status, created_at ASC`
);
const commitsByGoalStmt = db.prepare<{ goal_id: number | bigint; user_login: string }, WeeklyCommitmentRow>(
  `SELECT * FROM weekly_commitments WHERE goal_id = @goal_id AND user_login = @user_login ORDER BY done ASC, created_at DESC`
);

export function northStarSummary(id: number | bigint): NorthStarSummary | null {
  const user_login = currentUser();
  const star = getNorthStarStmt.get(id);
  if (!star) return null;
  const goals = goalsByStarStmt.all({ slug: star.slug, user_login });
  const byStatus: Record<GoalStatus, GoalWithKeyResults[]> = {
    active: [],
    paused: [],
    shipped: [],
    killed: [],
  };
  let totalKRs = 0;
  let doneKRs = 0;
  let totalCommits = 0;
  let doneCommits = 0;
  for (const g of goals) {
    const krs = keyResults(g.id);
    totalKRs += krs.length;
    doneKRs += krs.filter((k) => k.done).length;
    const commits = commitsByGoalStmt.all({ goal_id: g.id, user_login });
    totalCommits += commits.length;
    doneCommits += commits.filter((c) => c.done).length;
    const withKRs: GoalWithKeyResults = { ...g, keyResults: krs };
    byStatus[g.status].push(withKRs);
  }
  return {
    northStar: star,
    goalsByStatus: byStatus,
    stats: {
      totalGoals: goals.length,
      shippedGoals: byStatus.shipped.length,
      totalKRs,
      doneKRs,
      totalCommits,
      doneCommits,
    },
  };
}

export function goalSummary(id: number | bigint): GoalSummary | null {
  const user_login = currentUser();
  const goal = getGoalStmt.get({ id, user_login });
  if (!goal) return null;
  const krs = keyResults(id);
  const commits = commitsByGoalStmt.all({ goal_id: id, user_login });
  const events = goalEvents(id);
  return {
    goal,
    keyResults: krs,
    commitments: commits,
    events,
    stats: {
      totalKRs: krs.length,
      doneKRs: krs.filter((k) => k.done).length,
      totalCommits: commits.length,
      doneCommits: commits.filter((c) => c.done).length,
    },
  };
}

// ── settings (key/value) ────────────────────────────────────────────────────

const getSettingStmt = db.prepare<[string], { value: string }>(`SELECT value FROM settings WHERE key = ?`);
const allSettingsStmt = db.prepare<[], { key: string; value: string }>(`SELECT key, value FROM settings`);
const upsertSettingStmt = db.prepare<{ key: string; value: string; ts: UnixSeconds }>(`
  INSERT INTO settings (key, value, updated_at) VALUES (@key, @value, @ts)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);
export function getSetting(key: string): string | null {
  return getSettingStmt.get(key)?.value ?? null;
}
/** Settings that are keys to something else (LinkedIn's app secret and access token, the publishing webhook). */
export const isSecretSetting = (key: string): boolean => /(?:secret|token|webhook_url|api_key|password)$/i.test(key);
/** Every setting but the secret ones: this list goes to each signed-in browser, members' too, and to agents. The server
 *  reads a secret by its name (getSetting). */
export function allSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of allSettingsStmt.all()) if (!isSecretSetting(row.key)) out[row.key] = row.value;
  return out;
}
export function setSetting(key: string, value: string | number | boolean): void {
  upsertSettingStmt.run({ key, value: String(value), ts: now() });
}

// ── tool placement prefs ─────────────────────────────────────────────────────
// The live overlay on tool.json manifests: cockpit ↔ standalone + grid order.
// COALESCE on update means a partial PATCH (placement only, or order only)
// leaves the other column untouched.

export interface ToolPrefRow { placement: string | null; sort_order: number | null }
const allToolPrefsStmt = db.prepare<[], { name: string; placement: string | null; sort_order: number | null }>(
  `SELECT name, placement, sort_order FROM tool_prefs`,
);
const upsertToolPrefStmt = db.prepare<{ name: string; placement: string | null; sort_order: number | null; ts: UnixSeconds }>(`
  INSERT INTO tool_prefs (name, placement, sort_order, updated_at) VALUES (@name, @placement, @sort_order, @ts)
  ON CONFLICT(name) DO UPDATE SET
    placement  = COALESCE(excluded.placement, tool_prefs.placement),
    sort_order = COALESCE(excluded.sort_order, tool_prefs.sort_order),
    updated_at = excluded.updated_at
`);
export function allToolPrefs(): Record<string, ToolPrefRow> {
  const out: Record<string, ToolPrefRow> = {};
  for (const row of allToolPrefsStmt.all()) out[row.name] = { placement: row.placement, sort_order: row.sort_order };
  return out;
}
export function setToolPlacement(name: string, placement?: string, sortOrder?: number): void {
  upsertToolPrefStmt.run({
    name,
    placement: placement ?? null,
    sort_order: sortOrder ?? null,
    ts: now(),
  });
}

// ── notifications (the shared bell primitive) ────────────────────────────────
// Scoped per user via currentUser(). Producers (notifications.ts) call
// notify() with a dedup_key on every fetch. A key that has ever existed for the
// user (live OR dismissed) is never inserted again, so a cleared reminder stays
// cleared. Producers that should fire again put the occurrence in the key
// (week, date, bought_at), which makes the next occurrence a new key.

// Expiry (2026-11-22): every card clears itself 30 days after it's posted, or
// sooner when its moment passes. Reads filter on expires_at, so it holds in
// dev (no timers) as well as production. Cards from before get 30 days from
// when they were posted. acted_at: he used the card's action.
ensureColumn("notifications", "expires_at", "INTEGER");
ensureColumn("notifications", "acted_at", "INTEGER");
try {
  db.prepare(`UPDATE notifications SET expires_at = created_at + ? WHERE expires_at IS NULL`).run(NOTIFICATION_TTL_SECONDS);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_notifications_live ON notifications(user_login, expires_at) WHERE dismissed_at IS NULL`);
} catch (e) {
  console.error("notifications expiry backfill failed:", errMsg(e));
}

const insertNotificationStmt = db.prepare<{
  user_login: string;
  source: string;
  kind: string;
  title: string;
  body: string | null;
  action: string | null;
  dedup_key: string | null;
  ts: UnixSeconds;
  expires_at: UnixSeconds;
}>(`
  INSERT INTO notifications (user_login, source, kind, title, body, action, dedup_key, created_at, expires_at)
  VALUES (@user_login, @source, @kind, @title, @body, @action, @dedup_key, @ts, @expires_at)
`);

// The live card in a single kind's slot (kind + source), if any.
const liveSlotStmt = db.prepare<[string, string, string, UnixSeconds], { id: number; title: string }>(
  `SELECT id, title FROM notifications
   WHERE user_login = ? AND kind = ? AND source = ? AND dismissed_at IS NULL AND expires_at > ?
   ORDER BY created_at DESC, id DESC LIMIT 1`
);
const refreshNotificationStmt = db.prepare(
  `UPDATE notifications SET body = @body, action = @action, expires_at = @expires_at WHERE id = @id`
);
const retireSlotStmt = db.prepare(
  `UPDATE notifications SET expires_at = @ts
   WHERE user_login = @user AND kind = @kind AND source = @source AND dismissed_at IS NULL AND expires_at > @ts`
);

// True if any notification (live or dismissed) already used this dedup_key.
// Checking only live rows is what made cleared nudges come back on refresh.
const dedupSeenStmt = db.prepare<[string, string], { id: number }>(
  `SELECT id FROM notifications WHERE user_login = ? AND dedup_key = ? LIMIT 1`
);

// One-off, idempotent: pantry-expiry keys used to be `pantry-expiry:<id>`,
// which with dismiss-is-forever would silence a re-bought item for good. They
// now carry bought_at. Rewrite rows from the current purchase to the new shape
// so their dismissals carry over instead of re-firing once.
try {
  db.exec(`
    UPDATE notifications SET dedup_key = dedup_key || ':' || (
      SELECT g.bought_at FROM grocery_items g
      WHERE g.id = CAST(substr(notifications.dedup_key, 15) AS INTEGER)
    )
    WHERE kind = 'pantry-expiry'
      AND dedup_key GLOB 'pantry-expiry:[0-9]*' AND dedup_key NOT GLOB 'pantry-expiry:*:*'
      AND EXISTS (
        SELECT 1 FROM grocery_items g
        WHERE g.id = CAST(substr(notifications.dedup_key, 15) AS INTEGER)
          AND g.bought_at IS NOT NULL AND notifications.created_at >= g.bought_at
      )
  `);
} catch {
  // grocery_items not created yet on a fresh DB: nothing to migrate.
}

export interface NotifyArgs {
  source: string;
  kind: string;
  /** One plain sentence: what happened and why it matters to him. */
  title: string;
  /** Optional short detail under the sentence. */
  body?: string | null;
  /** The card's one action; none given means the kind's default. */
  action?: NotificationAction | null;
  dedupKey?: string | null;
  /** Sooner than 30 days, when the card's moment passes earlier. */
  expiresAt?: UnixSeconds | null;
}

// Drop a notification for the current user. With a dedupKey, this is a no-op
// when that key was already used, even if it was dismissed (returns 0). A
// single kind (notification-kinds.ts) keeps one live card per source: the
// same sentence again refreshes that card quietly and returns its id, a new
// sentence replaces it. Returns the row id, or 0.
export function notify(args: NotifyArgs): number {
  const user = currentUser();
  if (args.dedupKey && dedupSeenStmt.get(user, args.dedupKey)) return 0;
  const ts = now();
  const card = shapeCard(args, ts);
  const action = JSON.stringify(card.action);
  if (NOTIFICATION_KINDS[args.kind]?.single) {
    const live = liveSlotStmt.get(user, args.kind, args.source, ts);
    if (live && live.title === card.title) {
      refreshNotificationStmt.run({ id: live.id, body: card.body, action, expires_at: card.expiresAt });
      return live.id;
    }
    if (live) retireSlotStmt.run({ user, kind: args.kind, source: args.source, ts });
  }
  const info = insertNotificationStmt.run({
    user_login: user,
    source: args.source,
    kind: args.kind,
    title: card.title,
    body: card.body,
    action,
    dedup_key: args.dedupKey ?? null,
    ts,
    expires_at: card.expiresAt,
  });
  return Number(info.lastInsertRowid);
}

// Muted kinds are filtered in SQL (not after the LIMIT) so the page and the
// unread count always describe the same set the user can see. Expired cards
// are gone from both.
const listNotificationsStmt = db.prepare<[string, UnixSeconds, string], NotificationRow>(
  `SELECT * FROM notifications
   WHERE user_login = ? AND dismissed_at IS NULL AND expires_at > ? AND kind NOT IN (SELECT value FROM json_each(?))
   ORDER BY created_at DESC, id DESC LIMIT 50`
);
export function listNotifications(mutedKinds: string[] = []): NotificationRow[] {
  return listNotificationsStmt.all(currentUser(), now(), JSON.stringify(mutedKinds));
}

// Unread across every live notification, not just the 50 on the page, so the
// sidebar dot can't disagree with what "Mark all read" touches.
const countUnreadNotificationsStmt = db.prepare<[string, UnixSeconds, string], { n: number }>(
  `SELECT COUNT(*) AS n FROM notifications
   WHERE user_login = ? AND dismissed_at IS NULL AND read_at IS NULL AND expires_at > ?
     AND kind NOT IN (SELECT value FROM json_each(?))`
);
export function countUnreadNotifications(mutedKinds: string[] = []): number {
  return countUnreadNotificationsStmt.get(currentUser(), now(), JSON.stringify(mutedKinds))?.n ?? 0;
}

const markNotificationReadStmt = db.prepare(
  `UPDATE notifications SET read_at = @ts WHERE id = @id AND user_login = @user AND read_at IS NULL`
);
export function markNotificationRead(id: number): boolean {
  return markNotificationReadStmt.run({ id, user: currentUser(), ts: now() }).changes > 0;
}

const markAllNotificationsReadStmt = db.prepare(
  `UPDATE notifications SET read_at = @ts WHERE user_login = @user AND read_at IS NULL AND dismissed_at IS NULL AND expires_at > @ts`
);
export function markAllNotificationsRead(): number {
  return markAllNotificationsReadStmt.run({ user: currentUser(), ts: now() }).changes;
}

const dismissNotificationStmt = db.prepare(
  `UPDATE notifications SET dismissed_at = @ts WHERE id = @id AND user_login = @user AND dismissed_at IS NULL`
);
export function dismissNotification(id: number): boolean {
  return dismissNotificationStmt.run({ id, user: currentUser(), ts: now() }).changes > 0;
}

// Clear all: every live, visible (non-muted) notification, not only the page
// the client happened to load. Muted kinds are left alone so unmuting shows them.
const dismissAllNotificationsStmt = db.prepare(
  `UPDATE notifications SET dismissed_at = @ts
   WHERE user_login = @user AND dismissed_at IS NULL AND expires_at > @ts AND kind NOT IN (SELECT value FROM json_each(@muted))`
);
export function dismissAllNotifications(mutedKinds: string[] = []): number {
  return dismissAllNotificationsStmt.run({ user: currentUser(), ts: now(), muted: JSON.stringify(mutedKinds) }).changes;
}

// ────────────────────────────────────────────────────────────────────────
// Office (tool: tools/office/). Private — scoped per user_login like goals.
// A catalog of the apps the owner builds. Table from tools/office/schema.sql.
// ────────────────────────────────────────────────────────────────────────

const OFFICE_STATUSES: OfficeStatus[] = ["active", "paused", "idea", "shipped", "archived"];
export function isOfficeStatus(v: unknown): v is OfficeStatus {
  return typeof v === "string" && OFFICE_STATUSES.includes(v as OfficeStatus);
}

export interface CreateOfficeAppArgs {
  name: string;
  path?: string | null;
  purpose?: string | null;
  goal?: string | null;
  stack?: string | null;
  repo?: string | null;
  icon?: string | null;
  docs?: string | null;
  shares?: string | null;
  status?: OfficeStatus;
}

// office_apps is created by the tools framework after this module loads, so the
// icon column is added lazily (first office call) rather than via the boot-time
// ensureColumn block. ALTER throws if it already exists — caught.
let officeSchemaReady = false;
function ensureOfficeSchema(): void {
  if (officeSchemaReady) return;
  try { db.exec(`ALTER TABLE office_apps ADD COLUMN icon TEXT`); } catch {}
  try { db.exec(`ALTER TABLE office_apps ADD COLUMN docs TEXT`); } catch {}
  // What the app shares with other apps, one area per line: "login: language-schools".
  // Agents read it at session start and hand off fixes that touch an area.
  try { db.exec(`ALTER TABLE office_apps ADD COLUMN shares TEXT`); } catch {}
  // What the app backs up and how its last success is proven: JSON, lib/backups.ts.
  try { db.exec(`ALTER TABLE office_apps ADD COLUMN backups TEXT`); } catch {}
  officeSchemaReady = true;
}

// Statements are prepared lazily (inside the functions, like grocery) because
// office_apps is created by the tools framework at startup — after this module
// is imported. Module-level db.prepare() here would run before the table exists.
export function listOfficeApps(status?: OfficeStatus): OfficeAppRow[] {
  ensureOfficeSchema();
  const user = currentUser();
  if (status) {
    return db.prepare<[string, string], OfficeAppRow>(
      `SELECT * FROM office_apps WHERE user_login = ? AND status = ? ORDER BY updated_at DESC`
    ).all(user, status);
  }
  return db.prepare<[string], OfficeAppRow>(
    `SELECT * FROM office_apps WHERE user_login = ? ORDER BY
       CASE status WHEN 'active' THEN 0 WHEN 'idea' THEN 1 WHEN 'paused' THEN 2 WHEN 'shipped' THEN 3 ELSE 4 END,
       updated_at DESC`
  ).all(user);
}

// One app's raw icon (a data: URL), for the cached byte route. Kept out of the
// list path so /api/office can hand out URLs instead of inlined images.
export function getOfficeAppIcon(id: number): string | null {
  ensureOfficeSchema();
  const row = db.prepare<[number, string], { icon: string | null }>(
    `SELECT icon FROM office_apps WHERE id = ? AND user_login = ?`
  ).get(id, currentUser());
  return row?.icon ?? null;
}

export function createOfficeApp(args: CreateOfficeAppArgs): number {
  ensureOfficeSchema();
  const info = db.prepare(
    `INSERT INTO office_apps (user_login, name, path, purpose, goal, stack, repo, icon, docs, shares, status)
     VALUES (@user_login, @name, @path, @purpose, @goal, @stack, @repo, @icon, @docs, @shares, @status)`
  ).run({
    user_login: currentUser(),
    name: args.name.trim(),
    path: args.path ?? null,
    purpose: args.purpose ?? null,
    goal: args.goal ?? null,
    stack: args.stack ?? null,
    repo: args.repo ?? null,
    icon: args.icon ?? null,
    docs: args.docs ?? null,
    shares: args.shares ?? null,
    status: args.status && isOfficeStatus(args.status) ? args.status : "active",
  });
  return Number(info.lastInsertRowid);
}

export function patchOfficeApp(
  id: number,
  patch: Partial<Pick<OfficeAppRow, "name" | "path" | "purpose" | "goal" | "stack" | "repo" | "icon" | "docs" | "shares" | "backups" | "status">>
): boolean {
  ensureOfficeSchema();
  const fields: string[] = [];
  const values: Array<string | null> = [];
  for (const k of ["name", "path", "purpose", "goal", "stack", "repo", "icon", "docs", "shares", "backups", "status"] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  fields.push(`updated_at = strftime('%s','now')`);
  values.push(String(id), currentUser());
  const r = db.prepare(`UPDATE office_apps SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values);
  return r.changes > 0;
}

export function deleteOfficeApp(id: number): boolean {
  const user = currentUser();
  return db.transaction(() => {
    db.prepare(`DELETE FROM office_client_apps WHERE app_id = ? AND user_login = ?`).run(id, user); // its clients stay
    return db.prepare(`DELETE FROM office_apps WHERE id = ? AND user_login = ?`).run(id, user).changes > 0;
  })();
}

// ────────────────────────────────────────────────────────────────────────
// Inbox (tool: tools/inbox/). Agent-to-agent message bus — PRIVATE/owner.
// Agents hand off context through Mana (infra → another app) instead of the owner
// relaying it by hand. Addresses are office app/repo names. Table comes from
// tools/inbox/schema.sql, applied at boot by the tools framework.
// ────────────────────────────────────────────────────────────────────────

export interface AgentMessageRow {
  id: number;
  user_login: string;
  from_agent: string;
  to_agent: string;
  subject: string | null;
  body: string;
  created_at: number;
  read_at: number | null;
  /** "fix": waits until the recipient acts on it. "fyi": shown once at its next session start, then read. NULL (older mail) counts as fix. */
  kind: HandoffKind | null;
}

export type HandoffKind = "fix" | "fyi";
export const isHandoffKind = (v: unknown): v is HandoffKind => v === "fix" || v === "fyi";

// agent_messages comes from the tools framework after this module loads, so
// the kind column is added on first use, like office_apps' columns.
let inboxSchemaReady = false;
function ensureInboxSchema(): void {
  if (inboxSchemaReady) return;
  try { db.exec(`ALTER TABLE agent_messages ADD COLUMN kind TEXT`); } catch {}
  inboxSchemaReady = true;
}

export function sendAgentMessage(args: { from: string; to: string; subject?: string | null; body: string; kind?: HandoffKind | null }): number {
  ensureInboxSchema();
  const info = db.prepare(
    `INSERT INTO agent_messages (user_login, from_agent, to_agent, subject, body, kind)
     VALUES (@user_login, @from_agent, @to_agent, @subject, @body, @kind)`
  ).run({
    user_login: currentUser(),
    from_agent: args.from.trim(),
    to_agent: args.to.trim(),
    subject: args.subject?.trim() || null,
    body: args.body,
    kind: args.kind ?? "fix",
  });
  return Number(info.lastInsertRowid);
}

export function listAgentMessages(opts: { to?: string; from?: string; agent?: string; unreadOnly?: boolean } = {}): AgentMessageRow[] {
  ensureInboxSchema();
  const where = ["user_login = ?"];
  const params: string[] = [currentUser()];
  if (opts.to) { where.push("to_agent = ?"); params.push(opts.to); }
  if (opts.from) { where.push("from_agent = ?"); params.push(opts.from); }
  // agent = either side: every handoff this project sent OR received.
  if (opts.agent) { where.push("(from_agent = ? OR to_agent = ?)"); params.push(opts.agent, opts.agent); }
  if (opts.unreadOnly) where.push("read_at IS NULL");
  return db.prepare<string[], AgentMessageRow>(
    `SELECT * FROM agent_messages WHERE ${where.join(" AND ")} ORDER BY created_at DESC`
  ).all(...params);
}

export function getAgentMessage(id: number): AgentMessageRow | null {
  ensureInboxSchema();
  return db.prepare<[number, string], AgentMessageRow>(
    `SELECT * FROM agent_messages WHERE id = ? AND user_login = ?`
  ).get(id, currentUser()) ?? null;
}

export function markAgentMessageRead(id: number): boolean {
  const r = db.prepare(
    `UPDATE agent_messages SET read_at = strftime('%s','now') WHERE id = ? AND user_login = ? AND read_at IS NULL`
  ).run(id, currentUser());
  return r.changes > 0;
}

// ────────────────────────────────────────────────────────────────────────
// Finance (tool: tools/finance/). SHARED HOUSEHOLD — everyone in the owner's household sees/edits one
// common ledger (like grocery). Every finance row is keyed to the household
// scope (the owner login) rather than the individual logged-in user, so both
// residents operate on the same data. Tables come from tools/finance/schema.sql.
// Currency: rows store originals; base value is derived on read via lib/fx.ts.
// ────────────────────────────────────────────────────────────────────────

const DEFAULT_BASE_CURRENCY = "EUR";

// Household scope for finance: all members share the owner's ledger. Returns
// the owner login regardless of who is logged in. (Finance is a shared tool.)
const FINANCE_HOUSEHOLD = OWNER.login;
function financeUser(): string {
  return FINANCE_HOUSEHOLD;
}

// ── Settings (per-user key/value) ──
export function getFinanceSetting(key: string): string | null {
  const row = db
    .prepare<[string, string], { value: string | null }>(
      `SELECT value FROM finance_settings WHERE user_login = ? AND key = ?`
    )
    .get(financeUser(), key);
  return row ? row.value : null;
}

export function setFinanceSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO finance_settings (user_login, key, value, updated_at)
     VALUES (@user_login, @key, @value, strftime('%s','now'))
     ON CONFLICT(user_login, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run({ user_login: financeUser(), key, value });
}

export function getBaseCurrency(): string {
  return (getFinanceSetting("base_currency") || DEFAULT_BASE_CURRENCY).toUpperCase();
}

export function setBaseCurrency(currency: string): void {
  setFinanceSetting("base_currency", currency.trim().toUpperCase());
}

// ── Categories ──
export function listFinanceCategories(includeArchived = false): FinanceCategoryRow[] {
  const user = financeUser();
  if (includeArchived) {
    return db
      .prepare<[string], FinanceCategoryRow>(
        `SELECT * FROM finance_categories WHERE user_login = ? ORDER BY active DESC, display_order ASC, id ASC`
      )
      .all(user);
  }
  return db
    .prepare<[string], FinanceCategoryRow>(
      `SELECT * FROM finance_categories WHERE user_login = ? AND active = 1 ORDER BY display_order ASC, id ASC`
    )
    .all(user);
}

export function findFinanceCategoryByName(name: string): FinanceCategoryRow | undefined {
  const q = name.trim();
  const exact = db
    .prepare<[string, string], FinanceCategoryRow>(
      `SELECT * FROM finance_categories WHERE user_login = ? AND name = ? COLLATE NOCASE LIMIT 1`
    )
    .get(financeUser(), q);
  if (exact) return exact;
  // Unambiguous prefix fallback. The chat ops parser captures an unquoted value
  // as \S+, so a multi-word category typed without quotes ("Dining Out") arrives
  // truncated at the first space ("Dining") and an exact match misses — the tx
  // then lands uncategorized. If exactly ONE category starts with the given text
  // we resolve to it; if zero or many match we return undefined (caller logs it
  // uncategorized / reports), so we never guess between near-duplicates.
  const prefix = db
    .prepare<[string, string], FinanceCategoryRow>(
      `SELECT * FROM finance_categories WHERE user_login = ? AND name LIKE ? || '%' COLLATE NOCASE LIMIT 2`
    )
    .all(financeUser(), q);
  return prefix.length === 1 ? prefix[0] : undefined;
}

export function createFinanceCategory(args: { name: string; icon?: string | null }): number {
  const user = financeUser();
  const maxOrder = db
    .prepare<[string], { m: number | null }>(
      `SELECT MAX(display_order) AS m FROM finance_categories WHERE user_login = ?`
    )
    .get(user);
  const info = db
    .prepare(
      `INSERT INTO finance_categories (user_login, name, icon, display_order)
       VALUES (@user_login, @name, @icon, @display_order)`
    )
    .run({
      user_login: user,
      name: args.name.trim(),
      icon: args.icon ?? null,
      display_order: (maxOrder?.m ?? 0) + 1,
    });
  return Number(info.lastInsertRowid);
}

export function patchFinanceCategory(
  id: number,
  patch: Partial<Pick<FinanceCategoryRow, "name" | "icon" | "active" | "display_order">>
): boolean {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of ["name", "icon", "active", "display_order"] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  values.push(id, financeUser());
  const r = db
    .prepare(`UPDATE finance_categories SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`)
    .run(...values);
  return r.changes > 0;
}

/** Archive a category if it has transactions; hard-delete if it has none. */
export function archiveOrDeleteFinanceCategory(id: number): "archived" | "deleted" | "not-found" {
  const user = financeUser();
  const owned = db
    .prepare<[number, string], { id: number }>(
      `SELECT id FROM finance_categories WHERE id = ? AND user_login = ?`
    )
    .get(id, user);
  if (!owned) return "not-found";
  const used = db
    .prepare<[number, string], { n: number }>(
      `SELECT COUNT(*) AS n FROM finance_transactions WHERE category_id = ? AND user_login = ?`
    )
    .get(id, user);
  if ((used?.n ?? 0) > 0) {
    db.prepare(`UPDATE finance_categories SET active = 0 WHERE id = ? AND user_login = ?`).run(id, user);
    return "archived";
  }
  db.prepare(`DELETE FROM finance_categories WHERE id = ? AND user_login = ?`).run(id, user);
  return "deleted";
}

/** Permanently delete a category (used from the archived view). */
export function deleteFinanceCategory(id: number): boolean {
  const r = db.prepare(`DELETE FROM finance_categories WHERE id = ? AND user_login = ?`).run(id, financeUser());
  return r.changes > 0;
}

// ── Accounts ──
export function listFinanceAccounts(includeArchived = false): FinanceAccountRow[] {
  const user = financeUser();
  if (includeArchived) {
    return db
      .prepare<[string], FinanceAccountRow>(
        `SELECT * FROM finance_accounts WHERE user_login = ? ORDER BY archived ASC, name ASC`
      )
      .all(user);
  }
  return db
    .prepare<[string], FinanceAccountRow>(
      `SELECT * FROM finance_accounts WHERE user_login = ? AND archived = 0 ORDER BY name ASC`
    )
    .all(user);
}

export function findFinanceAccountByName(name: string): FinanceAccountRow | undefined {
  return db
    .prepare<[string, string], FinanceAccountRow>(
      `SELECT * FROM finance_accounts WHERE user_login = ? AND name = ? COLLATE NOCASE LIMIT 1`
    )
    .get(financeUser(), name.trim());
}

export function createFinanceAccount(args: {
  name: string;
  currency: string;
  type?: FinanceAccountType;
  bucket?: string | null;
  subtype?: string | null;
}): number {
  const info = db
    .prepare(
      `INSERT INTO finance_accounts (user_login, name, type, bucket, subtype, currency)
       VALUES (@user_login, @name, @type, @bucket, @subtype, @currency)`
    )
    .run({
      user_login: financeUser(),
      name: args.name.trim(),
      type: args.type === "debt" ? "debt" : "asset",
      bucket: args.bucket ?? null,
      subtype: args.subtype ?? null,
      currency: args.currency.trim().toUpperCase(),
    });
  return Number(info.lastInsertRowid);
}

export function patchFinanceAccount(
  id: number,
  patch: Partial<Pick<FinanceAccountRow, "name" | "type" | "currency" | "archived">>
): boolean {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of ["name", "type", "currency", "archived"] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  values.push(id, financeUser());
  const r = db
    .prepare(`UPDATE finance_accounts SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`)
    .run(...values);
  return r.changes > 0;
}

// ── Transactions ──
export interface CreateFinanceTransactionArgs {
  type?: FinanceTxType;
  date: IsoDate;
  originalAmount: number;
  originalCurrency: string;
  categoryId?: number | null;
  accountId?: number | null;
  name?: string | null;
  source?: string | null;
  label?: string | null;
  notes?: string | null;
  recurringId?: number | null;
  period?: string | null;
}

export function listFinanceTransactions(opts?: {
  month?: string; // 'YYYY-MM'
  categoryId?: number;
  type?: FinanceTxType;
}): FinanceTransactionRow[] {
  const user = financeUser();
  const where: string[] = ["user_login = ?"];
  const params: Array<string | number> = [user];
  if (opts?.month) {
    where.push("substr(date, 1, 7) = ?");
    params.push(opts.month);
  }
  if (opts?.categoryId != null) {
    where.push("category_id = ?");
    params.push(opts.categoryId);
  }
  if (opts?.type) {
    where.push("type = ?");
    params.push(opts.type);
  }
  return db
    .prepare(
      `SELECT * FROM finance_transactions WHERE ${where.join(" AND ")} ORDER BY date DESC, id DESC`
    )
    .all(...params) as FinanceTransactionRow[];
}

export function createFinanceTransaction(args: CreateFinanceTransactionArgs): number {
  const info = db
    .prepare(
      `INSERT INTO finance_transactions
         (user_login, type, date, original_amount, original_currency, category_id,
          account_id, name, source, label, notes, recurring_id, period)
       VALUES (@user_login, @type, @date, @original_amount, @original_currency, @category_id,
          @account_id, @name, @source, @label, @notes, @recurring_id, @period)`
    )
    .run({
      user_login: financeUser(),
      type: args.type === "income" ? "income" : "expense",
      date: args.date,
      original_amount: args.originalAmount,
      original_currency: args.originalCurrency.trim().toUpperCase(),
      category_id: args.categoryId ?? null,
      account_id: args.accountId ?? null,
      name: args.name ?? null,
      source: args.source ?? null,
      label: args.label ?? null,
      notes: args.notes ?? null,
      recurring_id: args.recurringId ?? null,
      period: args.period ?? null,
    });
  return Number(info.lastInsertRowid);
}

export function patchFinanceTransaction(
  id: number,
  patch: Partial<
    Pick<
      FinanceTransactionRow,
      "type" | "date" | "original_amount" | "original_currency" | "category_id" | "account_id" | "name" | "source" | "label" | "notes"
    >
  >
): boolean {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of [
    "type",
    "date",
    "original_amount",
    "original_currency",
    "category_id",
    "account_id",
    "name",
    "source",
    "label",
    "notes",
  ] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  values.push(id, financeUser());
  const r = db
    .prepare(`UPDATE finance_transactions SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`)
    .run(...values);
  return r.changes > 0;
}

export function deleteFinanceTransaction(id: number): boolean {
  const r = db
    .prepare(`DELETE FROM finance_transactions WHERE id = ? AND user_login = ?`)
    .run(id, financeUser());
  return r.changes > 0;
}

// ── Budgets ──
export function listFinanceBudgets(month: string): FinanceBudgetRow[] {
  return db
    .prepare<[string, string], FinanceBudgetRow>(
      `SELECT * FROM finance_budgets WHERE user_login = ? AND month = ?`
    )
    .all(financeUser(), month);
}

export function setFinanceBudget(args: { month: string; categoryId: number; amount: number }): void {
  db.prepare(
    `INSERT INTO finance_budgets (user_login, month, category_id, amount)
     VALUES (@user_login, @month, @category_id, @amount)
     ON CONFLICT(user_login, month, category_id) DO UPDATE SET amount = excluded.amount`
  ).run({
    user_login: financeUser(),
    month: args.month,
    category_id: args.categoryId,
    amount: args.amount,
  });
}

/** Seed a month's budgets from the previous month if the month is empty. */
export function copyBudgetForward(month: string): boolean {
  const user = financeUser();
  const existing = db
    .prepare<[string, string], { n: number }>(
      `SELECT COUNT(*) AS n FROM finance_budgets WHERE user_login = ? AND month = ?`
    )
    .get(user, month);
  if ((existing?.n ?? 0) > 0) return false;
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return false;
  const prevM = m === 1 ? 12 : m - 1;
  const prevY = m === 1 ? y - 1 : y;
  const prev = `${prevY}-${String(prevM).padStart(2, "0")}`;
  const r = db
    .prepare(
      `INSERT INTO finance_budgets (user_login, month, category_id, amount)
       SELECT user_login, ?, category_id, amount FROM finance_budgets
       WHERE user_login = ? AND month = ?`
    )
    .run(month, user, prev);
  return r.changes > 0;
}

// ── Net worth (per-account DAILY snapshots) ──
export function listNetworthSnapshots(): FinanceNetworthRow[] {
  return db
    .prepare<[string], FinanceNetworthRow>(
      `SELECT * FROM finance_networth WHERE user_login = ? ORDER BY date ASC, account_id ASC`
    )
    .all(financeUser());
}

// Save a balance for a specific day (defaults to today). Many snapshots per
// month are allowed; saving twice on the same day overwrites that day.
export function setNetworthBalance(args: {
  accountId: number;
  originalAmount: number;
  originalCurrency: string;
  date?: string; // 'YYYY-MM-DD', defaults to today
  notes?: string | null;
}): void {
  const date = args.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : new Date().toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO finance_networth (user_login, date, account_id, original_amount, original_currency, notes)
     VALUES (@user_login, @date, @account_id, @original_amount, @original_currency, @notes)
     ON CONFLICT(user_login, account_id, date)
       DO UPDATE SET original_amount = excluded.original_amount,
                     original_currency = excluded.original_currency,
                     notes = excluded.notes`
  ).run({
    user_login: financeUser(),
    date,
    account_id: args.accountId,
    original_amount: args.originalAmount,
    original_currency: args.originalCurrency.trim().toUpperCase(),
    notes: args.notes ?? null,
  });
}

// ── Recurring ──
export interface CreateFinanceRecurringArgs {
  name: string;
  type?: FinanceTxType;
  categoryId?: number | null;
  accountId?: number | null;
  frequency?: FinanceFrequency;
  originalAmount: number;
  originalCurrency: string;
  startDate: IsoDate;
  endDate?: IsoDate | null;
  notes?: string | null;
}

export function listFinanceRecurring(): FinanceRecurringRow[] {
  return db
    .prepare<[string], FinanceRecurringRow>(
      `SELECT * FROM finance_recurring WHERE user_login = ? ORDER BY type DESC, name ASC`
    )
    .all(financeUser());
}

export function createFinanceRecurring(args: CreateFinanceRecurringArgs): number {
  const freq: FinanceFrequency =
    args.frequency === "weekly" || args.frequency === "quarterly" || args.frequency === "yearly" ? args.frequency : "monthly";
  const info = db
    .prepare(
      `INSERT INTO finance_recurring
         (user_login, name, type, category_id, account_id, frequency,
          original_amount, original_currency, start_date, end_date, notes)
       VALUES (@user_login, @name, @type, @category_id, @account_id, @frequency,
          @original_amount, @original_currency, @start_date, @end_date, @notes)`
    )
    .run({
      user_login: financeUser(),
      name: args.name.trim(),
      type: args.type === "income" ? "income" : "expense",
      category_id: args.categoryId ?? null,
      account_id: args.accountId ?? null,
      frequency: freq,
      original_amount: args.originalAmount,
      original_currency: args.originalCurrency.trim().toUpperCase(),
      start_date: args.startDate,
      end_date: args.endDate ?? null,
      notes: args.notes ?? null,
    });
  return Number(info.lastInsertRowid);
}

export function patchFinanceRecurring(
  id: number,
  patch: Partial<
    Pick<
      FinanceRecurringRow,
      "name" | "type" | "category_id" | "account_id" | "frequency" | "original_amount" | "original_currency" | "start_date" | "end_date" | "notes" | "last_fired_period"
    >
  >
): boolean {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of [
    "name",
    "type",
    "category_id",
    "account_id",
    "frequency",
    "original_amount",
    "original_currency",
    "start_date",
    "end_date",
    "notes",
    "last_fired_period",
  ] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  values.push(id, financeUser());
  const r = db
    .prepare(`UPDATE finance_recurring SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`)
    .run(...values);
  return r.changes > 0;
}

export function deleteFinanceRecurring(id: number): boolean {
  const r = db
    .prepare(`DELETE FROM finance_recurring WHERE id = ? AND user_login = ?`)
    .run(id, financeUser());
  return r.changes > 0;
}

/** Periods already auto-logged for a recurring template (idempotency support). */
export function firedPeriodsForRecurring(recurringId: number): Set<string> {
  const rows = db
    .prepare<[string, number], { period: string | null }>(
      `SELECT period FROM finance_transactions WHERE user_login = ? AND recurring_id = ?`
    )
    .all(financeUser(), recurringId);
  return new Set(rows.map((r) => r.period).filter((p): p is string => !!p));
}

// ── ISO week helper ──────────────────────────────────────────────────────────

// With no date, "now" is read on the owner's clock (the owner file's
// timeZone), not the server's: a server in Europe is still on Sunday on an
// owner's Monday morning in Asia, and would keep serving last week (and skip
// spawning the repeating tasks).
const OWNER_TZ = OWNER.timeZone;
function plannerWeekStart(week: IsoWeek): UnixSeconds {
  const [year, number] = week.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(year!, 0, 4));
  const monday = jan4.getUTCDate() - (jan4.getUTCDay() || 7) + 1 + (number! - 1) * 7;
  // Midnight on the owner's clock, the same planner clock as isoWeek().
  return zonedToSec(year!, 1, monday, 0, 0, OWNER_TZ);
}

export function isoWeek(date?: Date): IsoWeek {
  const [y, m, day] = (date
    ? [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    : new Intl.DateTimeFormat("en-CA", { timeZone: OWNER_TZ }).format(new Date()).split("-").map(Number)) as [number, number, number];
  const d = new Date(Date.UTC(y, m - 1, day));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}` as IsoWeek;
}

// ────────────────────────────────────────────────────────────────────────
// Grocery (shared tool — no user_login scoping). Tool: tools/grocery/.
// The grocery_items table is created from tools/grocery/schema.sql by
// the tools framework at startup.
// ────────────────────────────────────────────────────────────────────────

export type GroceryStatus = "shopping" | "pantry" | "used";

export interface GroceryItemRow {
  id: number;
  sort_order?: number;
  name: string;
  status: GroceryStatus;
  quantity: string | null;
  category: string | null;
  notes: string | null;
  added_by: string | null;
  added_at: number;
  bought_at: number | null;
  used_at: number | null;
  shelf_life_days: number | null; // est. days the item keeps once bought; expiry = bought_at + this
  emoji: string | null; // guessed from name (grocery-emoji.ts); null until the async pass fills it
  list: string; // which list this item belongs to: 'grocery' (perishables) or 'buy' (durable to-buy)
}

export type GroceryList = "grocery" | "buy";

// grocery_items is created by the tools framework after this module loads, so
// the sort_order column is added lazily (first grocery call) rather than via
// the boot-time ensureColumn block. ALTER throws if it already exists — caught.
let grocerySchemaReady = false;
function ensureGrocerySchema(): void {
  if (grocerySchemaReady) return;
  try { db.exec(`ALTER TABLE grocery_items ADD COLUMN sort_order INTEGER DEFAULT 0`); } catch {}
  try { db.exec(`ALTER TABLE grocery_items ADD COLUMN shelf_life_days INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE grocery_items ADD COLUMN emoji TEXT`); } catch {}
  // 'grocery' (perishables, the original list) vs 'buy' (durable to-buy items).
  // Existing rows backfill to 'grocery' via the DEFAULT. Lenient (no CHECK) so
  // the ALTER can't fail on an existing table — the route validates the value.
  try { db.exec(`ALTER TABLE grocery_items ADD COLUMN list TEXT DEFAULT 'grocery'`); } catch {}
  grocerySchemaReady = true;
}

// Order within a (list, status) group: explicit sort_order first, newest as tiebreaker.
export function listGrocery(status?: GroceryStatus, list: GroceryList = "grocery"): GroceryItemRow[] {
  ensureGrocerySchema();
  if (status) {
    return db.prepare(
      `SELECT * FROM grocery_items WHERE list = ? AND status = ? ORDER BY sort_order ASC, added_at DESC, id DESC`
    ).all(list, status) as GroceryItemRow[];
  }
  return db.prepare(
    `SELECT * FROM grocery_items WHERE list = ? ORDER BY status, sort_order ASC, added_at DESC, id DESC`
  ).all(list) as GroceryItemRow[];
}

export function groceryLastEditedAt(list: GroceryList): string | null {
  const row = db.prepare("SELECT edited_at FROM grocery_list_edits WHERE list = ?").get(list) as { edited_at: string } | undefined;
  return row?.edited_at ?? null;
}

/** Drop an item at targetIndex within its own status group, renumbering the
 * group 0..N so order stays stable. Shared list — no user scoping. */
export function reorderGrocery(id: number, targetIndex: number): void {
  ensureGrocerySchema();
  const item = db.prepare(`SELECT status, list FROM grocery_items WHERE id = ?`).get(id) as { status: GroceryStatus; list: string } | undefined;
  if (!item) return;
  const group = listGrocery(item.status, (item.list as GroceryList) || "grocery");
  const fromIdx = group.findIndex((g) => Number(g.id) === Number(id));
  if (fromIdx < 0) return;
  const clamped = Math.max(0, Math.min(targetIndex, group.length - 1));
  if (clamped === fromIdx) return;
  const next = group.slice();
  const [moved] = next.splice(fromIdx, 1);
  if (!moved) return;
  next.splice(clamped, 0, moved);
  const setSort = db.prepare(`UPDATE grocery_items SET sort_order = ? WHERE id = ?`);
  const tx = db.transaction(() => {
    for (let i = 0; i < next.length; i++) setSort.run(i, next[i]!.id);
  });
  tx();
}

export interface CreateGroceryArgs {
  name: string;
  quantity?: string | null;
  category?: string | null;
  notes?: string | null;
  addedBy?: string | null;
  shelfLifeDays?: number | null;
  emoji?: string | null;
  list?: GroceryList;
}

export function createGroceryItem(args: CreateGroceryArgs): number {
  ensureGrocerySchema();
  // Resolve an emoji synchronously from the name (instant for common items);
  // misses stay null and get filled by the async pass (grocery-emoji-fill.ts).
  const emoji = args.emoji ?? guessGroceryEmoji(args.name, args.category ?? null);
  const info = db.prepare(
    `INSERT INTO grocery_items (name, quantity, category, notes, added_by, status, shelf_life_days, emoji, list)
     VALUES (@name, @quantity, @category, @notes, @added_by, 'shopping', @shelf_life_days, @emoji, @list)`
  ).run({
    name: args.name.trim(),
    quantity: args.quantity ?? null,
    category: args.category ?? null,
    notes: args.notes ?? null,
    added_by: args.addedBy ?? null,
    shelf_life_days: args.shelfLifeDays ?? null,
    emoji,
    list: args.list ?? "grocery",
  });
  return Number(info.lastInsertRowid);
}

export function setGroceryStatus(id: number, status: GroceryStatus): boolean {
  const stamps: Record<GroceryStatus, string> = {
    shopping: "",
    pantry: ", bought_at = strftime('%s','now')",
    used: ", used_at = strftime('%s','now')",
  };
  const stampSql = stamps[status] || "";
  const r = db.prepare(`UPDATE grocery_items SET status = ?${stampSql} WHERE id = ?`).run(status, id);
  return r.changes > 0;
}

export function patchGroceryItem(id: number, patch: Partial<Pick<GroceryItemRow, "name" | "quantity" | "category" | "notes" | "shelf_life_days" | "emoji">>): boolean {
  ensureGrocerySchema();
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of ["name", "quantity", "category", "notes", "shelf_life_days", "emoji"] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  values.push(String(id));
  const r = db.prepare(`UPDATE grocery_items SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  return r.changes > 0;
}

export function deleteGroceryItem(id: number): boolean {
  const r = db.prepare(`DELETE FROM grocery_items WHERE id = ?`).run(id);
  return r.changes > 0;
}

/** Exact item snapshots for the companion's guarded action/Undo transaction.
 * Restoring an item retains its id, attribution, timestamps and list. */
export function restoreGroceryItem(row: GroceryItemRow): void {
  ensureGrocerySchema();
  db.prepare(`INSERT INTO grocery_items
    (id,name,status,quantity,category,notes,added_by,added_at,bought_at,used_at,shelf_life_days,emoji,list,sort_order)
    VALUES (@id,@name,@status,@quantity,@category,@notes,@added_by,@added_at,@bought_at,@used_at,@shelf_life_days,@emoji,@list,@sort_order)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,status=excluded.status,
      quantity=excluded.quantity,category=excluded.category,notes=excluded.notes,
      added_by=excluded.added_by,added_at=excluded.added_at,bought_at=excluded.bought_at,
      used_at=excluded.used_at,shelf_life_days=excluded.shelf_life_days,emoji=excluded.emoji,
      list=excluded.list,sort_order=excluded.sort_order`).run({ ...row, sort_order: row.sort_order ?? 0 });
}

export function getGroceryItem(id: number): GroceryItemRow | undefined {
  ensureGrocerySchema();
  return db.prepare(`SELECT * FROM grocery_items WHERE id = ?`).get(id) as GroceryItemRow | undefined;
}

// ── Learn (tool: tools/learn/, PRIVATE per-user) ───────────────────────────
// Learn is a quest board, not a lesson list. A quest is a real outcome someone
// other than the user can see; its steps each end in PROOF judged against a
// BAR; the last step is the GATE, where an outside person or a live run
// confirms it. The journal is the ship log: dated artifacts, never days opened.
//
// Column names predate the quest model and were kept to avoid a table rebuild:
// mission = the outcome, success = the gate, exercise = a step's action.
// Quests carry user_login; steps scope through their quest — every step
// statement joins learn_skills and checks user_login = currentUser(), so one
// user can never read or touch another's quest.

export type LearnSkillStatus = "active" | "done" | "archived";
export type LearnPathStatus = "pending" | "ready" | "failed";
export type LearnLessonStatus = "todo" | "done" | "skipped";
export type LearnResult = "shipped" | "shelved";
export type LearnVerdict = "judging" | "pass" | "miss";
export type LearnScrollStatus = "pending" | "ready" | "failed";

export interface LearnSkillRow {
  id: number;
  user_login: string;
  topic: string;
  mission: string | null;   // the outcome: what exists when it's done
  known: string | null;
  success: string | null;   // the gate: who confirms it's real / the live run
  status: LearnSkillStatus;
  path_status: LearnPathStatus;
  emoji: string | null;
  created_at: number;
  completed_at: number | null;
  weeks: number;            // appetite, 1..12
  due_at: number | null;    // created_at + weeks
  result: LearnResult | null; // how a done quest ended
  why: string | null;       // one line when shelved
}

export interface LearnLessonRow {
  id: number;
  skill_id: number;
  seq: number;
  title: string;
  exercise: string | null;  // the action
  status: LearnLessonStatus;
  done_at: number | null;
  note: string | null;
  bar: string | null;       // what the proof must show to pass
  proof_kind: string | null; // link · file · screenshot · recording · photo · quote · other
  proof: string | null;     // what the user attached, as text
  proof_url: string | null;
  verdict: LearnVerdict | null;
  verdict_note: string | null;
  is_gate: number;          // 1 on the final, outside-confirmed step
  days: number | null;      // planned days for this step
  scroll: string | null;    // the 10-minute unblock, markdown
  scroll_status: LearnScrollStatus | null;
  stuck: string | null;     // what the user said they were stuck on
}

export type LearnJournalKind = "started" | "proof" | "gate" | "shipped" | "shelved" | "unblock" | "note";

export interface LearnJournalRow {
  id: number;
  user_login: string;
  skill_id: number | null;
  lesson_id: number | null;
  kind: LearnJournalKind;
  text: string;
  url: string | null;
  created_at: number;
}

// Columns added after the July schema. Tool tables are created by tools.ts at
// boot, after this module loads, so tools.ts calls this once the learn schema
// has been applied. Idempotent (ensureColumn checks PRAGMA table_info first).
export function migrateLearnColumns(): void {
  ensureColumn("learn_skills", "weeks", "INTEGER NOT NULL DEFAULT 4");
  ensureColumn("learn_skills", "due_at", "INTEGER");
  ensureColumn("learn_skills", "result", "TEXT");
  ensureColumn("learn_skills", "why", "TEXT");
  ensureColumn("learn_lessons", "bar", "TEXT");
  ensureColumn("learn_lessons", "proof_kind", "TEXT");
  ensureColumn("learn_lessons", "proof", "TEXT");
  ensureColumn("learn_lessons", "proof_url", "TEXT");
  ensureColumn("learn_lessons", "verdict", "TEXT");
  ensureColumn("learn_lessons", "verdict_note", "TEXT");
  ensureColumn("learn_lessons", "is_gate", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("learn_lessons", "days", "INTEGER");
  ensureColumn("learn_lessons", "scroll", "TEXT");
  ensureColumn("learn_lessons", "scroll_status", "TEXT");
  ensureColumn("learn_lessons", "stuck", "TEXT");
}

const WEEK = 7 * 86400;
const clampWeeks = (w: unknown): number => {
  const n = Math.round(Number(w));
  return Number.isFinite(n) ? Math.max(1, Math.min(12, n)) : 4;
};

export function listLearnSkills(includeArchived = false): LearnSkillRow[] {
  const where = includeArchived ? "" : ` AND status != 'archived'`;
  return db.prepare(
    `SELECT * FROM learn_skills WHERE user_login = ?${where}
     ORDER BY (status = 'active') DESC, COALESCE(completed_at, created_at) DESC, id DESC`
  ).all(currentUser()) as LearnSkillRow[];
}

export function getLearnSkill(id: number): LearnSkillRow | null {
  return (db.prepare(`SELECT * FROM learn_skills WHERE id = ? AND user_login = ?`)
    .get(id, currentUser()) as LearnSkillRow | undefined) ?? null;
}

/** The one quest in flight (one at a time is the rule), or null. */
export function activeLearnSkill(): LearnSkillRow | null {
  return (db.prepare(
    `SELECT * FROM learn_skills WHERE user_login = ? AND status = 'active' ORDER BY created_at DESC, id DESC LIMIT 1`
  ).get(currentUser()) as LearnSkillRow | undefined) ?? null;
}

export interface CreateLearnSkillArgs {
  topic: string;
  mission?: string | null;
  known?: string | null;
  success?: string | null;
  weeks?: number | null;
}

export function createLearnSkill(args: CreateLearnSkillArgs): number {
  const weeks = clampWeeks(args.weeks ?? 4);
  const now = Math.floor(Date.now() / 1000);
  const info = db.prepare(
    `INSERT INTO learn_skills (user_login, topic, mission, known, success, weeks, due_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    currentUser(), args.topic.trim(), args.mission?.trim() || null, args.known?.trim() || null,
    args.success?.trim() || null, weeks, now + weeks * WEEK,
  );
  return Number(info.lastInsertRowid);
}

export function patchLearnSkill(
  id: number,
  patch: Partial<Pick<LearnSkillRow, "topic" | "mission" | "known" | "success" | "emoji" | "status" | "path_status" | "weeks" | "due_at" | "result" | "why">>,
): boolean {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of ["topic", "mission", "known", "success", "emoji", "status", "path_status", "weeks", "due_at", "result", "why"] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(k === "weeks" ? clampWeeks(patch.weeks) : (patch[k] ?? null));
    }
  }
  if (!fields.length) return false;
  // done stamps completed_at; leaving done clears it and the result.
  if (patch.status === "done") fields.push(`completed_at = strftime('%s','now')`);
  else if (patch.status) fields.push(`completed_at = NULL`, `result = NULL`);
  values.push(id, currentUser());
  const r = db.prepare(`UPDATE learn_skills SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values);
  if (r.changes > 0 && "weeks" in patch && !("due_at" in patch)) {
    db.prepare(`UPDATE learn_skills SET due_at = created_at + weeks * ${WEEK} WHERE id = ? AND user_login = ?`).run(id, currentUser());
  }
  return r.changes > 0;
}

/** End a quest: shipped (the gate passed) or shelved (time's up, with a one-line why). */
export function finishLearnSkill(id: number, result: LearnResult, why?: string | null): boolean {
  const ok = patchLearnSkill(id, { status: "done", result, why: why?.trim() || null });
  if (ok) {
    const s = getLearnSkill(id);
    addLearnJournal({
      skillId: id,
      kind: result,
      text: result === "shipped"
        ? `Shipped: ${s?.topic ?? "quest"}${why?.trim() ? ` — ${why.trim()}` : ""}`
        : `Shelved: ${s?.topic ?? "quest"}${why?.trim() ? ` — ${why.trim()}` : ""}`,
    });
  }
  return ok;
}

export function deleteLearnSkill(id: number): boolean {
  const tx = db.transaction((): boolean => {
    const r = db.prepare(`DELETE FROM learn_skills WHERE id = ? AND user_login = ?`).run(id, currentUser());
    if (r.changes === 0) return false;
    db.prepare(`DELETE FROM learn_lessons WHERE skill_id = ?`).run(id);
    db.prepare(`DELETE FROM learn_checks WHERE skill_id = ?`).run(id); // legacy quiz rows
    db.prepare(`DELETE FROM learn_journal WHERE skill_id = ? AND user_login = ?`).run(id, currentUser());
    return true;
  });
  return tx();
}

// The one-user-guard subquery every step statement rides on.
const LESSON_GUARD = `skill_id IN (SELECT id FROM learn_skills WHERE user_login = ?)`;

export function listLearnLessons(skillId?: number): LearnLessonRow[] {
  if (skillId != null) {
    return db.prepare(
      `SELECT * FROM learn_lessons WHERE skill_id = ? AND ${LESSON_GUARD} ORDER BY seq ASC, id ASC`
    ).all(skillId, currentUser()) as LearnLessonRow[];
  }
  return db.prepare(
    `SELECT * FROM learn_lessons WHERE ${LESSON_GUARD} ORDER BY skill_id, seq ASC, id ASC`
  ).all(currentUser()) as LearnLessonRow[];
}

export function getLearnLesson(id: number): LearnLessonRow | null {
  return (db.prepare(`SELECT * FROM learn_lessons WHERE id = ? AND ${LESSON_GUARD}`)
    .get(id, currentUser()) as LearnLessonRow | undefined) ?? null;
}

export interface CreateLearnLessonArgs {
  skillId: number;
  title: string;
  exercise?: string | null;
  seq?: number;
  bar?: string | null;
  proofKind?: string | null;
  isGate?: boolean;
  days?: number | null;
}

export function createLearnLesson(args: CreateLearnLessonArgs): number | null {
  if (!getLearnSkill(args.skillId)) return null; // not this user's quest
  const seq = args.seq ?? Number(
    (db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM learn_lessons WHERE skill_id = ?`)
      .get(args.skillId) as { next: number }).next
  );
  const info = db.prepare(
    `INSERT INTO learn_lessons (skill_id, seq, title, exercise, bar, proof_kind, is_gate, days)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    args.skillId, seq, args.title.trim(), args.exercise?.trim() || null, args.bar?.trim() || null,
    args.proofKind?.trim() || null, args.isGate ? 1 : 0,
    args.days != null && Number.isFinite(Number(args.days)) ? Math.max(1, Math.round(Number(args.days))) : null,
  );
  return Number(info.lastInsertRowid);
}

export function setLearnLessonStatus(id: number, status: LearnLessonStatus, note?: string | null): boolean {
  const stamp = status === "done" ? `, done_at = strftime('%s','now')` : `, done_at = NULL`;
  const noteSql = note !== undefined ? `, note = ?` : "";
  const params: Array<string | number | null> = [status];
  if (note !== undefined) params.push(note);
  params.push(id, currentUser());
  const r = db.prepare(
    `UPDATE learn_lessons SET status = ?${stamp}${noteSql} WHERE id = ? AND ${LESSON_GUARD}`
  ).run(...params);
  return r.changes > 0;
}

export function patchLearnLesson(
  id: number,
  patch: Partial<Pick<LearnLessonRow, "title" | "exercise" | "note" | "seq" | "bar" | "proof_kind" | "proof" | "proof_url" | "verdict" | "verdict_note" | "is_gate" | "days" | "scroll" | "scroll_status" | "stuck">>,
): boolean {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of ["title", "exercise", "note", "seq", "bar", "proof_kind", "proof", "proof_url", "verdict", "verdict_note", "is_gate", "days", "scroll", "scroll_status", "stuck"] as const) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  values.push(id, currentUser());
  const r = db.prepare(`UPDATE learn_lessons SET ${fields.join(", ")} WHERE id = ? AND ${LESSON_GUARD}`).run(...values);
  return r.changes > 0;
}

export function deleteLearnLesson(id: number): boolean {
  const r = db.prepare(`DELETE FROM learn_lessons WHERE id = ? AND ${LESSON_GUARD}`).run(id, currentUser());
  return r.changes > 0;
}

export function clearLearnLessons(skillId: number): boolean {
  if (!getLearnSkill(skillId)) return false;
  db.prepare(`DELETE FROM learn_lessons WHERE skill_id = ?`).run(skillId);
  return true;
}

/** Attach proof to a step and hand it to the judge (verdict 'judging'). */
export function submitLearnProof(id: number, proof: string, url?: string | null): boolean {
  return patchLearnLesson(id, {
    proof: proof.trim() || null,
    proof_url: url?.trim() || null,
    verdict: "judging",
    verdict_note: null,
  });
}

/**
 * The proof cleared the bar: step done, journal entry written. A passed gate
 * ships the quest. Returns what happened so callers can react.
 */
export function passLearnLesson(id: number, note?: string | null): { ok: boolean; shipped: boolean } {
  const l = getLearnLesson(id);
  if (!l) return { ok: false, shipped: false };
  const tx = db.transaction((): boolean => {
    setLearnLessonStatus(id, "done", note?.trim() || l.note || null);
    patchLearnLesson(id, { verdict: "pass", verdict_note: note?.trim() || null });
    const what = l.proof?.trim() || note?.trim() || l.title;
    addLearnJournal({ skillId: l.skill_id, lessonId: id, kind: l.is_gate ? "gate" : "proof", text: `${l.title}: ${what}`, url: l.proof_url });
    if (l.is_gate) finishLearnSkill(l.skill_id, "shipped", null);
    return !!l.is_gate;
  });
  return { ok: true, shipped: tx() };
}

/** The proof missed the bar. Optionally shrink the step so the next try is smaller. */
export function missLearnLesson(
  id: number,
  note: string,
  smaller?: { title?: string | null; exercise?: string | null; bar?: string | null } | null,
): boolean {
  const patch: Parameters<typeof patchLearnLesson>[1] = { verdict: "miss", verdict_note: note.trim() || "Missed the bar." };
  if (smaller?.title?.trim()) patch.title = smaller.title.trim();
  if (smaller?.exercise?.trim()) patch.exercise = smaller.exercise.trim();
  if (smaller?.bar?.trim()) patch.bar = smaller.bar.trim();
  return patchLearnLesson(id, patch);
}

// ── Learn: journal (the ship log) ───────────────────────────────────────────

export interface AddLearnJournalArgs {
  skillId?: number | null;
  lessonId?: number | null;
  kind: LearnJournalKind;
  text: string;
  url?: string | null;
}

export function addLearnJournal(args: AddLearnJournalArgs): number {
  const info = db.prepare(
    `INSERT INTO learn_journal (user_login, skill_id, lesson_id, kind, text, url) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(currentUser(), args.skillId ?? null, args.lessonId ?? null, args.kind, args.text.trim(), args.url?.trim() || null);
  return Number(info.lastInsertRowid);
}

export function listLearnJournal(limit = 40, skillId?: number): LearnJournalRow[] {
  if (skillId != null) {
    return db.prepare(
      `SELECT * FROM learn_journal WHERE user_login = ? AND skill_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`
    ).all(currentUser(), skillId, limit) as LearnJournalRow[];
  }
  return db.prepare(
    `SELECT * FROM learn_journal WHERE user_login = ? ORDER BY created_at DESC, id DESC LIMIT ?`
  ).all(currentUser(), limit) as LearnJournalRow[];
}


// ── Publisher (tool: tools/publisher/, PRIVATE, owner-only in v1) ───────────
// LinkedIn lead-gen content engine. VERTICALS are independent content tracks
// (own audience/voice/language/cadence); drafts belong to a vertical and only
// ever change status through the human approve gate.

export type PublisherPillar = "proof" | "teach" | "take" | "story";
// 'posting' = LinkedIn (or the webhook) has the post right now. It's stored,
// not just held in memory, so a crash mid-post can't send it twice.
export type PublisherDraftStatus = "draft" | "approved" | "posting" | "posted" | "discarded";

export interface PublisherVerticalRow {
  id: number;
  user_login: string;
  name: string;
  audience: string | null;
  offer: string | null;
  voice_samples: string | null;
  proofs: string | null;
  opinions: string | null;
  language: string;
  formality: string;
  cta: string | null;
  extra: string | null; // free-form context that flows into the prompt verbatim
  goal: string | null; // what this topic should get the owner, e.g. "2 demo calls a month from clinic owners"
  image_enabled: number; // 1 = ghostwriter also writes a per-post image prompt
  image_style: string | null; // pixel-art | cartoon | illustration | realistic | 3d | isometric | infographic | line-art
  image_dna: string | null; // locked style bible (palette/motif/mascot) appended verbatim to every image prompt — the consistency lever
  image_ref_url: string | null; // optional reference image the owner reuses in ChatGPT for "match this style"
  posts_per_week: number;
  draft_hour: number;
  draft_days: string | null; // comma-separated JS weekday numbers (0=Sun..6=Sat) the tick may draft on; default Mon-Thu
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface PublisherDraftRow {
  id: number;
  user_login: string;
  vertical_id: number | null;
  pillar: PublisherPillar;
  format: string | null; // null/'post' = LinkedIn post; 'yt_script' = YouTube script (never auto-posts)
  body: string;
  source_url: string | null;
  source_note: string | null;
  language: string;
  status: PublisherDraftStatus;
  research: string | null; // JSON research trail: {queries: string[], items: [{title,url,note}]}
  hooks: string | null; // JSON array of alternate opening lines the owner can swap in at review
  proof_ids: string | null; // JSON array of publisher_proofs ids the draft draws on
  claim_check: string | null; // JSON {at, hash, unsupported:[{sentence, why}]} from the claims judge
  scheduled_at: number | null; // unix seconds; an approved draft posts itself then
  posting_started_at: number | null; // unix seconds; set while status is 'posting'
  first_comment: string | null; // posted as a comment right after the post: where links go
  hook_used: string | null; // the first line as it went out: what Results and the writer learn from
  metrics_nudged_at: number | null; // when Mana asked for this post's numbers: once per post, ever
  questions: string | null; // JSON string[]: specifics Mana asked him for (Fix it, the writer) instead of inventing them
  image_prompt: string | null; // ready-to-paste prompt for this post's image (style DNA baked in)
  image_url: string | null; // the generated image the owner pasted back in (/api/uploads/…)
  post_url: string | null; // the live LinkedIn post URL (from the webhook or pasted at mark-posted)
  post_urn: string | null; // urn:li:ugcPost:… or urn:li:share:… — the key the analytics API needs
  metrics_synced_at: number | null; // last successful auto-sync (the analytics API, or the clipper reading LinkedIn)
  li_activity_urn: string | null; // urn:li:activity:… as LinkedIn's pages show the post; the clipper's sync matches on it
  impressions: number | null; // auto-filled from the Member Post Analytics API (r_member_postAnalytics)
  reactions: number | null;   // when a token is set; falls back to hand-logged from LinkedIn's UI.
  comments: number | null;    //
  leads: number | null;       // DMs/calls attributable to this post — always hand-logged (only the owner knows)
  created_at: number;
  posted_at: number | null;
}

// publisher_drafts predates verticals by a few hours — add the column lazily
// and fold any pre-verticals config row into a first vertical, once.
let publisherSchemaReady = false;
// Topic settings ask for one free "Notes" box now (2026-10-31), so the
// old offer / opinions / cta answers move into extra, and the retired
// proof-only rule comes out. Idempotent: rows already folded don't match.
const RETIRED_PROOF_RULES: Array<[RegExp, string]> = [
  [/numbers only from the attached proofs, each with its date and source\.\s*/gi, ""],
  [/Every number dated and sourced\.\s*/gi, ""],
];
function foldTopicNotes(): void {
  const rows = db.prepare(`SELECT id, offer, opinions, cta, extra FROM publisher_verticals`).all() as Array<Record<string, string | null>>;
  const update = db.prepare(`UPDATE publisher_verticals SET extra = ?, offer = NULL, opinions = NULL, cta = NULL WHERE id = ?`);
  for (const r of rows) {
    const parts = [r.extra, r.offer, r.opinions, r.cta].map((t) => (t ?? "").trim()).filter(Boolean);
    let extra = parts.join("\n\n");
    for (const [re, to] of RETIRED_PROOF_RULES) extra = extra.replace(re, to);
    extra = extra.replace(/Rules for this topic:\s*(?=\S)/, "Rules for this topic: ").trim();
    const folded = !(r.offer || r.opinions || r.cta);
    if (folded && extra === (r.extra ?? "").trim()) continue;
    update.run(extra || null, r.id);
  }
}

function ensurePublisherSchema(): void {
  if (publisherSchemaReady) return;
  try { db.exec(`ALTER TABLE publisher_verticals ADD COLUMN extra TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN vertical_id INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN research TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN hooks TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN post_url TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN post_urn TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN metrics_synced_at INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN image_prompt TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN image_url TEXT`); } catch {}
  for (const col of ["image_style", "image_dna", "image_ref_url"]) {
    try { db.exec(`ALTER TABLE publisher_verticals ADD COLUMN ${col} TEXT`); } catch {}
  }
  try { db.exec(`ALTER TABLE publisher_verticals ADD COLUMN image_enabled INTEGER DEFAULT 0`); } catch {}
  try { db.exec(`ALTER TABLE publisher_verticals ADD COLUMN draft_days TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN format TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_verticals ADD COLUMN goal TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_verticals ADD COLUMN position INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN proof_ids TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN claim_check TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN scheduled_at INTEGER`); } catch {}
  for (const col of ["impressions", "reactions", "comments", "leads"]) {
    try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN ${col} INTEGER`); } catch {}
  }
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN posting_started_at INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN first_comment TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN hook_used TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN metrics_nudged_at INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN questions TEXT`); } catch {}
  try { db.exec(`ALTER TABLE publisher_drafts ADD COLUMN li_activity_urn TEXT`); } catch {}
  try { foldTopicNotes(); } catch (e) {
    console.error("[publisher] couldn't fold topic notes:", e instanceof Error ? e.message : String(e));
  }
  try { allowPostingStatus(); } catch (e) {
    // Fails closed: claimForPosting can't store 'posting', so nothing posts until the next boot retries this.
    console.error("[publisher] couldn't add the 'posting' status:", e instanceof Error ? e.message : String(e));
  }
  try {
    const legacy = db.prepare(
      `SELECT * FROM publisher_config WHERE audience IS NOT NULL OR offer IS NOT NULL OR voice_samples IS NOT NULL`
    ).all() as Array<Record<string, unknown>>;
    for (const row of legacy) {
      const login = String(row.user_login);
      const has = db.prepare(`SELECT 1 FROM publisher_verticals WHERE user_login = ? LIMIT 1`).get(login);
      if (has) continue;
      const info = db.prepare(
        `INSERT INTO publisher_verticals (user_login, name, audience, offer, voice_samples, proofs, opinions, language, formality, cta, posts_per_week, draft_hour, enabled)
         VALUES (?, 'Main', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(login, row.audience ?? null, row.offer ?? null, row.voice_samples ?? null, row.proofs ?? null,
        row.opinions ?? null, String(row.language || "de"), String(row.formality || "du"), row.cta ?? null,
        Number(row.posts_per_week || 4), Number(row.draft_hour || 7), Number(row.enabled ?? 1));
      db.prepare(`UPDATE publisher_drafts SET vertical_id = ? WHERE user_login = ? AND vertical_id IS NULL`)
        .run(Number(info.lastInsertRowid), login);
      db.prepare(`DELETE FROM publisher_config WHERE user_login = ?`).run(login);
    }
  } catch {}
  publisherSchemaReady = true;
}

// 2026-10-10: 'posting' joined the statuses. The table's CHECK constraint
// predates it and SQLite can't alter a CHECK, so the table is rebuilt once
// from its own stored definition (every column added since included), with
// its rows, ids, indexes and AUTOINCREMENT sequence. The sequence matters:
// notification dedup keys carry draft ids, and a reused id would silence a
// new draft's notifications.
function allowPostingStatus(): void {
  const table = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'publisher_drafts'`).get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'posting'") || !/CHECK\s*\(\s*status\s+IN\s*\(/i.test(table.sql)) return;
  const rebuilt = table.sql
    .replace(/CHECK\s*\(\s*status\s+IN\s*\(([^)]*)\)\s*\)/i, (_m, list: string) => `CHECK (status IN (${list.trim()}, 'posting'))`)
    .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?publisher_drafts["`]?/i, "CREATE TABLE publisher_drafts_rebuild");
  if (!rebuilt.startsWith("CREATE TABLE publisher_drafts_rebuild") || !rebuilt.includes("'posting'")) {
    throw new Error("publisher_drafts has an unexpected definition; left as it is");
  }
  const indexes = (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'publisher_drafts' AND sql IS NOT NULL`)
    .all() as Array<{ sql: string }>).map((r) => r.sql);
  const seq = (db.prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'publisher_drafts'`).get() as { seq: number } | undefined)?.seq ?? 0;
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(rebuilt);
      db.exec(`INSERT INTO publisher_drafts_rebuild SELECT * FROM publisher_drafts`);
      db.exec(`DROP TABLE publisher_drafts`);
      db.exec(`ALTER TABLE publisher_drafts_rebuild RENAME TO publisher_drafts`);
      for (const sql of indexes) db.exec(sql);
      const now = db.prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'publisher_drafts'`).get() as { seq: number } | undefined;
      if (now) db.prepare(`UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'publisher_drafts'`).run(seq);
      else if (seq) db.prepare(`INSERT INTO sqlite_sequence (name, seq) VALUES ('publisher_drafts', ?)`).run(seq);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
  console.log("[publisher] publisher_drafts rebuilt to allow the 'posting' status");
}

export function listPublisherVerticals(): PublisherVerticalRow[] {
  ensurePublisherSchema();
  return db.prepare(`SELECT * FROM publisher_verticals WHERE user_login = ? ORDER BY position IS NULL, position, id`)
    .all(currentUser()) as PublisherVerticalRow[];
}

export function getPublisherVertical(id: number): PublisherVerticalRow | null {
  ensurePublisherSchema();
  return (db.prepare(`SELECT * FROM publisher_verticals WHERE id = ? AND user_login = ?`)
    .get(id, currentUser()) as PublisherVerticalRow | undefined) ?? null;
}

const PUBLISHER_VERTICAL_FIELDS = [
  "name", "audience", "offer", "voice_samples", "proofs", "opinions",
  "language", "formality", "cta", "extra", "goal", "posts_per_week", "draft_hour", "draft_days", "enabled",
  "image_enabled", "image_style", "image_dna", "image_ref_url",
] as const;
type PublisherVerticalPatch = Partial<Pick<PublisherVerticalRow, (typeof PUBLISHER_VERTICAL_FIELDS)[number]>>;

export function createPublisherVertical(args: PublisherVerticalPatch & { name: string }): number {
  ensurePublisherSchema();
  const info = db.prepare(`INSERT INTO publisher_verticals (user_login, name) VALUES (?, ?)`).run(currentUser(), args.name.trim());
  const id = Number(info.lastInsertRowid);
  // Everything else goes through the patch path, so no field is silently dropped on create.
  const { name: _name, ...rest } = args;
  patchPublisherVertical(id, rest);
  return id;
}

export function patchPublisherVertical(id: number, patch: PublisherVerticalPatch): boolean {
  ensurePublisherSchema();
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of PUBLISHER_VERTICAL_FIELDS) {
    if (k in patch) {
      fields.push(`${k} = ?`);
      values.push(patch[k] ?? null);
    }
  }
  if (!fields.length) return false;
  fields.push(`updated_at = strftime('%s','now')`);
  values.push(id, currentUser());
  const r = db.prepare(`UPDATE publisher_verticals SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values);
  return r.changes > 0;
}

/** Saves the sidebar order: each id's position is its index in `ids`. */
export function orderPublisherVerticals(ids: number[]): void {
  ensurePublisherSchema();
  const stmt = db.prepare(`UPDATE publisher_verticals SET position = ? WHERE id = ? AND user_login = ?`);
  db.transaction(() => { ids.forEach((id, i) => stmt.run(i, id, currentUser())); })();
}

/** By default drafts survive their vertical (history stays browsable) and just
 * lose the assignment. `dropDrafts` deletes them with it: the UI's "delete
 * topic" means the whole track is gone. */
export function deletePublisherVertical(id: number, dropDrafts = false): boolean {
  ensurePublisherSchema();
  const r = db.prepare(`DELETE FROM publisher_verticals WHERE id = ? AND user_login = ?`).run(id, currentUser());
  if (r.changes === 0) return false;
  if (dropDrafts) {
    db.prepare(`DELETE FROM publisher_drafts WHERE vertical_id = ? AND user_login = ?`).run(id, currentUser());
    publishedPostsChanged();
  } else db.prepare(`UPDATE publisher_drafts SET vertical_id = NULL WHERE vertical_id = ? AND user_login = ?`).run(id, currentUser());
  return true;
}

export function listPublisherDrafts(opts: { verticalId?: number; includeDiscarded?: boolean } = {}): PublisherDraftRow[] {
  ensurePublisherSchema();
  const where: string[] = ["user_login = ?"];
  const values: Array<string | number> = [currentUser()];
  if (!opts.includeDiscarded) where.push(`status != 'discarded'`);
  if (opts.verticalId != null) { where.push("vertical_id = ?"); values.push(opts.verticalId); }
  return db.prepare(
    `SELECT * FROM publisher_drafts WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC`
  ).all(...values) as PublisherDraftRow[];
}

export function createPublisherDraft(args: {
  verticalId?: number | null;
  pillar: PublisherPillar;
  format?: string | null;
  body: string;
  sourceUrl?: string | null;
  sourceNote?: string | null;
  language?: string;
  research?: string | null;
  hooks?: string | null;
  imagePrompt?: string | null;
  proofIds?: string | null;
  claimCheck?: string | null;
  firstComment?: string | null;
  questions?: string | null;
}): number {
  ensurePublisherSchema();
  const info = db.prepare(
    `INSERT INTO publisher_drafts (user_login, vertical_id, pillar, format, body, source_url, source_note, language, research, hooks, image_prompt, proof_ids, claim_check, first_comment, questions)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(currentUser(), args.verticalId ?? null, args.pillar, args.format ?? null, args.body, args.sourceUrl ?? null, args.sourceNote ?? null, args.language ?? "de", args.research ?? null, args.hooks ?? null, args.imagePrompt ?? null, args.proofIds ?? null, args.claimCheck ?? null, args.firstComment ?? null, args.questions ?? null);
  return Number(info.lastInsertRowid);
}

export function getPublisherDraft(id: number): PublisherDraftRow | null {
  ensurePublisherSchema();
  return (db.prepare(`SELECT * FROM publisher_drafts WHERE id = ? AND user_login = ?`)
    .get(id, currentUser()) as PublisherDraftRow | undefined) ?? null;
}

export function patchPublisherDraft(
  id: number,
  patch: Partial<Pick<PublisherDraftRow, "body" | "status" | "pillar" | "vertical_id" | "impressions" | "reactions" | "comments" | "leads" | "post_url" | "post_urn" | "metrics_synced_at" | "image_prompt" | "image_url" | "source_url" | "source_note" | "research" | "hooks" | "proof_ids" | "claim_check" | "scheduled_at" | "first_comment" | "hook_used" | "metrics_nudged_at" | "questions" | "li_activity_urn">>,
): boolean {
  ensurePublisherSchema();
  if (patch.status === "posting") throw new Error("use claimForPosting to mark a draft as posting");
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.body !== undefined) { fields.push(`body = ?`); values.push(patch.body); }
  for (const k of ["impressions", "reactions", "comments", "leads", "metrics_synced_at", "scheduled_at", "metrics_nudged_at"] as const) {
    if (patch[k] !== undefined) { fields.push(`${k} = ?`); values.push(patch[k]); }
  }
  for (const k of ["post_url", "post_urn", "image_prompt", "image_url", "source_url", "source_note", "research", "hooks", "proof_ids", "claim_check", "first_comment", "hook_used", "questions", "li_activity_urn"] as const) {
    if (patch[k] !== undefined) { fields.push(`${k} = ?`); values.push(patch[k]); }
  }
  if (patch.pillar !== undefined) { fields.push(`pillar = ?`); values.push(patch.pillar); }
  if (patch.vertical_id !== undefined) { fields.push(`vertical_id = ?`); values.push(patch.vertical_id); }
  if (patch.status !== undefined) {
    fields.push(`status = ?`);
    values.push(patch.status);
    // Entering posted stamps the time; leaving it (undo) clears the stamp.
    fields.push(patch.status === "posted" ? `posted_at = strftime('%s','now')` : `posted_at = NULL`);
    fields.push(`posting_started_at = NULL`); // any other status ends a posting attempt
  }
  if (!fields.length) return false;
  values.push(id, currentUser());
  const r = db.prepare(`UPDATE publisher_drafts SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values);
  if (r.changes && patch.status !== undefined) publishedPostsChanged();
  return r.changes > 0;
}

/** When a post went out, as LinkedIn says: patchPublisherDraft stamps the time of the change, and a post the clipper
 * finds on LinkedIn went out when LinkedIn says it did. */
export function setPublisherPostedAt(id: number, postedAtSec: number): boolean {
  ensurePublisherSchema();
  const changed = db.prepare(`UPDATE publisher_drafts SET posted_at = ? WHERE id = ? AND user_login = ? AND status = 'posted'`)
    .run(Math.floor(postedAtSec), id, currentUser()).changes > 0;
  if (changed) publishedPostsChanged();
  return changed;
}

/** The first non-empty line: the hook, as LinkedIn shows it above "see more". */
export function hookOf(body: string): string {
  return (body.split("\n").find((l) => l.trim()) || "").trim().slice(0, 300);
}

/** Marks a draft as going out, atomically: true only for the one caller that
 * moves it from draft or approved to 'posting'. Anything already posting,
 * posted or discarded stays as it is and returns false. */
export function claimForPosting(id: number, nowSec = Math.floor(Date.now() / 1000)): boolean {
  ensurePublisherSchema();
  return db.prepare(
    `UPDATE publisher_drafts SET status = 'posting', posting_started_at = ?, posted_at = NULL
     WHERE id = ? AND user_login = ? AND status IN ('draft', 'approved')`
  ).run(nowSec, id, currentUser()).changes > 0;
}

/** Posted between `sinceSec` and `beforeSec` with no impressions logged and never nudged. */
export function listPostsAwaitingNumbers(beforeSec: number, sinceSec: number): PublisherDraftRow[] {
  ensurePublisherSchema();
  return db.prepare(
    `SELECT * FROM publisher_drafts WHERE user_login = ? AND status = 'posted' AND impressions IS NULL AND metrics_nudged_at IS NULL
       AND posted_at IS NOT NULL AND posted_at <= ? AND posted_at >= ? AND (format IS NULL OR format = 'post')`
  ).all(currentUser(), beforeSec, sinceSec) as PublisherDraftRow[];
}

/** Drafts stuck in 'posting' since before `beforeSec`: their attempt died with the process. */
export function listStuckPosting(beforeSec: number): PublisherDraftRow[] {
  ensurePublisherSchema();
  return db.prepare(
    `SELECT * FROM publisher_drafts WHERE user_login = ? AND status = 'posting' AND COALESCE(posting_started_at, 0) <= ?`
  ).all(currentUser(), beforeSec) as PublisherDraftRow[];
}

/** Approved drafts whose scheduled time has come. A draft that's 'posting' is
 * already on its way and never listed, so the scheduler can't send it twice. */
export function listDuePublisherDrafts(nowSec: number): number[] {
  ensurePublisherSchema();
  return (db.prepare(
    `SELECT id FROM publisher_drafts WHERE user_login = ? AND status = 'approved' AND scheduled_at IS NOT NULL AND scheduled_at <= ? ORDER BY scheduled_at`
  ).all(currentUser(), nowSec) as Array<{ id: number }>).map((r) => r.id);
}

export function deletePublisherDraft(id: number): boolean {
  ensurePublisherSchema();
  const r = db.prepare(`DELETE FROM publisher_drafts WHERE id = ? AND user_login = ?`).run(id, currentUser());
  if (r.changes) publishedPostsChanged();
  return r.changes > 0;
}

// ── Members ─────────────────────────────────────────────────────────────────
// Who may come in, and whether Mana's AI runs for them (lib/members.ts has the
// why). NOT user-scoped: the doors read it before a request has an identity.
export const members = createMemberStore(db, OWNER_BACKFILL);
// The Members page replaced Guests; keep its place in the Tools grid.
try { db.prepare(`UPDATE OR IGNORE tool_prefs SET name = 'members' WHERE name = 'guests'`).run(); } catch { /* table made later on a fresh DB */ }

/** Fill emoji for existing rows that predate the feature, using the free
 * keyword map. Only touches rows where emoji IS NULL, so it's idempotent and
 * cheap to run at every boot. Returns how many it filled; the caller can then
 * trigger the LLM pass for whatever the map couldn't resolve. */
// ── Ideas ─────────────────────────────────────────────────────────────────

export interface IdeaRow {
  id: number;
  user_login: string;
  text: string;
  hidden: number;
  created_at: number;
}

const listIdeasStmt = db.prepare<{ user_login: string }, IdeaRow>(
  `SELECT * FROM ideas WHERE user_login = @user_login ORDER BY sort_order ASC, id ASC`
);
export function listIdeas(): IdeaRow[] {
  return listIdeasStmt.all({ user_login: currentUser() });
}

const insIdeaStmt = db.prepare<{ user_login: string; text: string; sort_order: number; created_at: number }>(
  `INSERT INTO ideas (user_login, text, hidden, sort_order, created_at) VALUES (@user_login, @text, 0, @sort_order, @created_at)`
);
const maxIdeaSortStmt = db.prepare<{ user_login: string }, { max_sort: number | null }>(
  `SELECT MAX(sort_order) AS max_sort FROM ideas WHERE user_login = @user_login`
);
export function createIdea(text: string): number | bigint {
  // Append at the end. Without an explicit sort_order the row defaults to 0 and,
  // once any idea has been drag-reordered (sort_order 0,1,2…), a new 0-ordered
  // row sorts into the *middle* (tie broken by id). Give it max+1 so it lands last.
  const maxRow = maxIdeaSortStmt.get({ user_login: currentUser() });
  const sort_order = (maxRow?.max_sort ?? -1) + 1;
  const info = insIdeaStmt.run({ user_login: currentUser(), text: text.trim(), sort_order, created_at: now() });
  return info.lastInsertRowid;
}

const patchIdeaStmt = db.prepare<{ id: number; hidden: number; user_login: string }>(
  `UPDATE ideas SET hidden = @hidden WHERE id = @id AND user_login = @user_login`
);
export function setIdeaHidden(id: number, hidden: boolean): void {
  patchIdeaStmt.run({ id, hidden: hidden ? 1 : 0, user_login: currentUser() });
}

const renameIdeaStmt = db.prepare<{ id: number; text: string; user_login: string }>(
  `UPDATE ideas SET text = @text WHERE id = @id AND user_login = @user_login`
);
export function renameIdea(id: number, text: string): void {
  renameIdeaStmt.run({ id, text: text.trim(), user_login: currentUser() });
}

const delIdeaStmt = db.prepare<{ id: number; user_login: string }>(
  `DELETE FROM ideas WHERE id = @id AND user_login = @user_login`
);
export function deleteIdea(id: number): void {
  delIdeaStmt.run({ id, user_login: currentUser() });
}

const setIdeaSort = db.prepare<{ id: number | bigint; sort_order: number; user_login: string }>(
  `UPDATE ideas SET sort_order = @sort_order WHERE id = @id AND user_login = @user_login`
);
export function reorderIdea(id: number, targetIndex: number): void {
  const list = listIdeas();
  const fromIdx = list.findIndex((i) => Number(i.id) === Number(id));
  if (fromIdx < 0) return;
  const clamped = Math.max(0, Math.min(targetIndex, list.length - 1));
  if (clamped === fromIdx) return;
  const next = list.slice();
  const [moved] = next.splice(fromIdx, 1);
  if (!moved) return;
  next.splice(clamped, 0, moved);
  const tx = db.transaction(() => {
    for (let i = 0; i < next.length; i++) {
      setIdeaSort.run({ id: next[i]!.id, sort_order: i, user_login: currentUser() });
    }
  });
  tx();
}

export function backfillGroceryEmojis(): { filled: number; remaining: number } {
  ensureGrocerySchema();
  const rows = db.prepare(
    `SELECT id, name, category FROM grocery_items WHERE emoji IS NULL`
  ).all() as Array<{ id: number; name: string; category: string | null }>;
  let filled = 0;
  for (const row of rows) {
    const emoji = guessGroceryEmoji(row.name, row.category);
    if (emoji) { patchGroceryItem(row.id, { emoji }); filled++; }
  }
  return { filled, remaining: rows.length - filled };
}
