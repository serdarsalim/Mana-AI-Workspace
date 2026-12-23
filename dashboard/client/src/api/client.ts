// Typed fetch wrapper + per-resource API surface for the cockpit client.
//
// Base URL is empty: in dev Vite proxies /api → :7317; in prod the client is
// served from the same origin as the cockpit server. Errors throw `ApiError`
// so callers can switch on `.status` without `instanceof Response` gymnastics.

import type {
  ThreadRow,
  MessageRow,
  DoneByWeek,
  GoalRow,
  KeyResultRow,
  WeeklyCommitmentRow,
  NorthStarRow,
  GoalEventRow,
  IsoWeek,
  GoalStatus,
  GoalSummary,
  NorthStarSummary,
  Attachment,
  RealtimeSession,
  VoiceOpName,
  VoiceOpResult,
  PersonaKey,
  NotificationRow,
  CommitmentOwner,
} from "@shared/types";

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  let msg = `${res.status} ${res.statusText}`;
  try {
    body = await res.json();
    if (body && typeof body === "object" && "error" in body) {
      const err = (body as { error: unknown }).error;
      if (typeof err === "string") msg = err;
    }
  } catch {
    /* swallow — non-JSON error body */
  }
  return new ApiError(res.status, msg, body);
}

// Identifies this tab on writes so the live feed (lib/live-sync.ts) can skip
// refetching changes this tab made itself.
export const CLIENT_ID: string =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      "x-mana-client": CLIENT_ID,
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) throw await parseError(res);
  // 204 / empty body
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export function get<T>(path: string): Promise<T> {
  return request<T>(path, { method: "GET" });
}
export function post<T>(path: string, body?: unknown, historyGroup?: string): Promise<T> {
  return request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: historyGroup ? { "x-mana-history-group": historyGroup } : undefined });
}
export function patch<T>(path: string, body?: unknown, historyGroup?: string): Promise<T> {
  return request<T>(path, { method: "PATCH", body: body === undefined ? undefined : JSON.stringify(body), headers: historyGroup ? { "x-mana-history-group": historyGroup } : undefined });
}
export function del(path: string, historyGroup?: string): Promise<void> {
  return request<void>(path, { method: "DELETE", headers: historyGroup ? { "x-mana-history-group": historyGroup } : undefined });
}

// ── Typed per-resource wrappers ─────────────────────────────────────────────

export interface ThreadSearchHit extends ThreadRow {
  /** The matching bit of message text; null when the title matched. */
  snippet: string | null;
}

export interface ThreadCreateResult {
  id: number;
  claudeSessionId?: string;
  [key: string]: unknown;
}

export interface GoalsListResult {
  goals: (GoalRow & { keyResults: KeyResultRow[]; archived?: boolean; doneByWeek?: DoneByWeek })[];
  archivedCount: number;
}

export interface WeekResult {
  week: IsoWeek;
  commitments: WeeklyCommitmentRow[];
}

export interface AgentDocFile {
  name: string;
  sizeBytes: number;
  modifiedAt: number;
  /** True when the file is a persona doc and the current user can reset it
   * to the owner's default (i.e. resettable on the server AND the caller
   * isn't the owner). Server decides this per-request. */
  resettable?: boolean;
  /** True when the file doesn't exist yet on disk — UI can offer create UX. */
  missing?: boolean;
}

export type ToolPlacement = "cockpit" | "standalone";

/** Placement-resolved tool from GET /api/tools — manifest fields with the
 * tool_prefs overlay applied. Mirrors EffectiveTool on the server. */
export interface ToolInfo {
  name: string;
  label?: string;
  icon?: string;
  type: "view" | "link" | "embed" | "agent";
  placement: ToolPlacement;
  target: string;
  scope: string;
  order: number;
  panel?: string;
  ownerOnly?: boolean;
}

export interface AgentDocCommit {
  sha: string;
  shortSha: string;
  message: string;
  author?: string;
  timestamp: number;
}

export interface CanvasFile {
  name: string;
  sizeBytes: number;
  modifiedAt: number;
}

