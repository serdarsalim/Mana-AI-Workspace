// SSE consumer for POST /api/chat.
//
// The server replies with a text/event-stream of `event: <name>\ndata: <json>\n\n`
// frames. We can't use the browser EventSource because EventSource is GET-only,
// and the chat endpoint takes a POST body. So we stream the response with
// fetch + ReadableStream and hand-parse SSE frames.
//
// Frame names we surface as MentorEvents:
//   thread → carries {threadId}. We map it to a typed event so the store can
//            adopt the server-assigned id when a fresh thread was created.
//   text   → {text}, and in a group chat {by}: which of the two is talking
//   ops    → OpsAction
//   error  → {error}
//   done   → {tokensIn, tokensOut, threadId, contextTokens, startTokens, contextWindow}
//
// Malformed JSON in any single frame is dropped silently (logged to console)
// so one bad frame can't kill an in-flight reply.

import type { MentorEvent, OpsAction, Attachment, GroupSettings, GroupSide, PersonaKey } from "@shared/types";

// Local extension so the client can react to thread-id assignment on first send.
export type StreamEvent =
  | MentorEvent
  | { type: "thread"; threadId: number };

export interface StreamChatArgs {
  threadId?: number | null;
  message: string;
  attachments?: Array<{ path: string; url?: string; ephemeral?: boolean }>;
  kind?: string;
  /** Only used when threadId is null/undefined — the server creates the
   * thread mid-stream and binds it to this persona. Existing threads
   * ignore this field. */
  persona?: PersonaKey;
  /** With no thread: a separate chat of its own, not the running conversation. */
  fresh?: boolean;
  /** With no thread: starts a group chat (lib/group-chat.ts on the server). */
  group?: GroupSettings;
  /** In a group chat, with no message: the two answer each other. */
  reply?: boolean;
  /** What the user currently has on screen (active tool + sub-view). Injected
   * into the turn so the keeper resolves "this"/"here"/"what I'm looking at". */
  view?: { tool: string; summary: string; item?: number | null };
  signal?: AbortSignal;
}

export async function* streamChat(args: StreamChatArgs): AsyncGenerator<StreamEvent> {
  // The public website: no server, no LLM. Its extension answers (lib/site.ts).
  if (import.meta.env.VITE_DEMO) {
    const { SITE } = await import("../lib/site");
    if (SITE) { yield* SITE.chat(args); return; }
  }

  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({
      threadId: args.threadId ?? null,
      message: args.message,
      attachments: args.attachments || [],
      kind: args.kind || "chat",
      persona: args.persona,
      fresh: args.fresh === true,
      view: args.view,
      ...(args.group ? { group: args.group } : {}),
      ...(args.reply ? { reply: true } : {}),
    }),
    signal: args.signal,
  });
  if (!res.ok || !res.body) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      // A readable `message` (e.g. "AI is off for your account…") wins over the error code.
      if (j && typeof j === "object" && "message" in j) detail = String((j as { message: unknown }).message);
      else if (j && typeof j === "object" && "error" in j) detail = String((j as { error: unknown }).error);
    } catch {/* ignore */}
    yield { type: "error", error: detail };
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      // SSE frames separated by blank line.
      let sep: number;
      while ((sep = buf.indexOf("\n\n")) !== -1) {
        const raw = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const parsed = parseFrame(raw);
        if (parsed) yield parsed;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch {/* ignore */}
  }
}

function parseFrame(raw: string): StreamEvent | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (!dataLines.length) return null;
  const payload = dataLines.join("\n");
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[sse] malformed frame", event, payload, e);
    return null;
  }
  return toEvent(event, json);
}

const sideOf = (v: unknown): { by?: GroupSide } => (v === "claude" || v === "gpt" ? { by: v } : {});

function toEvent(event: string, data: unknown): StreamEvent | null {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  switch (event) {
    case "thread":
      return { type: "thread", threadId: Number(d.threadId) };
    case "text":
      return { type: "text", text: String(d.text ?? ""), ...sideOf(d.by) };
    case "ops":
      return { type: "ops", action: d as unknown as OpsAction };
    case "error":
      return { type: "error", error: String(d.error ?? "unknown"), ...sideOf(d.by) };
    case "done":
      return {
        type: "done",
        tokensIn: typeof d.tokensIn === "number" ? d.tokensIn : null,
        tokensOut: typeof d.tokensOut === "number" ? d.tokensOut : null,
        cacheRead: typeof d.cacheRead === "number" ? d.cacheRead : null,
        cacheCreate: typeof d.cacheCreate === "number" ? d.cacheCreate : null,
        contextTokens: typeof d.contextTokens === "number" ? d.contextTokens : null,
        startTokens: typeof d.startTokens === "number" ? d.startTokens : null,
        contextWindow: typeof d.contextWindow === "number" ? d.contextWindow : null,
      };
    default:
      return null;
  }
}

// Re-export so callers can import everything from one module if they want.
export type ChatAttachment = Attachment & { path: string };
