// The companion's routes, for the cockpit's route() in server.ts. Owner only
// (the caller checks). Pure of HTTP, like http.ts, so tests call them directly.
//
//   POST /api/companion/turn           {message, view?} -> SSE: text, action, draft, notes, confirm, point, notice, error, done
//   POST /api/companion/undo           {id} -> {ok, note}
//   POST /api/companion/draft/apply    {id} -> {ok, note, action?}: write a drafted agent doc change
//   POST /api/companion/draft/discard  {id} -> {ok, note}
//   POST /api/companion/confirm/apply  {id} -> {ok, note, action?}: he tapped Publish (or Unpublish)
//   POST /api/companion/confirm/discard {id} -> {ok, note}
//   POST /api/companion/point/dismiss  {kind, id} -> {ok}
//   POST /api/companion/fast           {kind, note, matched, ms, message?} -> {ok}: the fast lane did this with no turn
//   GET  /api/companion/status         -> {ok, actions}: a cheap reachability check
//
// Payloads stay small for the Malaysia-Europe link: a turn's request is the
// message plus a ~100-byte view; the reply streams as it's written.
import type { Reply } from "./http";
import { parseFast, parseView, type Companion } from "./companion";
import type { CompanionEvent, RowKind } from "./companion-types";

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function toFrame(ev: CompanionEvent): string {
  switch (ev.type) {
    case "text": return frame("text", { text: ev.text });
    case "action": return frame("action", ev.action);
    case "draft": return frame("draft", ev.draft);
    case "notes": return frame("notes", ev.found);
    case "confirm": return frame("confirm", ev.confirm);
    case "point": return frame("point", { ref: ev.ref, title: ev.title });
    case "mood": return frame("mood", { mood: ev.mood });
    case "move": return frame("move", { move: ev.move });
    case "notice": return frame("notice", { text: ev.text });
    case "error": return frame("error", { error: ev.error });
    case "done": return frame("done", { conversation: ev.conversation, firstTokenMs: ev.firstTokenMs, ms: ev.ms });
  }
}

/** Runs one turn and writes it as SSE frames. Never throws: a failure is a frame. */
export async function streamCompanionTurn(c: Companion, body: Record<string, unknown>, write: (frame: string) => void, signal?: AbortSignal): Promise<void> {
  const message = typeof body.message === "string" ? body.message : "";
  try {
    for await (const ev of c.turn({ message, view: parseView(body.view), signal })) write(toFrame(ev));
  } catch (e) {
    console.error(`[companion] turn failed: ${e instanceof Error ? e.stack || e.message : e}`);
    write(frame("error", { error: "Can't reach Mana right now." }));
    write(frame("done", { conversation: c.conversationFor(), firstTokenMs: null, ms: 0 }));
  }
}

const KINDS: RowKind[] = ["goal", "kr", "commitment", "idea"];

/** The JSON routes. Null when the path isn't one of them. */
export async function dispatchCompanion(c: Companion, method: string, pathname: string, _query: URLSearchParams, body: Record<string, unknown> = {}): Promise<Reply | null> {
  if (!pathname.startsWith("/api/companion/") || pathname === "/api/companion/turn") return null;
  const route = `${method.toUpperCase()} ${pathname}`;
  try {
    switch (route) {
      case "POST /api/companion/undo": {
        if (typeof body.id !== "string" || !body.id) return { status: 400, body: { error: "id is required" } };
        return { status: 200, body: await c.undo(body.id) };
      }
      case "POST /api/companion/draft/apply":
      case "POST /api/companion/draft/discard": {
        if (typeof body.id !== "string" || !body.id) return { status: 400, body: { error: "id is required" } };
        return { status: 200, body: route.endsWith("apply") ? await c.applyDraft(body.id) : await c.discardDraft(body.id) };
      }
      case "POST /api/companion/confirm/apply":
      case "POST /api/companion/confirm/discard": {
        if (typeof body.id !== "string" || !body.id) return { status: 400, body: { error: "id is required" } };
        return { status: 200, body: route.endsWith("apply") ? await c.confirmNote(body.id) : await c.discardConfirm(body.id) };
      }
      case "POST /api/companion/point/dismiss": {
        const kind = body.kind as RowKind;
        if (!KINDS.includes(kind) || !Number.isInteger(body.id)) return { status: 400, body: { error: "kind and id are required" } };
        return { status: 200, body: { ok: await c.dismissPoint({ kind, id: body.id as number }) } };
      }
      case "POST /api/companion/fast": {
        const f = parseFast(body);
        if (!f) return { status: 400, body: { error: "kind, note, matched and ms are required, and his message unless it's an undo" } };
        return { status: 200, body: await c.recordFast(f) };
      }
      case "GET /api/companion/status":
        return { status: 200, body: { ok: true, actions: !!c.journal, conversation: c.conversationFor() } };
      default:
        return { status: 404, body: { error: `no companion route ${route}` } };
    }
  } catch (e) {
    return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
  }
}