export const api = {
  threads: {
    /** one: his talk with Mana is one running conversation, the thread marked main. */
    list: () => get<{ threads: ThreadRow[]; one?: boolean }>("/api/threads"),
    // persona is optional — the server defaults to goals-advisor and rejects
    // owner-only personas (Mana) when called by a member.
    create: (kind: string = "chat", persona?: PersonaKey) =>
      post<ThreadCreateResult>("/api/threads", { kind, persona }),
    search: (q: string) =>
      get<{ threads: ThreadSearchHit[] }>(`/api/threads/search?q=${encodeURIComponent(q)}`).then((r) => r.threads),
    pin: (id: number, pinned: boolean) => post<{ ok: true }>(`/api/threads/${id}/pin`, { pinned }),
    rename: (id: number, title: string) => patch<{ ok: true }>(`/api/threads/${id}`, { title }),
    remove: (id: number) => del(`/api/threads/${id}`),
  },
  messages: {
    /** The last n, or the n before a message. more: there are earlier ones. */
    page: (threadId: number, n: number, before?: number) =>
      get<{ messages: MessageRow[]; more?: boolean }>(`/api/threads/${threadId}/messages?n=${n}${before ? `&before=${before}` : ""}`),
  },
  northStars: {
    list: () => get<{ northStars: NorthStarRow[] }>("/api/north-stars").then((r) => r.northStars),
    create: (title: string) => post<{ id: number }>("/api/north-stars", { title }),
    update: (id: number, patchBody: { title?: string; symbol?: string | null; color?: string | null }) =>
      patch<{ ok: true }>(`/api/north-stars/${id}`, patchBody),
    archive: (id: number) => del(`/api/north-stars/${id}`),
    summary: (id: number) => get<NorthStarSummary>(`/api/north-stars/${id}/summary`),
  },
  goals: {
    list: (includeArchived = false) =>
      get<GoalsListResult>(`/api/goals${includeArchived ? "?include=archived" : ""}`),
    create: (body: { title: string; definition?: string; northStar?: string | null; targetDate?: string | null }, historyGroup?: string) =>
      post<{ id: number }>("/api/goals", body, historyGroup),
    // Mirrors PatchGoalFields in dashboard/src/lib/db.ts — keep in sync.
    update: (id: number, body: Partial<{ title: string; definition: string; status: GoalStatus; northStar: string | null; targetDate: string | null; dailyFocus: boolean; color: string | null; symbol: string | null }>, historyGroup?: string) =>
      patch<{ ok: true }>(`/api/goals/${id}`, body, historyGroup),
    remove: (id: number, permanent = false) =>
      del(`/api/goals/${id}${permanent ? "?permanent=true" : ""}`),
    summary: (id: number) => get<GoalSummary>(`/api/goals/${id}/summary`),
    events: (id: number) => get<{ events: GoalEventRow[] }>(`/api/goals/${id}/events`).then((r) => r.events),
  },
  keyResults: {
    create: (goalId: number, title: string, historyGroup?: string) =>
      post<{ id: number }>(`/api/goals/${goalId}/key-results`, { title }, historyGroup),
    update: (id: number, body: { title?: string; done?: boolean; targetDate?: string | null; progressSource?: "publisher" | null; publisherTarget?: number }, historyGroup?: string) =>
      patch<{ ok: true }>(`/api/key-results/${id}`, body, historyGroup),
    move: (id: number, direction: "up" | "down") =>
      post<{ ok: true }>(`/api/key-results/${id}/move`, { direction }),
    reorder: (id: number, targetIndex: number) =>
      post<{ ok: true }>(`/api/key-results/${id}/reorder`, { targetIndex }),
    remove: (id: number) => del(`/api/key-results/${id}`),
  },
  commitments: {
    listForWeek: (week?: IsoWeek) =>
      get<WeekResult>(`/api/week${week ? `?week=${encodeURIComponent(week)}` : ""}`),
    create: (body: { week?: IsoWeek; title: string; keepOther?: boolean; goalId?: number | null; keyResultId?: number | null; owner?: CommitmentOwner; recurring?: boolean }) =>
      post<{ id: number }>("/api/commitments", body),
    update: (id: number, body: Partial<{ title: string | null; done: boolean; goalId: number | null; keyResultId: number | null; owner: CommitmentOwner; week: IsoWeek; recurring: boolean; weeklyDelta: number; weeklyTarget: number; progressSource: "publisher" | "manual" | null; hidden: boolean }>) =>
      patch<{ ok: true }>(`/api/commitments/${id}`, body),
    remove: (id: number) => del(`/api/commitments/${id}`),
    reorder: (id: number, targetIndex: number) =>
      post<{ ok: true }>(`/api/commitments/${id}/reorder`, { targetIndex }),
    carryable: (from: IsoWeek, to: IsoWeek) =>
      get<{ count: number }>(`/api/commitments/carry-over?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    carryOver: (from: IsoWeek, to: IsoWeek) =>
      post<{ ok: true; moved: number }>("/api/commitments/carry-over", { from, to }),
  },
  settings: {
    list: () => get<Record<string, string>>("/api/settings"),
    update: (body: Record<string, string | number | boolean>) =>
      patch<Record<string, string>>("/api/settings", body),
  },
  tools: {
    list: () => get<{ tools: ToolInfo[] }>("/api/tools").then((r) => r.tools),
    reorder: (names: string[]) => post<{ ok: true }>("/api/tools/order", { names }),
    setPlacement: (name: string, placement: ToolPlacement, order?: number) =>
      patch<{ ok: true }>(`/api/tools/${encodeURIComponent(name)}`, { placement, order }),
  },
  agentDocs: {
    list: () =>
      get<{ files: AgentDocFile[] }>("/api/agents").then((r) => r.files),
    read: (name: string) =>
      get<{ name: string; content: string }>(`/api/agents/${encodeURIComponent(name)}`),
    save: (name: string, content: string) =>
      request<{ ok: true; bytes: number; sha: string }>(
        `/api/agents/${encodeURIComponent(name)}`,
        { method: "PUT", body: JSON.stringify({ content }) },
      ),
    history: (name: string) =>
      get<{ history: AgentDocCommit[] }>(
        `/api/agents/${encodeURIComponent(name)}/history`,
      ).then((r) => r.history),
    at: (name: string, sha: string) =>
      get<{ name: string; sha: string; content: string }>(
        `/api/agents/${encodeURIComponent(name)}/at/${sha}`,
      ),
    restore: (name: string, sha: string) =>
      post<{ ok: true; sha: string; restoredFrom: string }>(
        `/api/agents/${encodeURIComponent(name)}/restore`,
        { sha },
      ),
    reset: (name: string) =>
      post<{ ok: true; sha: string; sizeBytes: number; modifiedAt: number }>(
        `/api/agents/${encodeURIComponent(name)}/reset`,
        {},
      ),
  },
  canvas: {
    list: () =>
      get<{ files: CanvasFile[] }>("/api/canvas/files").then((r) => r.files),
    read: (name: string) =>
      get<{ name: string; content: string; modifiedAt: number }>(
        `/api/canvas/files/${encodeURIComponent(name)}`,
      ),
  },
  voice: {
    // persona binds the voice session to a specific persona's operating doc.
    // Omitted → server defaults to goals-advisor (legacy behavior).
    session: (persona?: PersonaKey) =>
      post<RealtimeSession>("/api/voice/session", persona ? { persona } : undefined),
    op: (name: VoiceOpName, args: Record<string, unknown>) =>
      post<VoiceOpResult & { id?: number }>("/api/voice/op", { name, arguments: args }),
    transcript: (body: { threadId?: number | null; role: "user" | "mentor"; content: string }) =>
      post<{ threadId: number }>("/api/voice/transcript", body),
    // Local-pipeline voice: STT (raw WAV → transcript) + a synchronous mentor
    // turn that returns the full answer to speak.
    stt: async (audio: Blob): Promise<{ text: string }> => {
      const res = await fetch("/api/voice/stt", { method: "POST", headers: { "content-type": "audio/wav" }, body: audio });
      if (!res.ok) throw await parseError(res);
      return res.json() as Promise<{ text: string }>;
    },
    consult: (body: { question: string; threadId?: number | null; brief_voice_context?: string }) =>
      post<{ threadId: number; answer: string; opsActions: VoiceOpResult[]; error?: string | null }>("/api/voice/consult", body),
    tts: async (text: string): Promise<Blob> => {
      const res = await fetch("/api/voice/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      if (!res.ok) throw await parseError(res);
      return res.blob();
    },
  },
  uploads: {
    upload: (dataUrl: string, ephemeral = false, name?: string) =>
      post<{ id: string; path: string; url: string }>("/api/upload", { dataUrl, ephemeral, name }),
  },
  state: () => get<{ vaultRoot: string; today: string }>("/api/state"),
  notifications: {
    list: () =>
      get<{ notifications: NotificationRow[]; unread: number }>("/api/notifications"),
    read: (id: number) => post<{ ok: boolean }>(`/api/notifications/${id}/read`),
    dismiss: (id: number) => post<{ ok: boolean }>(`/api/notifications/${id}/dismiss`),
    // He pressed the card's one action: it's done, and a hand-off reaches that agent's inbox.
    act: (id: number) => post<{ ok: boolean; handedTo?: string }>(`/api/notifications/${id}/act`),
    readAll: () => post<{ ok: true; count: number }>("/api/notifications/read-all"),
    dismissAll: () => post<{ ok: true; count: number }>("/api/notifications/dismiss-all"),
    mute: (kind: string, enabled: boolean) =>
      post<{ ok: true; kind: string; enabled: boolean }>("/api/notifications/mute", { kind, enabled }),
    kinds: () =>
      get<{ kinds: Array<{ kind: string; label: string; description: string; enabled: boolean }> }>(
        "/api/notifications/kinds",
      ),
  },
};

export type ChatAttachment = Attachment & { path: string };
