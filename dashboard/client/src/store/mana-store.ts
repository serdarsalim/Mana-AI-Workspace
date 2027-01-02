// Cockpit client state — vanilla Zustand store.
//
// Vanilla (not `zustand/react`) so Lit components can subscribe via the
// lit-binding helper without dragging React in. One global store keeps the
// app simple; slices are organized as logical sections inside it.
//
// Mutations call the typed API client and then refetch the affected slice.
// We refetch instead of optimistically patching local arrays because:
//   - the server may renumber sort_order, assign IDs, or auto-archive
//   - simplicity beats consistency bugs on a single-user app
//   - all mutations are cheap (local SQLite)

import { forgetCopies } from "@/lib/api-cache";
import { logUsage } from "../lib/usage-log";
import { extensionScreen } from "../lib/screens";
import { desktopOn } from "../lib/desktop";
import { createStore } from "zustand/vanilla";
import { api } from "../api/client";
import type { ToolInfo, ToolPlacement } from "../api/client";
import type {
  ThreadRow,
  GroupSettings,
  MessageRow,
  DoneByWeek,
  GoalRow,
  KeyResultRow,
  WeeklyCommitmentRow,
  NorthStarRow,
  IsoWeek,
  GoalStatus,
  PersonaKey,
  NotificationRow,
} from "@shared/types";

export type GoalWithKRs = GoalRow & { keyResults: KeyResultRow[]; archived?: boolean; doneByWeek?: DoneByWeek };

// Right-pane mode selector. The right pane is a canvas for any of N apps;
// the shell picks what to render based on this. Add new modes here as apps
// grow. Persisted per-device via localStorage so the laptop and the phone
// can show different modes if you want.
let lastOpenedPane: RightPaneMode | null = null;

// What each page last said is on its screen, for the pages open behind the front one (the desktop).
const contexts = new Map<string, ViewContext>();
/** Its window closed: the next one says for itself. */
export const forgetView = (pane: string): void => { contexts.delete(pane); };

// Core's screens, plus any key an extension adds (lib/screens.ts).
export type RightPaneMode = "been-to" | "quran" | "books" | "lapbook" | "goals" | "canvas" | "grocery" | "office" | "finance" | "circle" | "learn" | "members" | "publisher" | "inbox" | "tools" | "notify" | "settings" | "whatsapp" | (string & {});

// Default persona for new threads. The cockpit now runs one continuous
// conversation on the unified `house` agent, which wears each keeper's voice
// based on the active pane (the server gets the pane via viewContext every
// turn). So every mode opens the same agent — switching panes no longer forks
// a new per-tool thread. The single-tool personas still exist server-side for
// legacy threads, scheduled flows, and notification routing, but a fresh
// "+ chat" anywhere is a house thread.
const MODE_DEFAULT_PERSONA: Record<RightPaneMode, PersonaKey> = {
  "been-to": "house",
  quran: "house",
  books: "house",
  lapbook: "house",
  goals: "house",
  canvas: "house",
  grocery: "house",
  office: "house",
  finance: "house",
  circle: "house",
  learn: "house",
  members: "house",
  publisher: "house",
  inbox: "house",
  tools: "house",
  notify: "house",
  settings: "house",
  whatsapp: "house",
};

// Coarse fallback label for the view-context summary. A panel that mounts can
// overwrite viewContext with a richer sub-view description (e.g. finance does);
// this guarantees the agent at least always knows which tool is on screen.
const MODE_LABEL: Record<RightPaneMode, string> = {
  "been-to": "Been to",
  quran: "Quran",
  books: "Books",
  lapbook: "Lap Book",
  goals: "Goals",
  canvas: "Mana",
  grocery: "Shopping",
  office: "Projects",
  finance: "Finance",
  circle: "Circles",
  learn: "Learn",
  members: "Members",
  publisher: "Publisher",
  inbox: "Inbox",
  tools: "Tools",
  notify: "Notifications",
  settings: "Settings",
  whatsapp: "WhatsApp",
};

// User-facing labels for each persona. Used in the chat-pane header, thread
// list rows, and anywhere else the UI needs to name who's being addressed.
export const PERSONA_LABELS: Record<PersonaKey, string> = {
  house: "Mana",
  mana: "Mana",
  "goals-advisor": "Goals advisor",
  "grocery-keeper": "Grocery keeper",
  "office-keeper": "Projects keeper",
  "finance-keeper": "Finance keeper",
  "circle-keeper": "Circles keeper",
  "learn-coach": "Learn coach",
  publisher: "Publisher",
  companion: "Mana",
};

