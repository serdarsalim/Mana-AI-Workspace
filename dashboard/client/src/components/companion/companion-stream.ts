// The client side of POST /api/companion/turn: a fetch that streams SSE
// frames (EventSource is GET-only), the same way api/sse.ts reads /api/chat.

export type RowRef = { kind: "goal" | "kr" | "commitment" | "idea"; id: number };
export interface ActionNote {
  id: string; ok: boolean; note: string; undoable: boolean; refs: RowRef[];
  /** It changed this note (its file under Notes/). */
  noteFile?: string;
  noteChange?: { kind: "create" | "update" | "rename" | "delete" | "restore"; from?: string; to?: string };
  shopping?: { list: "grocery" | "buy"; sort?: "az" | "type" | "manual"; expiry?: boolean; bought?: boolean };
  /** Open this note (its file under Notes/) in the notes pane. */
  openNote?: string;
  /** Where it landed, as a link: the post on his blog. */
  url?: string;
}
/** A drafted change to one of the Workshop's agent docs, waiting for his yes. */
export interface DiffLine { kind: "same" | "del" | "add" | "gap"; text: string }
export interface DraftNote {
  id: string; label: string; lines: DiffLine[];
  /** A change to this note (its file under Notes/). */
  noteFile?: string;
}
/** Notes that fit what he asked to open, for him to pick from. */
export interface NoteHit { file: string; title: string }
export interface NoteChoices { query: string; hits: NoteHit[]; /** None has all his words. */ partial: boolean }
/** A publish or unpublish waiting for his tap. */
export interface ConfirmNote { id: string; kind: "publish" | "unpublish"; label: string; text: string; button: string; noteFile: string }
/** Something on his screen he showed it: the row's data-row-key when there is one, and its visible text. */
export interface ScreenTouch { key: string | null; text: string; thread?: number }
export interface ViewState {
  pane: string; shoppingList?: "grocery" | "buy"; tab?: "week" | "ideas" | "goals" | null; week?: string | null; summary?: string | null;
  /** The note open in the notes pane, by its file under Notes/; the server reads it whole. */
  note?: string | null;
  /** The row or text he dragged it onto. */
  focus?: ScreenTouch | null;
  /** Text he highlighted just before he wrote; sent once. */
  highlight?: ScreenTouch | null;
  /** The row he last clicked, in the last two minutes. */
  touched?: ScreenTouch | null;
}

/** What the owl can do when he asks it to (MOVES in the server's companion-types). */
export const OWL_MOVES = ["hop", "nod", "tilt", "squint", "ruffle", "happy", "surprised", "sleepy", "proud", "confused", "sad", "fly", "come"] as const;
export type OwlMove = typeof OWL_MOVES[number];
/** The faces a reply can carry (MOODS in the server's companion-types). Calm shows nothing. */
export const OWL_MOODS = ["happy", "calm", "surprised", "sleepy", "proud", "confused", "sad"] as const;
export type OwlMood = typeof OWL_MOODS[number];

export type TurnEvent =
  | { type: "text"; text: string }
  | { type: "action"; action: ActionNote }
  | { type: "draft"; draft: DraftNote }
  | { type: "notes"; found: NoteChoices }
  | { type: "confirm"; confirm: ConfirmNote }
  | { type: "point"; ref: RowRef; title: string }
  /** The reply's mood, for the owl's face. Most replies have none. */
  | { type: "mood"; mood: OwlMood }
  /** Something he asked the owl to do. */
  | { type: "move"; move: OwlMove }
  | { type: "notice"; text: string }
  | { type: "error"; error: string }
  | { type: "done"; firstTokenMs: number | null; ms: number };

export const UNREACHABLE = "Can't reach Mana right now.";

export function parseFrame(raw: string): TurnEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  let d: Record<string, unknown>;
  try { d = JSON.parse(data.join("\n")) as Record<string, unknown>; } catch { return null; }
  switch (event) {
    case "text": return { type: "text", text: String(d.text ?? "") };
    case "action": return { type: "action", action: d as unknown as ActionNote };
    case "draft": return typeof d.id === "string" && Array.isArray(d.lines) ? { type: "draft", draft: d as unknown as DraftNote } : null;
    case "notes": return typeof d.query === "string" && Array.isArray(d.hits) && d.hits.length ? { type: "notes", found: d as unknown as NoteChoices } : null;
    case "confirm": return typeof d.id === "string" && typeof d.noteFile === "string" && (d.kind === "publish" || d.kind === "unpublish") ? { type: "confirm", confirm: d as unknown as ConfirmNote } : null;
    case "point": return d.ref ? { type: "point", ref: d.ref as RowRef, title: String(d.title ?? "") } : null;
    case "mood": return (OWL_MOODS as readonly unknown[]).includes(d.mood) ? { type: "mood", mood: d.mood as OwlMood } : null;
    case "move": return (OWL_MOVES as readonly unknown[]).includes(d.move) ? { type: "move", move: d.move as OwlMove } : null;
    case "notice": return { type: "notice", text: String(d.text ?? "") };
    case "error": return { type: "error", error: String(d.error ?? UNREACHABLE) };
    case "done": return { type: "done", firstTokenMs: typeof d.firstTokenMs === "number" ? d.firstTokenMs : null, ms: Number(d.ms) || 0 };
    default: return null;
  }
}

/** One turn. A network failure or an HTTP error becomes one error event, never a throw. */
export async function* streamTurn(body: { message: string; view: ViewState | null }, signal?: AbortSignal): AsyncGenerator<TurnEvent> {
  let res: Response;
  try {
    res = await fetch("/api/companion/turn", { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify(body), signal });
  } catch {
    if (!signal?.aborted) yield { type: "error", error: UNREACHABLE };
    return;
  }
  if (!res.ok || !res.body) { yield { type: "error", error: UNREACHABLE }; return; }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (let sep; (sep = buf.indexOf("\n\n")) !== -1; ) {
        const ev = parseFrame(buf.slice(0, sep));
        buf = buf.slice(sep + 2);
        if (ev) yield ev;
      }
    }
  } catch {
    if (!signal?.aborted) yield { type: "error", error: UNREACHABLE };
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}

export async function postJson<T>(url: string, body: unknown): Promise<T | null> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch { return null; }
}
