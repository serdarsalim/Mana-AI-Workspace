// His notes beyond the one he has open, as Mana, the companion, reaches them:
//
//   find     he asks it to open a note by what it's about. The model writes
//            [[note: open | words]]; the server searches his notes and opens
//            the one that fits, or shows him the few that do. The model
//            never sees the list, so it can't claim a note it didn't find
//   publish  [[note: publish]] and [[note: unpublish]], for the note he has
//            open (or the one this turn opened). Going public can't be taken
//            back (RSS readers keep it), so a marker only puts a confirm in
//            the bubble. Nothing reaches the blog until he taps it, and a
//            typed yes doesn't count
//
// His words gate each marker, like the room's other rules (companion-text.ts):
// an open he didn't ask for doesn't switch his pane, and a publish he didn't
// ask for isn't even offered.
import { createHash } from "node:crypto";
import type { NoteFiles } from "./companion-docs";
import type { ConfirmNote, NoteHit } from "./companion-types";

/** His blog, for one note at a time. In Mana: notes-blog.ts, the same calls as the notes pane's buttons. */
export interface NotesBlog {
  state(file: string): Promise<BlogState>;
  /** Publishes the note as it reads on disk now, or updates the live post. */
  publish(file: string): Promise<{ url?: string | null }>;
  unpublish(file: string): Promise<void>;
}

export interface BlogState {
  /** The blog connection is set up. */
  connected: boolean;
  /** It's live on the blog now. */
  published: boolean;
  url: string | null;
  /** The note has words the blog doesn't have yet, or it was never sent. */
  changed: boolean;
}

// ── find ─────────────────────────────────────────────────────────────────────

/** Case, accents and the Turkish dotless i don't matter: "Süleymaniye" is "suleymaniye". */
export const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replace(/ı/g, "i");

// "My post about Innsbruck" is "innsbruck": words that join, and words that
// name the kind of thing rather than which one. A kind word still counts when
// it's all he said ("the blog post").
const JOINING = new Set(["a", "an", "the", "my", "his", "your", "our", "about", "on", "of", "in", "at", "to", "for", "and", "or", "with", "from", "that", "this", "one", "where", "which", "i", "me", "it", "open", "find", "show"]);
const KIND = new Set(["post", "posts", "note", "notes", "blog", "article", "articles", "essay", "draft", "drafts", "piece"]);

const wordsOf = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The words to look for: the distinctive ones, at most eight. */
export function queryTerms(query: string): string[] {
  const all = wordsOf(query).filter(t => (t.length > 1 || /\d/.test(t)) && !JOINING.has(t));
  const kept = all.filter(t => !KIND.has(t));
  return [...new Set(kept.length ? kept : all)].slice(0, 8);
}