/** Which chat is open, as one number: its id, or for a new one that has no id yet a number of its own, below zero. */
export const chatKey = (state: Pick<ManaState, "currentThreadId" | "freshCount">): number => state.currentThreadId ?? -state.freshCount;

export const mainThread = (state: Pick<ManaState, "threads">): ThreadRow | undefined => state.threads.find((t) => t.main === 1);

/** The open chat's group settings, a new one's included; null when it's a chat with Mana. */
export const openGroup = (state: Pick<ManaState, "threads" | "currentThreadId" | "freshGroup">): GroupSettings | null =>
  state.currentThreadId == null ? state.freshGroup : state.threads.find((t) => t.id === state.currentThreadId)?.group ?? null;

/** How many messages a chat opens with, and how many more each time he asks for earlier ones. */
const MESSAGES_PAGE = 80;
/** A chat's newest messages, joined to the earlier ones he already had loaded. */
function joined(state: ManaState, id: number, messages: MessageRow[], more: boolean): Pick<ManaState, "messages" | "moreMessages"> {
  const first = messages[0];
  const at = first && more && state.currentThreadId === id ? state.messages.findIndex((m) => m.id === first.id) : -1;
  return at > 0 ? { messages: [...state.messages.slice(0, at), ...messages], moreMessages: state.moreMessages } : { messages, moreMessages: more };
}

// Resolve the persona the active chat context is bound to. An existing thread
// keeps the persona it was created with (legacy per-keeper threads still open
// in their own voice). A fresh "+ chat" inherits the mode default, which is now
// always the unified `house` agent — so new conversations anywhere are one
// continuous house thread that shifts voice with the pane.
export function activePersona(state: ManaState): PersonaKey {
  if (state.currentThreadId != null) {
    const current = state.threads.find((t) => t.id === state.currentThreadId);
    if (current?.persona) return current.persona;
  }
  return MODE_DEFAULT_PERSONA[state.rightPaneMode] ?? "house";
}

export interface ManaState {
  // ── threads / messages ────────────────────────────────────────────────────
  threads: ThreadRow[];
  currentThreadId: number | null;
  messages: MessageRow[];
  /** The chat list. changed: a turn just made or renamed one, so the copy won't do. */
  loadThreads: (opts?: { changed?: boolean }) => Promise<void>;
  /** First load of the chat list, shared by the sidebar and the mobile picker. */
  initThreads: () => Promise<void>;
  pinThread: (id: number, pinned: boolean) => Promise<void>;
  renameThread: (id: number, title: string) => Promise<void>;
  deleteThread: (id: number) => Promise<void>;
  /** Open a chat. `keep` fetches its messages first and swaps them in one step,
   *  so a chat that just got a reply never shows an empty frame (the flash). */
  /** null opens the running conversation (oneChat), or with fresh a separate chat of its own. */
  selectThread: (id: number | null, opts?: { keep?: boolean; fresh?: boolean }) => Promise<void>;
  /** His talk with Mana is one running conversation, here and on WhatsApp: the thread marked main. */
  oneChat: boolean;
  /** The empty chat on screen becomes one of its own, not the running conversation. */
  freshChat: boolean;
  /** The new chat on screen starts as a group: him, Opus and a GPT model. */
  freshGroup: GroupSettings | null;
  setFreshGroup: (group: GroupSettings | null) => void;
  /** Another GPT model in the open group chat, from the next answer on. */
  setGroupGpt: (id: number, gpt: string) => Promise<void>;
  /** Goes up with each new chat, so the next one is told from the one before while neither has an id. */
  freshCount: number;
  /** The open chat has earlier messages than the ones loaded. */
  moreMessages: boolean;
  loadEarlier: () => Promise<void>;
  /** Something was said in the running conversation elsewhere (WhatsApp, another tab). */
  chatChanged: () => Promise<void>;
  createThread: (opts?: { kind?: string; persona?: PersonaKey }) => Promise<number>;
  loadMessages: (threadId: number) => Promise<void>;