/** A note's title: its first line of text, without the #. */
export function titleLine(file: string, content: string): string {
  return content.split("\n").map(l => l.replace(/^#+\s*/, "").trim()).find(Boolean) ?? file.replace(/\.md$/, "");
}

export interface NoteText { file: string; content: string }
export interface Found {
  hits: NoteHit[];
  /** None has all the words; these have some. */
  partial: boolean;
  /** The one to open without asking: the only match, or the only one whose title has every word. */
  sure: NoteHit | null;
}

const MAX_HITS = 5;

/** His notes against his words. A word counts at the start of a word in the
 * note, so "mosque" finds "mosques" and "rope" doesn't find "Europe". Notes
 * with every word come first, title matches before body matches; when none
 * has them all, the ones with the most. */
export function rankNotes(notes: NoteText[], query: string): Found {
  const terms = queryTerms(query);
  if (!terms.length) return { hits: [], partial: false, sure: null };
  const has = (words: string[], t: string) => words.some(w => w.startsWith(t));
  const scored = notes.map(n => {
    const title = titleLine(n.file, n.content);
    const head = [...wordsOf(title), ...wordsOf(n.file.replace(/\.md$/, ""))];
    const body = wordsOf(n.content);
    const inTitle = terms.filter(t => has(head, t)).length;
    const matched = terms.filter(t => has(head, t) || has(body, t)).length;
    return { hit: { file: n.file, title: title.length > 80 ? `${title.slice(0, 79)}…` : title }, inTitle, matched };
  }).filter(s => s.matched > 0);
  const full = scored.filter(s => s.matched === terms.length);
  const pool = (full.length ? full : scored).sort((a, b) => b.inTitle - a.inTitle || b.matched - a.matched || a.hit.title.localeCompare(b.hit.title));
  const titled = full.filter(s => s.inTitle === terms.length);
  const sure = full.length === 1 ? full[0]!.hit : titled.length === 1 ? titled[0]!.hit : null;
  return { hits: pool.slice(0, MAX_HITS).map(s => s.hit), partial: !full.length, sure };
}

// ── the markers ──────────────────────────────────────────────────────────────

export type NoteOp = { verb: "open"; query: string } | { verb: "publish" | "unpublish" };

/** [[note: open | Innsbruck]], [[note: publish]], [[note: unpublish]]. */
export function parseNoteOp(body: string): NoteOp | null {
  const m = /^(open|find|search|publish|unpublish)\b\s*\|?\s*(.*)$/is.exec(body.trim());
  if (!m) return null;
  const verb = m[1]!.toLowerCase();
  if (verb === "publish" || verb === "unpublish") return m[2]!.trim() ? null : { verb };
  const query = m[2]!.replace(/^["'“]+|["'”]+$/g, "").trim().slice(0, 200);
  return query ? { verb: "open", query } : null;
}

// He wants a note in front of him.
const OPEN = /\b(open|find|search|show|pull (?:it |that |up)|bring (?:it |that )?up|go to|switch to|look (?:up|for)|where(?:'s| is| are| did)|take me|get me|jump to|load)\b/i;
export const asksOpen = (message: string) => OPEN.test(message);

// He wants it on his blog, or off it. "unpublish" isn't "publish": no word boundary inside it.
const PUBLISH = /\b(publish|re-?publish|put (?:it|this|that) (?:up|out|live|online|on (?:the |my )?blog)|go(?:es)? live|make (?:it|this|that) live|push (?:it|this|that) (?:live|out)|post (?:it|this|that)(?: (?:on|to) (?:the |my )?blog)?|update (?:the |my )?(?:blog|live) (?:post|version)|update (?:the |my )?post)\b/i;
const UNPUBLISH = /\b(unpublish|un-publish|take (?:it|this|that) (?:down|offline|off(?: (?:the |my )?blog)?)|pull (?:it|this|that) (?:down|off)|remove (?:it|this|that) from (?:the |my )?blog|hide (?:it|this|that) from (?:the |my )?blog)\b/i;
const NOT = /\b(don'?t|do not|never|not yet|no need to|hold off)\b[^.?!]{0,30}\b(publish|post|put|go live|take|pull|unpublish)/i;
export const asksPublish = (message: string) => PUBLISH.test(message) && !NOT.test(message);
export const asksUnpublish = (message: string) => UNPUBLISH.test(message) && !NOT.test(message);

/** His message is about his notes or his blog: the note actions ride along off the notes pane too. */
export const aboutNotes = (message: string) => /\b(notes?|posts?|blog|articles?|essays?|publish|unpublish|wrote|writing)\b/i.test(message);

/** How to open, publish and unpublish his notes, for a turn on the notes pane or about his notes. */
export const NOTE_ACTIONS = [
  "<note-actions note=\"What you can do with his notes, only when he asks you to.\">",
  "- To open one of his notes: [[note: open | words]], with two or three distinctive words from its title or what it's about (\"Innsbruck\", \"rope runs out\"), never just \"post\" or \"note\". The app searches his notes and opens the one that fits, or shows him the few that do. You don't see his list of notes, so don't name one as if you'd found it.",
  "- To publish the note he has open to his blog: [[note: publish]]. To take it off his blog: [[note: unpublish]]. For a note that isn't open, open it first: [[note: open | words]] [[note: publish]]. The app asks him to confirm with a button and nothing goes public until he taps it, so don't say it's live or done.",
  "- Markers go at the very start of your reply, and they're usually the whole reply.",
  "</note-actions>",
].join("\n");

// ── the confirm ──────────────────────────────────────────────────────────────

export interface PendingConfirm { confirm: ConfirmNote; conversation: string; at: number; /** Stored turns once its exchange is in: a typed yes right after it gets told to tap. */ turns: number }

/** How long a publish waits for his tap. */
export const CONFIRM_TTL_MS = 15 * 60_000;

/** Finds his notes and holds a publish until he taps it. */
export class NoteDesk {
  private pending = new Map<string, PendingConfirm>();
  private latest = new Map<string, string>();

  constructor(readonly notes: NoteFiles, readonly blog: NotesBlog | null, private now: () => number = Date.now) {}

  /** His notes against his words. Without a list of notes, nothing is found. */
  async find(query: string): Promise<Found> {
    if (!this.notes.list) return { hits: [], partial: false, sure: null };
    const files = await this.notes.list().catch(() => [] as string[]);
    const texts: NoteText[] = [];
    for (const file of files) {
      const content = await this.notes.read(file).catch(() => null);
      if (content !== null) texts.push({ file, content });
    }
    return rankNotes(texts, query);
  }

  /** A publish or unpublish for him to confirm, or why there's nothing to confirm. */
  async offer(kind: ConfirmNote["kind"], file: string, c: { conversation: string; turns: number }): Promise<{ ok: true; confirm: ConfirmNote } | { ok: false; reason: string }> {
    if (!this.blog) return { ok: false, reason: "I can't reach your blog from here." };
    const content = await this.notes.read(file).catch(() => null);
    if (content === null) return { ok: false, reason: "I couldn't read that note." };
    const label = titleLine(file, content);
    let s: BlogState;
    try { s = await this.blog.state(file); } catch { return { ok: false, reason: "I couldn't check your blog just now." }; }
    if (!s.connected) return { ok: false, reason: "Your blog isn't connected, so I can't publish from here." };
    let text: string, button: string;
    if (kind === "unpublish") {
      if (!s.published) return { ok: false, reason: `${label} isn't live on your blog.` };
      text = "It comes off your blog. Anyone who already has it in an RSS reader keeps their copy.";
      button = "Unpublish";
    } else if (s.published) {
      if (!s.changed) return { ok: false, reason: `${label} is already live with these words.` };
      text = "Your edits replace the live post.";
      button = "Update post";
    } else {
      text = "It goes live on your blog and its RSS feed within a minute.";
      button = "Publish";
    }
    const at = this.now();
    const id = createHash("sha256").update(`${at}␟${c.conversation}␟${kind}␟${file}␟${Math.random()}`).digest("hex").slice(0, 16);
    const confirm: ConfirmNote = { id, kind, label: label.length > 60 ? `${label.slice(0, 59)}…` : label, text, button, noteFile: file };
    const prev = this.latest.get(c.conversation);
    if (prev) this.pending.delete(prev);
    this.pending.set(id, { confirm, conversation: c.conversation, at, turns: c.turns });
    this.latest.set(c.conversation, id);
    return { ok: true, confirm };
  }

  /** The confirm a typed yes would be answering: the latest, shown in the last exchange. */
  awaiting(conversation: string, storedTurns: number): PendingConfirm | null {
    const p = this.pending.get(this.latest.get(conversation) ?? "");
    return p && p.turns === storedTurns && this.now() - p.at <= CONFIRM_TTL_MS ? p : null;
  }

  /** He tapped the button: the confirm, once, while it's fresh. */
  take(id: string): { pending: PendingConfirm } | { error: string } {
    const p = this.pending.get(id);
    if (!p) return { error: "I don't have that any more" };
    this.forget(id, p);
    if (this.now() - p.at > CONFIRM_TTL_MS) return { error: "that was a while ago. Ask me again" };
    return { pending: p };
  }

  /** He said not now. */
  drop(id: string): PendingConfirm | null {
    const p = this.pending.get(id) ?? null;
    if (p) this.forget(id, p);
    return p;
  }

  private forget(id: string, p: PendingConfirm): void {
    this.pending.delete(id);
    if (this.latest.get(p.conversation) === id) this.latest.delete(p.conversation);
  }
}