  // ── north stars ───────────────────────────────────────────────────────────
  northStars: NorthStarRow[];
  loadNorthStars: () => Promise<void>;
  createNorthStar: (title: string) => Promise<void>;
  renameNorthStar: (id: number, title: string) => Promise<void>;
  archiveNorthStar: (id: number) => Promise<void>;

  // ── goals ─────────────────────────────────────────────────────────────────
  goals: GoalWithKRs[];
  goalsArchivedCount: number;
  includeArchivedGoals: boolean;
  loadGoals: () => Promise<void>;
  toggleArchivedGoals: (include: boolean) => Promise<void>;
  createGoal: (body: { title: string; northStar?: string | null; targetDate?: string | null; color?: string | null; symbol?: string | null }) => Promise<number>;
  updateGoal: (id: number, body: Partial<{ title: string; status: GoalStatus; northStar: string | null; targetDate: string | null; color: string | null; symbol: string | null }>) => Promise<void>;
  deleteGoal: (id: number, permanent?: boolean) => Promise<void>;
  addKeyResult: (goalId: number, title: string, targetDate?: string | null) => Promise<number>;
  updateKeyResult: (id: number, body: { title?: string; done?: boolean; targetDate?: string | null; progressSource?: "publisher" | null; publisherTarget?: number }) => Promise<void>;
  deleteKeyResult: (id: number) => Promise<void>;
  moveKeyResult: (id: number, direction: "up" | "down") => Promise<void>;
  /** goalId: the goal it was dropped on; another goal than its own moves it there, with its tasks. */
  reorderKeyResult: (id: number, targetIndex: number, goalId?: number) => Promise<void>;

  // ── this-week commitments ─────────────────────────────────────────────────
  currentWeek: IsoWeek | null;
  commitments: WeeklyCommitmentRow[];
  setWeek: (week: IsoWeek) => Promise<void>;
  loadCommitments: (week?: IsoWeek) => Promise<void>;
  createCommitment: (body: { title: string; keepOther?: boolean; goalId?: number | null; keyResultId?: number | null; week?: IsoWeek }) => Promise<number | undefined>;
  updateCommitment: (id: number, body: Partial<{ title: string | null; done: boolean; goalId: number | null; keyResultId: number | null; recurring: boolean; weeklyDelta: number; weeklyTarget: number; progressSource: "publisher" | "manual" | null; hidden: boolean }>) => Promise<void>;
  deleteCommitment: (id: number) => Promise<void>;
  reorderCommitment: (id: number, targetIndex: number) => Promise<void>;

  // ── settings ──────────────────────────────────────────────────────────────
  settings: Record<string, string>;
  loadSettings: () => Promise<void>;
  setSetting: (key: string, value: string) => Promise<void>;

  // ── tools (placement registry) ──────────────────────────────────────────────
  tools: ToolInfo[];
  loadTools: () => Promise<void>;
  setToolPlacement: (name: string, placement: ToolPlacement) => Promise<void>;
  reorderTool: (name: string, before: string | null) => Promise<void>;

  // ── notifications (the bell) ──────────────────────────────────────────────
  notifications: NotificationRow[];
  notificationsUnread: number;
  loadNotifications: () => Promise<void>;
  markNotificationRead: (id: number) => Promise<void>;
  dismissNotification: (id: number) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  actOnNotification: (id: number) => Promise<{ ok: boolean; handedTo?: string }>;
  clearAllNotifications: () => Promise<void>;

  // ── right-pane mode ───────────────────────────────────────────────────────
  rightPaneMode: RightPaneMode;
  setRightPaneMode: (mode: RightPaneMode) => void;

  // ── keyboard navigation (Goals/Week right pane) ───────────────────────────
  // Tracks the currently-focused row for ↑/↓ keyboard nav. Encoded as
  // "goal:N" | "kr:N" | "commit:N" so a single string identifies any row.
  focusedRowKey: string | null;
  setFocusedRowKey: (key: string | null) => void;

  // ── view context (what the user is looking at) ────────────────────────────
  // The active right-pane panel keeps this updated with a human-readable
  // summary of what's currently on screen (tool + sub-view). The chat composer
  // attaches it to every send so the keeper agent sees exactly what the user
  // sees — closing the tool↔agent symmetry on the read side.
  viewContext: ViewContext | null;
  setViewContext: (v: ViewContext | null) => void;
}

/** `note`: the notes pane's open note, as its file under Notes/. The companion's server reads it whole. */
export type ViewContext = { tool: string; summary: string; note?: string | null; item?: number | null }; // item: the open item's id (Publisher: the draft in the editor)

// Read the saved right-pane mode once at module load. Guarded against
// corrupted/legacy values by only accepting keys we still know about.
function loadRightPaneMode(): RightPaneMode {
  try {
    const raw = localStorage.getItem("cockpit.right_pane_mode");
    if (raw === "guests") return "members"; // the Members page replaced Guests
    if (raw === "been-to" || raw === "quran" || raw === "books" || raw === "lapbook" || raw === "goals" || raw === "canvas" || raw === "grocery" || raw === "office" || raw === "finance" || raw === "circle" || raw === "learn" || raw === "members" || raw === "publisher" || raw === "whatsapp" || (raw && extensionScreen(raw))) return raw;
  } catch {}
  // The public demo opens on About: the website lands there.
  return import.meta.env.VITE_DEMO ? "about" : "goals";
}

// Notification load ordering (see loadNotifications).
let notifLoadSeq = 0;
let notifMutationEpoch = 0;

let threadsInit: Promise<void> | null = null;

export const manaStore = createStore<ManaState>((set, get) => ({
  // threads ─────────────────────────────────────────────────────────────────
  threads: [],
  currentThreadId: null,
  messages: [],
  async loadThreads(opts) {
    if (opts?.changed) forgetCopies("/api/threads");
    const { threads, one } = await api.threads.list();
    set({ threads, oneChat: one === true });
  },
  oneChat: false,
  freshChat: false,
  freshGroup: null,
  setFreshGroup(group) {
    if (get().currentThreadId == null) set({ freshGroup: group });
  },
  async setGroupGpt(id, gpt) {
    const before = get().threads;
    set({ threads: before.map((t) => (t.id === id && t.group ? { ...t, group: { ...t.group, gpt } } : t)) });
    try {
      await api.threads.setGroupGpt(id, gpt);
    } catch (e) {
      set({ threads: before });
      throw e;
    }
  },
  freshCount: 0,
  initThreads() {
    // Load once, then open the running conversation (oneChat), or for a family
    // member the most recent open house thread, so the chat persists across reloads.
    threadsInit ??= get()
      .loadThreads()
      .then(() => {
        const state = get();
        if (state.currentThreadId == null) {
          const open = state.oneChat ? mainThread(state) : state.threads.find((t) => t.persona === "house" && t.closed_at == null);
          if (open) void state.selectThread(open.id);
        }
      })
      .catch((e) => {
        threadsInit = null;
        // eslint-disable-next-line no-console
        console.warn("[threads] initial load failed", e);
      });
    return threadsInit;
  },
  async pinThread(id, pinned) {
    const pinned_at = pinned ? Math.floor(Date.now() / 1000) : null;
    const before = get().threads;
    set({ threads: before.map((t) => (t.id === id ? { ...t, pinned_at } : t)) });
    try {
      await api.threads.pin(id, pinned);
    } catch (e) {
      set({ threads: before });
      throw e;
    }
  },
  async renameThread(id, title) {
    const before = get().threads;
    set({ threads: before.map((t) => (t.id === id ? { ...t, title } : t)) });
    try {
      await api.threads.rename(id, title);
    } catch (e) {
      set({ threads: before });
      throw e;
    }
  },
  async deleteThread(id) {
    await api.threads.remove(id);
    set({ threads: get().threads.filter((t) => t.id !== id) });
    if (get().currentThreadId === id) await get().selectThread(null);
  },
  async selectThread(wanted, opts) {
    // No chat in particular is the running conversation, which his first message starts when there's none yet.
    const id = wanted ?? (opts?.fresh || !get().oneChat ? null : mainThread(get())?.id ?? null);
    const freshChat = id == null && opts?.fresh === true;
    const freshCount = get().freshCount + (freshChat ? 1 : 0);
    if (opts?.keep && id != null) {
      const { messages, more } = await api.messages.page(id, MESSAGES_PAGE);
      set({ currentThreadId: id, freshChat, freshGroup: null, ...joined(get(), id, messages, more === true) });
      return;
    }
    set({ currentThreadId: id, freshChat, freshGroup: null, freshCount, messages: [], moreMessages: false });
    if (id != null) await get().loadMessages(id);
  },
  async createThread(opts) {
    const kind = opts?.kind ?? "chat";
    const persona = opts?.persona;
    const t = await api.threads.create(kind, persona);
    await get().loadThreads();
    set({ currentThreadId: t.id, freshChat: false, freshGroup: null, messages: [], moreMessages: false });
    return t.id;
  },
  async loadMessages(threadId) {
    const { messages, more } = await api.messages.page(threadId, MESSAGES_PAGE);
    if (get().currentThreadId !== threadId) return; // he went on to another chat meanwhile
    set(joined(get(), threadId, messages, more === true));
  },
  moreMessages: false,
  async loadEarlier() {
    const { currentThreadId: id, messages: had, moreMessages } = get();
    const first = had[0];
    if (id == null || !first || !moreMessages) return;
    const { messages, more } = await api.messages.page(id, MESSAGES_PAGE, first.id);
    if (get().currentThreadId !== id || get().messages[0]?.id !== first.id) return;
    set({ messages: [...messages, ...get().messages], moreMessages: more === true });
  },
  async chatChanged() {
    const main = mainThread(get());
    if (main) {
      if (get().currentThreadId === main.id) await get().loadMessages(main.id);
      return;
    }
    await get().loadThreads({ changed: true }); // its first message made it
    if (get().currentThreadId == null && !get().freshChat) await get().selectThread(null);
  },

  // north stars ─────────────────────────────────────────────────────────────
  northStars: [],
  async loadNorthStars() {
    set({ northStars: await api.northStars.list() });
  },
  async createNorthStar(title) {
    await api.northStars.create(title);
    await get().loadNorthStars();
  },
  async renameNorthStar(id, title) {
    await api.northStars.update(id, { title });
    await get().loadNorthStars();
  },
  async archiveNorthStar(id) {
    await api.northStars.archive(id);
    await get().loadNorthStars();
  },

  // goals ───────────────────────────────────────────────────────────────────
  goals: [],
  goalsArchivedCount: 0,
  includeArchivedGoals: false,
  async loadGoals() {
    const { goals, archivedCount } = await api.goals.list(get().includeArchivedGoals);
    set({ goals, goalsArchivedCount: archivedCount });
  },
  async toggleArchivedGoals(include) {
    set({ includeArchivedGoals: include });
    await get().loadGoals();
  },
  async createGoal(body) {
    const historyGroup = crypto.randomUUID();
    // The create endpoint takes title/date/northStar only; color + symbol are
    // applied as a follow-up patch on the fresh id.
    const { id } = await api.goals.create({
      title: body.title,
      northStar: body.northStar ?? null,
      targetDate: body.targetDate ?? null,
    }, historyGroup);
    if (body.color != null || body.symbol != null) {
      await api.goals.update(id, { color: body.color ?? null, symbol: body.symbol ?? null }, historyGroup);
    }
    await get().loadGoals();
    return id;
  },
  async updateGoal(id, body) {
    await api.goals.update(id, body);
    await get().loadGoals();
  },
  async deleteGoal(id, permanent = false) {
    await api.goals.remove(id, permanent);
    await get().loadGoals();
  },
  async addKeyResult(goalId, title, targetDate) {
    const historyGroup = crypto.randomUUID();
    const { id } = await api.keyResults.create(goalId, title, historyGroup);
    if (targetDate) await api.keyResults.update(id, { targetDate }, historyGroup);
    await get().loadGoals();
    return id;
  },
  async updateKeyResult(id, body) {
    // Show the change at once and sync behind it: on the long line to the Pro a
    // tick that waits for the server feels broken. A failed save reloads the truth.
    const patch = (kr: KeyResultRow): KeyResultRow => ({
      ...kr,
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.done !== undefined ? { done: body.done ? 1 : 0 } : {}),
      ...(body.targetDate !== undefined ? { target_date: body.targetDate } : {}),
      ...(body.progressSource !== undefined ? { progress_source: body.progressSource } : {}),
      ...(body.publisherTarget !== undefined ? { publisher_target: body.publisherTarget } : {}),
    });
    set({ goals: get().goals.map((g) => g.keyResults.some((k) => k.id === id) ? { ...g, keyResults: g.keyResults.map((k) => (k.id === id ? patch(k) : k)) } : g) });
    try {
      await api.keyResults.update(id, body);
    } finally {
      await get().loadGoals();
    }
  },
  async deleteKeyResult(id) {
    await api.keyResults.remove(id);
    await get().loadGoals();
  },
  async moveKeyResult(id, direction) {
    await api.keyResults.move(id, direction);
    await get().loadGoals();
  },
  async reorderKeyResult(id, targetIndex, goalId) {
    await api.keyResults.reorder(id, targetIndex, goalId);
    // A key result that changed goal took its tasks along: the week shows them under the new goal.
    await Promise.all([get().loadGoals(), ...(goalId ? [get().loadCommitments()] : [])]);
  },

  // commitments ─────────────────────────────────────────────────────────────
  currentWeek: null,
  commitments: [],
  async setWeek(week) {
    set({ currentWeek: week });
    await get().loadCommitments(week);
  },
  async loadCommitments(week) {
    const result = await api.commitments.listForWeek(week ?? get().currentWeek ?? undefined);
    set({ commitments: result.commitments, currentWeek: result.week });
  },
  async createCommitment(body) {
    const made = await api.commitments.create({ ...body, week: body.week ?? get().currentWeek ?? undefined });
    await get().loadCommitments();
    return made?.id;
  },
  async updateCommitment(id, body) {
    // Optimistic, like updateKeyResult: the row changes before the server answers.
    const patch = (c: WeeklyCommitmentRow): WeeklyCommitmentRow => ({
      ...c,
      ...(body.title != null ? { title: body.title } : {}),
      ...(body.done !== undefined ? { done: body.done ? 1 : 0 } : {}),
      ...(body.recurring !== undefined ? { recurring: body.recurring ? 1 : 0 } : {}),
      ...(body.hidden !== undefined ? { hidden: body.hidden ? 1 : 0 } : {}),
      ...(body.goalId !== undefined ? { goal_id: body.goalId } : {}),
      ...(body.keyResultId !== undefined ? { key_result_id: body.keyResultId } : {}),
    });
    set({ commitments: get().commitments.map((c) => (c.id === id ? patch(c) : c)) });
    try {
      await api.commitments.update(id, body);
    } finally {
      await get().loadCommitments();
    }
  },
  async deleteCommitment(id) {
    await api.commitments.remove(id);
    await get().loadCommitments();
  },
  async reorderCommitment(id, targetIndex) {
    await api.commitments.reorder(id, targetIndex);
    await get().loadCommitments();
  },

  // settings ────────────────────────────────────────────────────────────────
  settings: {},
  async loadSettings() {
    set({ settings: await api.settings.list() });
  },
  async setSetting(key, value) {
    const next = await api.settings.update({ [key]: value });
    set({ settings: next });
  },

  // tools ─────────────────────────────────────────────────────────────────────
  tools: [],
  async loadTools() {
    const tools = await api.tools.list();
    // Cached tool lists and dev snapshots can still carry the old manifest label.
    set({ tools: tools.map((tool) => tool.name === "whatsapp" && tool.label === "WhatsApp" ? { ...tool, label: "ManaMeet", icon: "messages-square" } : tool) });
  },
  async setToolPlacement(name, placement) {
    await api.tools.setPlacement(name, placement);
    set({ tools: get().tools.map((t) => (t.name === name ? { ...t, placement } : t)) });
  },

  async reorderTool(name, before) {
    const original = get().tools;
    const moving = original.find(t => t.name === name);
    if (!moving || before === name) return;
    const next = original.filter(t => t.name !== name);
    const index = before === null ? next.length : next.findIndex(t => t.name === before);
    if (index < 0) return;
    next.splice(index, 0, moving);
    if (next.every((t, i) => t.name === original[i]?.name)) return;
    // Persist only order, leaving sidebar placement independent of a drag.
    const ordered = next.map((t, order) => ({ ...t, order }));
    try {
      await api.tools.reorder(ordered.map(t => t.name));
      set({ tools: ordered });
    } catch (error) {
      // A dropped reply can hide a successful save: reload the saved order.
      await get().loadTools().catch(() => {});
      throw error;
    }
  },

  // notifications ───────────────────────────────────────────────────────────
  notifications: [],
  notificationsUnread: 0,
  async loadNotifications() {
    // Polls, focus, live events and post-mutation reloads overlap. Only the
    // newest request may write, and nothing that started before a local
    // dismiss/read can paint the old list back over it.
    const seq = ++notifLoadSeq;
    const epoch = notifMutationEpoch;
    const { notifications, unread } = await api.notifications.list();
    if (seq !== notifLoadSeq || epoch !== notifMutationEpoch) return;
    set({ notifications, notificationsUnread: unread });
  },
  async markNotificationRead(id) {
    notifMutationEpoch++;
    const items = get().notifications.map((n) => (n.id === id && n.read_at == null ? { ...n, read_at: Math.floor(Date.now() / 1000) } : n));
    const wasUnread = get().notifications.some((n) => n.id === id && n.read_at == null);
    set({ notifications: items, notificationsUnread: Math.max(0, get().notificationsUnread - (wasUnread ? 1 : 0)) });
    await api.notifications.read(id);
    await get().loadNotifications();
  },
  async dismissNotification(id) {
    // Optimistic: drop it locally so the click feels instant, then reconcile.
    notifMutationEpoch++;
    const wasUnread = get().notifications.some((n) => n.id === id && n.read_at == null);
    const remaining = get().notifications.filter((n) => n.id !== id);
    set({ notifications: remaining, notificationsUnread: Math.max(0, get().notificationsUnread - (wasUnread ? 1 : 0)) });
    await api.notifications.dismiss(id);
    await get().loadNotifications();
  },
  async actOnNotification(id) {
    // Optimistic like dismiss: the card is done the moment he presses it.
    notifMutationEpoch++;
    const wasUnread = get().notifications.some((n) => n.id === id && n.read_at == null);
    const remaining = get().notifications.filter((n) => n.id !== id);
    set({ notifications: remaining, notificationsUnread: Math.max(0, get().notificationsUnread - (wasUnread ? 1 : 0)) });
    const r = await api.notifications.act(id);
    await get().loadNotifications();
    return r;
  },
  async markAllNotificationsRead() {
    notifMutationEpoch++;
    const ts = Math.floor(Date.now() / 1000);
    set({ notifications: get().notifications.map((n) => (n.read_at == null ? { ...n, read_at: ts } : n)), notificationsUnread: 0 });
    await api.notifications.readAll();
    await get().loadNotifications();
  },
  async clearAllNotifications() {
    // Server-side bulk dismiss: the client only holds the newest 50, so
    // dismissing just those let older ones surface on the next load.
    notifMutationEpoch++;
    set({ notifications: [], notificationsUnread: 0 });
    await api.notifications.dismissAll();
    await get().loadNotifications();
  },

  // right-pane mode ─────────────────────────────────────────────────────────
  rightPaneMode: loadRightPaneMode(),
  setRightPaneMode(mode) {
    try { localStorage.setItem("cockpit.right_pane_mode", mode); } catch {}
    // Switching panes keeps the SAME conversation — it just tells the house
    // agent which room you walked into. We update the view context (the coarse
    // tool label; the panel that mounts enriches it with its sub-view) and the
    // active pane, and leave currentThreadId untouched. That's the whole point
    // of the one-thread model: flip from Shopping to Goals mid-chat and the
    // agent follows you, shifting voice, without a blank slate.
    // On the desktop a page stays open behind the others, and says what's on it once: it's still true when it's back in front.
    set({ rightPaneMode: mode, viewContext: (desktopOn() && contexts.get(mode)) || { tool: mode, summary: MODE_LABEL[mode] ?? extensionScreen(mode)?.label ?? mode } });
    // Usage log: which apps he opens, and how often (once per switch).
    if (mode !== lastOpenedPane) { lastOpenedPane = mode; logUsage({ app: "mana", action: "opened", item: mode }); }
  },

  // keyboard navigation ─────────────────────────────────────────────────────
  focusedRowKey: null,
  setFocusedRowKey(key) {
    set({ focusedRowKey: key });
  },

  // view context ────────────────────────────────────────────────────────────
  viewContext: { tool: loadRightPaneMode(), summary: MODE_LABEL[loadRightPaneMode()] ?? extensionScreen(loadRightPaneMode())?.label ?? "" },
  setViewContext(v) {
    // Only the open tool says what's on screen: one he just left can still report as it closes (Notes lives in the canvas pane).
    const pane = v && (v.tool === "notes" ? "canvas" : v.tool);
    if (v && pane) contexts.set(pane, v);
    if (v && pane !== get().rightPaneMode) return;
    set({ viewContext: v });
  },
}));

export type ManaStore = typeof manaStore;
