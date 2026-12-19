// Publisher editor: one draft, its LinkedIn preview, and the live checks.
//
// Left: the text, alternate hooks, the checks (shared with the server, so
// they match the eval), the proof the post stands on, and the parent's image
// block. Right (or below on a narrow pane): the LinkedIn card, cut where
// LinkedIn cuts it.
//
// Autosave: an edit saves 1.5 seconds after the typing stops, one request at
// a time. Each edit bumps `editSeq`; a save only clears `dirty` when nothing
// was typed after it started, so keystrokes made during the request are
// never marked clean. flush() saves now and waits; the parent awaits it on
// Back, and the editor flushes on its own when it's removed or the app goes
// to the background. A new post is created on its first save.
//
// The parent re-passes `.draft` on its poll and when chat changes a post. A
// copy the editor saved over is ignored (it can arrive late); a copy changed
// elsewhere (chat's edits and improve-draft) is taken when nothing local is
// unsaved, with Undo back to what was on screen.
//
// Fix it (under the text): Mana edits the saved text with the playbook and
// his voice, adds no facts, and may ask up to three questions. The result
// replaces the text like an edit (autosaved), with what changed and Undo
// until he types again. Answers to the questions go into another pass.
//
// Events: `changed` (created, or acted on: the parent refreshes), `close`,
// `opened` {id} (a new post got its id), `force-close` (leave without the
// unsaved edits, after a failed save).

import { html, nothing, render, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/date-picker";
import type { ManaDatePicker } from "@/components/ui/date-picker";
import { lintDraft, publishBlockers, HARD_MAX, COMMENT_MAX, type DraftCheck } from "@shared/lib/publisher-lint";
import "./linkedin-preview";
import { toast, confirmDialog, shortWhen } from "./publisher-ui";
import { findPublisherReference } from "@/lib/publisher-references";

type Pillar = "proof" | "teach" | "take" | "story";
export interface EditorDraft {
  id: number;
  vertical_id: number | null;
  pillar: Pillar;
  format: string | null;
  body: string;
  status: "draft" | "approved" | "posting" | "posted" | "discarded";
  hooks: string | null;
  image_url: string | null;
  proof_ids: string | null;
  claim_check: string | null;
  scheduled_at: number | null;
  first_comment: string | null;
  source_note?: string | null; // the title: what the post is about
  questions?: string | null; // JSON string[]: what Mana asked him for instead of inventing it
}
interface FixAnswer { body: string; reply?: string; image?: string; changes: string[]; questions: string[]; hooks: string[]; format: Pillar; warnings: string[] }
interface Proof { id: number; vertical_id: number | null; kind: string; title: string; detail: string | null; quote: string | null; status: string }
interface TopicRef { id: number; name: string }

// The post's shape. Mana sets it (the writer, or Fix it reading his draft) and
// Results learn from it; there's no picker since 2026-10-20.
export const PILLAR_LABEL: Record<Pillar, string> = { proof: "Case study", teach: "How-to", take: "Opinion", story: "Story" };

const parseJson = <T>(raw: string | null, fallback: T): T => {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};

const AUTOSAVE_MS = 1500;

/** The editable fields as one comparable string. */
const snapshot = (body: string, pillar: string, proofIds: number[], hooks: string[], firstComment: string, questions: string[], title: string) =>
  JSON.stringify([body.trim(), pillar, [...proofIds].sort((a, b) => a - b), hooks, firstComment.trim(), questions, title.trim()]);

@customElement("publisher-editor")
export class PublisherEditor extends TailwindElement {
  @property({ attribute: false }) draft: EditorDraft | null = null; // null = a new post
  @property({ attribute: false }) topics: TopicRef[] = [];
  @property({ attribute: false }) defaultTopicId: number | null = null;
  @property({ type: Boolean }) linkedinConnected = false; // posts go straight to LinkedIn
  @property({ type: Boolean }) webhookConfigured = false; // fallback: posts go through n8n (text only)
  @property({ type: Boolean }) twoCol = true;
  @property({ attribute: false }) defaultScheduleAt: number | null = null; // the topic's next free slot (unix seconds)
  @property({ attribute: false }) renderImage?: (d: EditorDraft) => unknown;
  @property({ type: Boolean }) aiWriting = false; // New post: Mana is writing the draft asked for here
  @property({ type: Boolean }) improving = false; // an Improve it pass is running on this post (chat's, or this editor's)
  @property() aiError = ""; // why the last draft Mana wrote didn't come back
  @property() backLabel = "Drafts"; // the stage Back returns to
  @property() authorName: string | null = null; // his name on LinkedIn, for the preview

  @state() private body = "";
  @state() private pillar: Pillar = "story";
  @state() private aiAngle = ""; // the title: what it's about; Mana writes from it, and it stays editable
  @state() private startedNew = false; // opened as a new post: the subject box stays until he leaves, even after the first save
  @state() private commentOpen = false; // the first comment field, opened by its button
  @state() private verticalId: number | null = null;
  @state() private proofIds: number[] = [];
  @state() private hooks: string[] = []; // alternate opening lines; a swap saves like any edit
  @state() private firstComment = ""; // posted as a comment right after the post
  @state() private questions: string[] = []; // specifics Mana asked for; answers feed Fix it
  @state() private answers: Record<number, string> = {};
  @state() private fixing = false;
  @state() private fixResult: { reply: string; changes: string[]; warnings: string[] } | null = null; // the last Fix it, until he types
  @state() private dirty = false;
  @state() private saveState: "idle" | "saving" | "error" = "idle";
  @state() private posting = false; // Post now: waiting for LinkedIn's answer
  @state() private proofs: Proof[] = [];
  @state() private mode: "mobile" | "desktop" = "desktop"; // he writes on desktop (2026-12-06)
  @state() private postMenu = false;
  @state() private scheduleAt = ""; // datetime-local value
  @state() private copiedFor: number | null = null; // copied for posting by hand: offer "I posted it"
  @state() private leaveBlocked = false; // Back hit a failed save: offer to leave without it
  private loadedFor: number | "new" | null = null;
  private draftId: number | null = null; // this post's id; set by the first save of a new post
  private editSeq = 0; // bumps on every local edit
  private inflight: Promise<boolean> | null = null;
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private synced = ""; // snapshot of what the server has, as far as this editor knows
  private superseded = new Set<string>(); // snapshots this editor saved over: stale copies to ignore
  private beforeFix: { body: string; hooks: string[]; pillar: Pillar; questions: string[] } | null = null; // Undo for the last Fix it

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadProofs();
    document.addEventListener("visibilitychange", this.onVisibility);
    document.addEventListener("publisher-reference", this.onPublisherReference as EventListener);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeMenu();
    document.removeEventListener("visibilitychange", this.onVisibility);
    document.removeEventListener("publisher-reference", this.onPublisherReference as EventListener);
    // Navigating away mid-edit still saves (the request outlives the element).
    if (this.dirty) void this.flush();
  }

  private onVisibility = (): void => {
    if (document.visibilityState === "hidden" && this.dirty) void this.flush();
  };

  private onPublisherReference = (event: Event): void => {
    const text = (event as CustomEvent<{ text?: string }>).detail?.text;
    if (!text) return;
    const match = findPublisherReference(this.body, text);
    const field = this.renderRoot.querySelector<HTMLTextAreaElement>("textarea[data-draft-body]");
    if (!match || !field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(match.start, match.end, "forward");
    this.scrollReferenceIntoView(field, match.start);
  };

  private scrollReferenceIntoView(field: HTMLTextAreaElement, start: number): void {
    const style = getComputedStyle(field);
    const mirror = document.createElement("div");
    mirror.style.cssText = [
      "position:fixed", "left:-10000px", "top:0", "visibility:hidden", "pointer-events:none",
      `box-sizing:${style.boxSizing}`, `width:${field.getBoundingClientRect().width}px`,
      `padding:${style.padding}`, `border:${style.border}`, `font:${style.font}`,
      `letter-spacing:${style.letterSpacing}`, `line-height:${style.lineHeight}`,
      "white-space:pre-wrap", "overflow-wrap:break-word", "word-break:break-word",
    ].join(";");
    mirror.append(document.createTextNode(field.value.slice(0, start)));
    const marker = document.createElement("span");
    marker.textContent = "\u200b";
    mirror.append(marker);
    document.body.append(mirror);
    const offset = marker.offsetTop;
    mirror.remove();

    let scroller: HTMLElement | null = field.parentElement;
    while (scroller) {
      const overflow = getComputedStyle(scroller).overflowY;
      if ((overflow === "auto" || overflow === "scroll") && scroller.scrollHeight > scroller.clientHeight) break;
      scroller = scroller.parentElement;
    }
    if (!scroller) {
      field.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const fieldTop = field.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top: Math.max(0, fieldTop + offset - scroller.clientHeight * 0.32), behavior: "smooth" });
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (!changed.has("draft")) return;
    const d = this.draft;
    const key = d?.id ?? this.draftId ?? "new";
    if (key !== this.loadedFor) {
      // A different post: start from the server's copy. A new post's first save changes the key; it is still the new post.
      if (key === "new") this.startedNew = true;
      else if (this.loadedFor !== "new") this.startedNew = false;
      this.loadedFor = key;
      this.draftId = d?.id ?? null;
      this.body = d?.body ?? "";
      this.pillar = d?.pillar ?? "story";
      this.aiAngle = d?.source_note ?? "";
      this.commentOpen = false;
      this.verticalId = d?.vertical_id ?? this.defaultTopicId ?? this.topics[0]?.id ?? null;
      this.proofIds = parseJson<number[]>(d?.proof_ids ?? null, []);
      this.hooks = parseJson<string[]>(d?.hooks ?? null, []);
      this.firstComment = d?.first_comment ?? "";
      this.questions = parseJson<string[]>(d?.questions ?? null, []);
      this.answers = {};
      this.fixResult = null;
      this.beforeFix = null;
      this.dirty = false;
      this.saveState = "idle";
      this.leaveBlocked = false;
      this.superseded.clear();
      this.synced = d ? snapshot(d.body, d.pillar, this.proofIds, this.hooks, this.firstComment, this.questions, this.aiAngle) : "";
      return;
    }
    if (!d) return;
    // The same post, re-passed by the parent.
    const proofIds = parseJson<number[]>(d.proof_ids, []);
    const hooks = parseJson<string[]>(d.hooks, []);
    const questions = parseJson<string[]>(d.questions ?? null, []);
    const server = snapshot(d.body, d.pillar, proofIds, hooks, d.first_comment ?? "", questions, d.source_note ?? "");
    // Ours, or an older copy we've since saved over (a poll can land late).
    if (server === this.synced || this.superseded.has(server)) return;
    // Local edits win; they save over it. So does a Fix it on its way back.
    if (this.dirty || this.inflight || this.fixing) return;
    // Changed elsewhere, e.g. chat's set-draft or improve-draft: take it, with Undo
    // back to what was on screen when the text changed.
    if (d.body !== this.body) {
      this.beforeFix = { body: this.body, hooks: this.hooks, pillar: this.pillar, questions: this.questions };
      this.fixResult = { reply: "Changed from chat.", changes: [], warnings: [] };
    }
    this.aiAngle = d.source_note ?? "";
    this.body = d.body;
    this.pillar = d.pillar;
    this.proofIds = proofIds;
    this.hooks = hooks;
    this.firstComment = d.first_comment ?? "";
    this.questions = questions;
    this.synced = server;
  }

  private async loadProofs(): Promise<void> {
    try {
      const r = await fetch("/api/publisher/proofs");
      if (r.ok) this.proofs = ((await r.json()) as { proofs: Proof[] }).proofs.filter((p) => p.status === "active");
    } catch {}
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private get linkedProofs(): Proof[] {
    return this.proofs.filter((p) => this.proofIds.includes(p.id));
  }

  private get checks(): DraftCheck[] {
    return lintDraft({ body: this.body, proofs: this.linkedProofs, firstComment: this.firstComment,
      hasImage: this.draftId != null ? !!this.draft?.image_url : undefined });
  }

  /** Any local change: mark it and (re)start the autosave timer. */
  private touched(): void {
    this.editSeq++;
    this.dirty = true;
    this.leaveBlocked = false;
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => { this.autosaveTimer = null; void this.autosave(); }, AUTOSAVE_MS);
  }

  private async autosave(): Promise<void> {
    const had = this.draftId != null && this.dirty;
    if ((await this.flush()) && had && !this.dirty) toast(this, "Saved");
  }

  private edit(body: string): void {
    this.body = body;
    // His typing is the newest version: the last Fix it's notes and Undo no longer apply.
    this.fixResult = null;
    this.beforeFix = null;
    this.touched();
  }

  /** Fix it: saves, asks the server for Mana's edit, and swaps it in like an
   * edit. `answers` are his replies to Mana's questions, worked into the pass. */
  private async fix(answers: Array<{ question: string; answer: string }> = []): Promise<void> {
    if (this.fixing || !this.body.trim()) return;
    if (!(await this.flush()) || this.draftId == null) {
      toast(this, "Couldn't save the post first. Try again.", { tone: "error" });
      return;
    }
    const id = this.draftId;
    const sent = this.body;
    this.fixing = true;
    try {
      const r = await this.patch(id, { action: "fix", ...(answers.length ? { answers } : {}) });
      const data = (await r.json().catch(() => ({}))) as Partial<FixAnswer> & { error?: string };
      if (!r.ok || typeof data.body !== "string") {
        toast(this, data.error || "Mana's rewrite didn't come back. Try again.", { tone: "error" });
        return;
      }
      if (this.draftId !== id || this.body !== sent) return; // another post, or the text moved on
      this.beforeFix = { body: this.body, hooks: this.hooks, pillar: this.pillar, questions: this.questions };
      this.body = data.body;
      this.hooks = data.hooks ?? [];
      // Results keep the format a post went out with; anything still a draft takes the editor's read.
      if (data.format && (!this.draft || this.draft.status === "draft" || this.draft.status === "approved")) this.pillar = data.format;
      this.questions = data.questions ?? [];
      this.answers = {};
      this.fixResult = { reply: data.reply ?? "", changes: data.changes ?? [], warnings: data.warnings ?? [] };
      this.touched();
      // Save Mana's version before the image starts: the server draws it from the saved post, and
      // asking first drew it from his notes.
      if (await this.flush()) this.emit("improved", { id, image: data.image ?? "" });
    } catch {
      toast(this, "No answer from the cockpit. Try again.", { tone: "error" });
    } finally {
      this.fixing = false;
    }
  }

  private undoFix(): void {
    const b = this.beforeFix;
    if (!b) return;
    this.body = b.body;
    this.hooks = b.hooks;
    this.pillar = b.pillar;
    this.questions = b.questions;
    this.beforeFix = null;
    this.fixResult = null;
    this.touched();
    toast(this, "Back to the version before Fix it");
  }

  private addAnswers(): void {
    const answers = this.questions
      .map((question, i) => ({ question, answer: (this.answers[i] ?? "").trim() }))
      .filter((a) => a.answer);
    if (answers.length) void this.fix(answers);
  }

  private dismissQuestions(): void {
    this.questions = [];
    this.answers = {};
    this.touched();
  }

  private swapHook(hook: string): void {
    const lines = this.body.split("\n");
    const i = lines.findIndex((l) => l.trim());
    const old = i >= 0 ? lines[i]! : "";
    if (i >= 0) lines[i] = hook; else lines.unshift(hook);
    this.body = lines.join("\n");
    // The replaced hook becomes an option, so the swap is reversible.
    const rest = this.hooks.filter((h) => h !== hook);
    this.hooks = old.trim() ? [old, ...rest].slice(0, 3) : rest;
    this.touched();
  }

  /** Saves any unsaved edits now and waits for the server. True when it has
   * everything (or there's nothing to save yet), false when a save failed. */
  async flush(): Promise<boolean> {
    if (this.autosaveTimer) { clearTimeout(this.autosaveTimer); this.autosaveTimer = null; }
    while (this.inflight) await this.inflight;
    if (!this.dirty) return true;
    this.inflight = this.saveOnce();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private async saveOnce(): Promise<boolean> {
    const seq = this.editSeq;
    const body = this.body.trim();
    // An empty post isn't saved: a new one doesn't exist yet, an existing one keeps its last text.
    if (!body || this.verticalId == null) return true;
    const sent = snapshot(body, this.pillar, this.proofIds, this.hooks, this.firstComment, this.questions, this.aiAngle);
    const fields = { body, source_note: this.aiAngle.trim() || null, pillar: this.pillar, proof_ids: this.proofIds, hooks: this.hooks, first_comment: this.firstComment.trim(), questions: this.questions };
    this.saveState = "saving";
    try {
      const created = this.draftId == null;
      const r = created
        ? await fetch("/api/publisher/draft", {
            method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
            body: JSON.stringify({ verticalId: this.verticalId, ...fields }),
          })
        : await fetch(`/api/publisher/drafts/${this.draftId}`, {
            method: "PATCH", headers: { "content-type": "application/json" }, keepalive: true,
            body: JSON.stringify(fields),
          });
      if (!r.ok) throw new Error(String(r.status));
      if (created) {
        const { id } = (await r.json()) as { id: number };
        this.draftId = id;
        this.loadedFor = id;
      }
      if (this.synced && this.synced !== sent) this.superseded.add(this.synced);
      this.synced = sent;
      // Only clean if nothing was typed while the request was out.
      if (this.editSeq === seq) this.dirty = false;
      this.saveState = "idle";
      if (created) {
        this.emit("opened", { id: this.draftId });
        this.emit("changed");
      }
      return true;
    } catch {
      this.saveState = "error";
      return false;
    }
  }

  /** The parent's Back: true when it may close. A failed save keeps the editor
   * open once, with Retry and "Leave without saving" in the header. */
  async beforeClose(): Promise<boolean> {
    if (await this.flush()) return true;
    if (this.leaveBlocked) return true;
    this.leaveBlocked = true;
    return false;
  }

  /** The server's publish gate, run here on the same inputs: what stops this post from going out. */
  private get blockers(): string[] {
    return publishBlockers(this.body, this.firstComment);
  }

  private patch(id: number, body: Record<string, unknown>): Promise<Response> {
    return fetch(`/api/publisher/drafts/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  private async act(action: "publish" | "schedule" | "unschedule" | "discard" | "reopen" | "mark-posted", at?: number): Promise<void> {
    this.postMenu = false; // before any dialog, so the menu's Escape handler is gone
    const blockers = this.blockers;
    if (action === "publish") {
      if (blockers.length) {
        await confirmDialog(this, { title: "This post can't go out yet", body: "Fix these first:", items: blockers });
        return;
      }
      const ok = await confirmDialog(this, {
        title: this.linkedinConnected ? "Post to LinkedIn now?" : "Post through n8n now?",
        body: this.linkedinConnected ? "It goes out as soon as you confirm, with its image and first comment." : "The n8n webhook posts the text only, without the image.",
        confirm: "Post now", tone: "primary",
      });
      if (!ok) return;
    }
    if (action === "schedule" && blockers.length) {
      const ok = await confirmDialog(this, {
        title: "Some checks still fail",
        body: "It's scheduled, but it won't post until these are fixed:",
        items: blockers, confirm: "Schedule anyway", tone: "warning",
      });
      if (!ok) return;
    }
    // Whatever goes out (or gets scheduled) is what's on screen.
    if (!(await this.flush()) || this.draftId == null) {
      toast(this, "Couldn't save the post first. Try again.", { tone: "error" });
      return;
    }
    const id = this.draftId;
    const before = { status: this.draft?.status ?? "draft", scheduledAt: this.draft?.scheduled_at ?? null };
    this.postMenu = false;
    if (action === "publish") this.posting = true;
    let r: Response;
    try {
      r = await this.patch(id, { action, ...(at ? { at } : {}) });
    } catch {
      this.posting = false;
      toast(this, "No answer from the cockpit. Check Published before trying again.", { tone: "error" });
      this.emit("changed");
      return;
    }
    this.posting = false;
    const data = (await r.json().catch(() => ({}))) as { error?: string; reasons?: string[]; status?: string; commentError?: string };
    if (!r.ok) {
      if (data.reasons?.length) await confirmDialog(this, { title: data.error ?? "Not posted", items: data.reasons });
      else toast(this, data.error || "That didn't work. Try again.", { tone: "error" });
      this.emit("changed");
      return;
    }
    // The pane follows the post to its new stage; Undo puts it back where it was.
    const host = this.closest("publisher-section");
    const undo = { label: "Undo", run: () => void this.restore(host, id, before) };
    if (action === "schedule" && at) {
      toast(this, `Scheduled for ${shortWhen(at)}`, { action: undo });
      this.emit("moved", { stage: "scheduled" });
    } else if (action === "publish") {
      if (data.status === "posted") {
        toast(this, data.commentError ? "Posted. The first comment didn't go up; the notification has it." : "Posted to LinkedIn");
        this.emit("moved", { stage: "posted" });
      } else {
        toast(this, "Mana can't post it. Copy it to LinkedIn by hand, then tap I posted it.");
        this.emit("changed");
      }
    } else if (action === "discard") {
      toast(this, "Draft deleted", { action: undo });
      this.emit("moved", { stage: "draft" });
    } else if (action === "mark-posted") {
      toast(this, "Marked as posted");
      this.emit("moved", { stage: "posted" });
    } else {
      this.emit("changed"); // unschedule, reopen: stays open
    }
  }

  /** Undo for schedule and discard: back to the status (and time) it had. */
  private async restore(host: Element | null, id: number, before: { status: string; scheduledAt: number | null }): Promise<void> {
    const back = before.scheduledAt ? { action: "schedule", at: before.scheduledAt } : { action: "reopen" };
    const r = await this.patch(id, back);
    const stage = before.scheduledAt ? "scheduled" : "draft";
    const to = host ?? this;
    if (!r.ok) toast(to, ((await r.json().catch(() => ({}))) as { error?: string }).error || "Couldn't undo that.", { tone: "error" });
    to.dispatchEvent(new CustomEvent("publisher-refresh", { detail: { stage: r.ok ? stage : undefined }, bubbles: true, composed: true }));
  }

  // ── Post… menu: portaled to <body> with fixed positioning, so no scroll
  // container clips it; kept inside the pane at narrow widths; closes on an
  // outside press, Escape, or a scroll (not one inside it, or while its date
  // field has focus, since a phone keyboard scrolls the page).
  private menuHost: HTMLDivElement | null = null;
  private menuAnchor: HTMLElement | null = null;

  private openPostMenu(e: Event): void {
    this.menuAnchor = e.currentTarget as HTMLElement;
    if (!this.scheduleAt) {
      // The topic's next free slot; tomorrow 09:00 when there's none to go by.
      const slot = this.defaultScheduleAt && this.defaultScheduleAt * 1000 > Date.now() + 60_000 ? new Date(this.defaultScheduleAt * 1000) : null;
      const d = slot ?? new Date(Date.now() + 86400_000);
      if (!slot) d.setHours(9, 0, 0, 0);
      const pad = (n: number) => String(n).padStart(2, "0");
      this.scheduleAt = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    this.postMenu = !this.postMenu;
  }

  private closeMenu = (): void => { this.postMenu = false; };

  private onMenuPress = (e: PointerEvent): void => {
    const t = e.target as Node | null;
    if (t && (this.menuHost?.contains(t) || this.menuAnchor?.contains(t))) return;
    this.postMenu = false;
  };

  private onMenuKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    this.postMenu = false;
    this.menuAnchor?.focus();
  };

  private onMenuScroll = (e: Event): void => {
    const t = e.target as Node | null;
    if (t instanceof Node && this.menuHost?.contains(t)) return;
    if (this.menuHost?.contains(document.activeElement)) return;
    this.postMenu = false;
  };

  override updated(): void {
    // The post and first comment are documents, not little form fields. Let
    // the pane own scrolling while each textarea grows to show all of its
    // text. Re-run after programmatic changes too (Fix it, Undo, chat edits).
    this.renderRoot.querySelectorAll<HTMLTextAreaElement>("textarea[data-grow]").forEach((el) => this.growTextarea(el));
    if (this.postMenu) {
      if (!this.menuHost) {
        this.menuHost = document.createElement("div");
        document.body.appendChild(this.menuHost);
        document.addEventListener("pointerdown", this.onMenuPress, true);
        document.addEventListener("keydown", this.onMenuKey, true);
        window.addEventListener("scroll", this.onMenuScroll, true);
        window.addEventListener("resize", this.closeMenu);
      }
      render(this.renderPostMenu(), this.menuHost, { host: this });
      this.placeMenu();
    } else if (this.menuHost) {
      this.removeMenu();
    }
  }

  private growTextarea(el: HTMLTextAreaElement): void {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }

  private removeMenu(): void {
    document.removeEventListener("pointerdown", this.onMenuPress, true);
    document.removeEventListener("keydown", this.onMenuKey, true);
    window.removeEventListener("scroll", this.onMenuScroll, true);
    window.removeEventListener("resize", this.closeMenu);
    if (this.menuHost) { render(nothing, this.menuHost); this.menuHost.remove(); }
    this.menuHost = null;
  }

  private placeMenu(): void {
    const menu = this.menuHost?.firstElementChild as HTMLElement | null;
    if (!menu || !this.menuAnchor) return;
    const a = this.menuAnchor.getBoundingClientRect();
    const pane = this.getBoundingClientRect();
    const gap = 8;
    const minLeft = Math.max(pane.left, 0) + gap;
    const maxRight = Math.min(pane.right, window.innerWidth) - gap;
    const width = Math.max(220, Math.min(320, maxRight - minLeft));
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(minLeft, Math.min(a.right - width, maxRight - width))}px`;
    const height = menu.offsetHeight;
    const below = window.innerHeight - a.bottom - gap;
    const down = height <= below || below >= a.top - gap;
    const top = down ? a.bottom + 4 : Math.max(gap, a.top - 4 - height);
    menu.style.top = `${top}px`;
    menu.style.maxHeight = `${Math.max(160, down ? below : a.top - gap - 4)}px`;
  }

  /** Schedule, like a mail app's "schedule send": a few good times, or pick one. */
  private renderPostMenu() {
    const now = Date.now() / 1000;
    const at = this.scheduleAt ? Math.floor(new Date(this.scheduleAt).getTime() / 1000) : 0;
    const morning = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return Math.floor(d.getTime() / 1000); };
    const toMonday = ((8 - new Date().getDay()) % 7) || 7;
    const picks: Array<{ label: string; at: number }> = [];
    if (this.defaultScheduleAt && this.defaultScheduleAt > now + 60) picks.push({ label: "Next free slot", at: this.defaultScheduleAt });
    picks.push({ label: "Tomorrow morning", at: morning(1) });
    if (toMonday > 1) picks.push({ label: "Monday morning", at: morning(toMonday) });
    const seen = new Set<number>();
    const when = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return html`
      <div class="fixed z-[1000] p-1.5 rounded-xl border border-line bg-surface shadow-lg overflow-y-auto" role="dialog" aria-label="Schedule post">
        ${picks.filter((x) => !seen.has(x.at) && seen.add(x.at)).map((x) => html`
          <button type="button" class="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left hover:bg-hover" @click=${() => void this.act("schedule", x.at)}>
            <span class="flex-1 text-sm text-ink">${x.label}</span>
            <span class="text-[12px] text-muted tabular-nums">${when(x.at)}</span>
          </button>`)}
        <div class="mx-3 my-1.5 border-t border-line/60"></div>
        <div class="px-3 pt-1 pb-2 space-y-2">
          <span class="block text-[12px] text-muted">Pick a date and time</span>
          <div class="flex items-center gap-2">
            <mana-date-picker label="Post on" class="flex-1 min-w-0" field-class="w-full px-2 py-1.5 text-[13px] bg-bg border border-line rounded-lg"
              .value=${this.scheduleAt.slice(0, 10)} @change=${(e: Event) => { this.scheduleAt = `${(e.target as ManaDatePicker).value}T${this.scheduleAt.slice(11, 16) || "09:00"}`; }}></mana-date-picker>
            <input type="time" aria-label="Post at" class="w-[6.5rem] px-2 py-1.5 text-[13px] bg-bg border border-line rounded-lg text-ink"
              .value=${this.scheduleAt.slice(11, 16)} @input=${(e: Event) => { const t = (e.target as HTMLInputElement).value; if (t) this.scheduleAt = `${this.scheduleAt.slice(0, 10)}T${t}`; }} />
          </div>
          <button type="button" class="w-full py-1.5 text-[13px] rounded-lg bg-accent text-white font-medium hover:brightness-105 ${at > now ? "" : "opacity-40 pointer-events-none"}"
            @click=${() => void this.act("schedule", at)}>Schedule</button>
          ${this.linkedinConnected ? nothing : html`<p class="text-[11px] text-muted">${this.webhookConfigured ? "Goes out through n8n, text only." : "Connect LinkedIn so it goes out on its own."}</p>`}
        </div>
      </div>`;
  }

  /** Not connected: copy the text, open LinkedIn, then the button becomes "I posted it". */
  private async copyAndOpen(): Promise<void> {
    window.open("https://www.linkedin.com/feed/?shareActive=true", "_blank", "noopener");
    await this.copy();
    this.copiedFor = this.draftId;
  }

  private async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.body);
      toast(this, this.firstComment.trim() ? "Copied. The first comment is below the text." : "Copied");
    } catch {
      toast(this, "Couldn't copy. Select the text and copy it by hand.", { tone: "error" });
    }
  }

  /** Only a failed save shows here, with Retry; a good autosave is a toast. */
  private renderSaveState() {
    if (this.saveState === "error") {
      return html`<span class="inline-flex items-center gap-2 text-[11px] text-red-600">Couldn't save
        <button type="button" class="font-medium text-ink hover:underline" @click=${() => void this.flush()}>Retry</button>
        ${this.leaveBlocked ? html`<button type="button" class="text-muted hover:text-ink hover:underline" @click=${() => this.emit("force-close")}>Leave without saving</button>` : nothing}</span>`;
    }
    return nothing;
  }

  /** Approved without a time is a post Mana couldn't send: it's a draft again. */
  private get statusNow(): { status: string; scheduled: number | null } {
    const d = this.draft;
    const scheduled = d?.status === "approved" && d.scheduled_at ? d.scheduled_at : null;
    return { status: d?.status === "approved" && !scheduled ? "draft" : d?.status ?? "draft", scheduled };
  }

  private renderHeader() {
    const d = this.draft;
    const { status, scheduled } = this.statusNow;
    const pill = scheduled ? `Scheduled ${new Date(scheduled * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`
      : status === "posting" ? "Posting…" : status === "posted" ? "Published" : status === "draft" ? "Draft" : "Discarded";
    return html`
      <div class="shrink-0 px-3 pt-3">
        <div class="relative flex flex-wrap items-center gap-2 px-4 py-3 w-full mx-auto max-w-[40rem] mana-card">
          <button type="button" class="flex items-center h-7 pl-0.5 pr-1.5 -ml-1 rounded-lg text-sm text-accent hover:bg-hover"
            @click=${() => this.emit("close")}><sc-icon name="lucide-chevron-left" class="w-4 h-4"></sc-icon>${this.backLabel}</button>
          <span class="flex-1"></span>
          ${this.renderSaveState()}
          <span class="text-[11px] px-2 py-0.5 rounded-full font-medium ${scheduled || status === "posting" ? "bg-accent-soft text-accent" : "bg-line text-muted"}">${pill}</span>
        </div>
      </div>`;
  }

  /** Under the image card: what to do with the post next. */
  private renderActions() {
    const { status, scheduled } = this.statusNow;
    if (this.posting) return html`<p class="flex items-center justify-end gap-1.5 text-[12px] text-ink">
      <span class="inline-block w-3 h-3 rounded-full border-2 border-line border-t-accent animate-spin"></span>Posting…</p>`;
    if (this.draftId == null || (status !== "draft" && !scheduled)) return nothing;
    const canPost = this.linkedinConnected || this.webhookConfigured;
    const ghost = "inline-flex items-center gap-1 px-3 py-1.5 text-[13px] rounded-lg border border-line text-ink hover:bg-hover";
    const primary = "inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] rounded-lg bg-accent text-white font-medium hover:brightness-105";
    return html`
      <div class="flex flex-wrap items-center justify-end gap-2">
        ${scheduled
          ? html`<button type="button" class="text-[12px] text-muted hover:text-ink px-1 mr-auto" @click=${() => void this.act("unschedule")}>Unschedule</button>`
          : html`<button type="button" class="mr-auto px-3 py-1.5 text-[13px] rounded-lg border border-line text-muted hover:text-red-600 hover:border-red-600/60" @click=${() => void this.act("discard")}>Delete draft</button>`}
        <button type="button" class=${ghost} aria-haspopup="dialog" aria-expanded=${this.postMenu}
          @click=${(e: Event) => this.openPostMenu(e)}><sc-icon name="lucide-clock" class="w-3.5 h-3.5"></sc-icon>${scheduled ? "Reschedule" : "Schedule"}</button>
        ${canPost
          ? html`<button type="button" class=${primary} @click=${() => void this.act("publish")}><sc-icon name="lucide-send" class="w-3.5 h-3.5"></sc-icon>Post now</button>`
          : this.copiedFor === this.draftId
            ? html`<button type="button" class=${primary} @click=${() => void this.act("mark-posted")}><sc-icon name="lucide-check" class="w-3.5 h-3.5"></sc-icon>I posted it</button>`
            : html`<button type="button" class=${primary} title="Copies the text and opens LinkedIn"
                @click=${() => void this.copyAndOpen()}><sc-icon name="lucide-copy" class="w-3.5 h-3.5"></sc-icon>Copy and open LinkedIn</button>`}
      </div>`;
  }

  /** What stops this post, only when something does. The Reach checks are gone (2026-12-06: not needed). */
  private renderChecks() {
    const blockers = this.checks.filter((c) => c.level === "fail");
    if (!blockers.length) return nothing;
    return html`
      <section class="rounded-xl border border-red-500/40 bg-surface px-3 py-2.5 space-y-1.5">
        <h4 class="text-[12px] font-semibold text-red-600">Before it can go out</h4>
        ${blockers.map((c) => html`<div class="text-[12px] leading-snug">
          <p class="text-ink">${c.label}</p>
          ${c.detail ? html`<p class="text-[11px] text-muted whitespace-pre-wrap">${c.detail}</p>` : nothing}
        </div>`)}
      </section>`;
  }

  /** Under the text: an optional note and Fix it; then what the last pass
   * changed (with Undo) and Mana's questions, when there are any. */
  private renderFix() {
    const r = this.fixResult;
    return html`
      ${this.fixing || this.improving ? html`<p class="flex items-center gap-2 px-1 text-[11px] text-ink">
          <span class="inline-block w-3 h-3 rounded-full border-2 border-line border-t-accent animate-spin"></span>
          Mana is looking at strong posts on this and rewriting yours. About two minutes.</p>` : nothing}
      ${r ? html`
        <section class="rounded-xl border border-accent/40 bg-surface px-3 py-2.5 space-y-2">
          <div class="flex items-center gap-2">
            <h4 class="flex-1 flex items-center gap-1.5 text-[12px] font-semibold text-ink"><sc-icon name="lucide-sparkles" class="w-3.5 h-3.5 text-accent"></sc-icon>Mana</h4>
            <button type="button" class="text-[12px] font-medium text-accent hover:underline" @click=${() => this.undoFix()}>Undo</button>
          </div>
          ${r.reply ? html`<p class="text-[13px] text-ink leading-relaxed whitespace-pre-wrap">${r.reply}</p>` : nothing}
          ${r.changes.length ? html`<div class="space-y-0.5">
            <p class="text-[11px] font-semibold text-muted">What I changed</p>
            ${r.changes.map((c) => html`<p class="text-[12px] text-muted leading-snug">· ${c}</p>`)}
          </div>` : nothing}
          ${r.warnings.map((w) => html`<p class="text-[12px] text-amber-600 leading-snug">! ${w}</p>`)}
        </section>` : nothing}
      ${this.questions.length ? this.renderQuestions() : nothing}`;
  }

  /** Specifics only he knows. Answers go into a Fix it pass; nothing is invented without them. */
  private renderQuestions() {
    const answered = this.questions.some((_, i) => (this.answers[i] ?? "").trim());
    return html`
      <section class="rounded-xl border border-accent/40 bg-surface px-3 py-2.5 space-y-2">
        <div class="flex items-center gap-2">
          <h4 class="flex-1 text-[12px] font-semibold text-ink">Mana needs from you</h4>
          <button type="button" class="text-[11px] text-muted hover:text-ink" ?disabled=${this.fixing} @click=${() => this.dismissQuestions()}>Dismiss</button>
        </div>
        <p class="text-[11px] text-muted leading-snug">Answer any of these and Mana works them in. It won't guess them.</p>
        ${this.questions.map((q, i) => html`
          <label class="block text-[12px] text-ink leading-snug">${q}
            <input type="text" class="mt-1 w-full px-2.5 py-1.5 text-[12px] bg-bg border border-line rounded-lg focus:outline-none focus:border-ink text-ink"
              ?disabled=${this.fixing} .value=${this.answers[i] ?? ""}
              @input=${(e: Event) => { this.answers = { ...this.answers, [i]: (e.target as HTMLInputElement).value }; }}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); this.addAnswers(); } }} /></label>`)}
        <button type="button" class="px-3 py-1.5 text-[12px] rounded-lg border border-accent text-accent hover:bg-accent/10 font-medium disabled:opacity-40 disabled:pointer-events-none"
          ?disabled=${!answered || this.fixing} @click=${() => this.addAnswers()}>Add to post</button>
      </section>`;
  }

  /** The title, always editable: what the post is about. While the post is
   * still empty, Mana can write it from the title. */
  private renderAiStart() {
    const busy = this.aiWriting;
    const canWrite = this.draftId == null && !this.body.trim();
    const editable = !this.draft || this.draft.status === "draft" || this.draft.status === "approved";
    const ask = () => {
      if (busy || this.verticalId == null || !canWrite) return;
      this.emit("ai-draft", { topicId: this.verticalId, angle: this.aiAngle });
    };
    return html`
      <div class="space-y-1.5">
        <!-- The subject box only starts a new post: Write it needs to know what to write about. An open draft
             already says what it's about (2026-12-06: "we don't need a what's it about box"). -->
        ${this.startedNew ? html`<div class="flex items-center gap-2">
          <input type="text" class="flex-1 min-w-0 px-3 py-2 text-[15px] font-semibold bg-surface border border-line rounded-xl focus:outline-none focus:border-ink text-ink placeholder:font-normal"
            placeholder="What's it about?" aria-label="Title" ?disabled=${busy} ?readonly=${!editable}
            .value=${this.aiAngle}
            @input=${(e: Event) => { this.aiAngle = (e.target as HTMLInputElement).value; if (this.draftId != null) this.touched(); }}
            @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); ask(); } }} />
          ${canWrite && !busy
            ? html`<button type="button" class="shrink-0 inline-flex items-center gap-1 px-3 py-2 text-sm rounded-xl border border-accent text-accent hover:bg-accent/10 font-medium ${this.verticalId == null ? "opacity-40 pointer-events-none" : ""}"
                title="Mana writes the post from the title" @click=${ask}><sc-icon name="lucide-sparkles" class="w-3.5 h-3.5"></sc-icon> Write it</button>`
            : nothing}
        </div>` : nothing}
        ${busy ? html`<p class="flex items-center gap-2 px-1 text-xs text-ink">
            <span class="inline-block w-3 h-3 rounded-full border-2 border-line border-t-accent animate-spin"></span>Mana is writing it. About two minutes.</p>` : nothing}
        ${this.aiError && canWrite ? html`<p class="px-1 text-[11px] text-red-600">The draft didn't come back: ${this.aiError}</p>` : nothing}
      </div>`;
  }

  /** Improve, small, top-right above the post; the hover says what it does (2026-12-06). */
  private renderImprove() {
    const editable = !this.draft || this.draft.status === "draft" || this.draft.status === "approved";
    if (!editable || !this.body.trim() || this.aiWriting) return nothing;
    const can = !this.fixing && !this.improving;
    return html`<button type="button" class="inline-flex items-center gap-1 h-7 px-2 text-[12px] font-medium rounded-lg text-accent hover:bg-accent-soft disabled:opacity-40 disabled:pointer-events-none"
      ?disabled=${!can} title="Mana rewrites this into a post worth reading, in your voice. You can undo it."
      @click=${() => void this.fix()}><sc-icon name="lucide-sparkles" class="w-3.5 h-3.5"></sc-icon> Improve</button>`;
  }

  override render() {
    const d = this.draft;
    const hooks = !d || d.status === "draft" ? this.hooks : [];
    const editable = !d || d.status === "draft" || d.status === "approved";
    // One column: the post card you write in, then the extras, then the post buttons.
    const showActions = this.posting || (this.draftId != null && (this.statusNow.status === "draft" || !!this.statusNow.scheduled));
    // One card: the LinkedIn post itself is where you write (2026-12-06).
    const top = html`
      <section class="min-w-0 mana-card p-3 space-y-3">
        ${this.renderAiStart()}
        <div class="flex items-center gap-1">
          ${(["desktop", "mobile"] as const).map((m) => html`<button type="button"
            class="px-2.5 py-1 text-[11px] rounded-full ${this.mode === m ? "bg-hover text-ink font-medium" : "text-muted hover:text-ink"}"
            @click=${() => { this.mode = m; }}>${m === "mobile" ? "Phone" : "Desktop"}</button>`)}
          <span class="flex-1"></span>
          ${this.renderImprove()}
        </div>
        <linkedin-preview editable .text=${this.body} .mode=${this.mode} .imageUrl=${d?.image_url ?? null} .authorName=${this.authorName}
          .placeholder=${"Hook first. One line that makes them need the second."} .maxLength=${HARD_MAX}
          .readonly=${!editable || this.aiWriting || this.fixing || this.improving}
          @input=${(e: Event) => { const el = e.target as HTMLTextAreaElement; if (el.matches?.("textarea[data-draft-body]")) this.edit(el.value); }}
          @keydown=${(e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); void this.flush(); } }}></linkedin-preview>
      </section>`;
    const rest = html`
      <section class="space-y-3 min-w-0 mana-card p-4">
        ${editable && this.body.trim() ? this.renderFix() : nothing}
        ${this.commentOpen || this.firstComment.trim()
          ? html`<label class="block text-[12px] text-muted">First comment (links go here)
          <textarea data-grow class="mt-1 w-full min-h-[3.25rem] overflow-hidden px-3 py-2 text-sm bg-surface border border-line rounded-xl resize-none focus:outline-none focus:border-ink leading-relaxed text-ink"
            placeholder=${this.linkedinConnected ? "Mana posts it as a comment right after the post" : "Shown with the post, to add as the first comment"}
            ?readonly=${!editable}
            maxlength=${COMMENT_MAX}
            .value=${this.firstComment}
            @input=${(e: Event) => { const el = e.target as HTMLTextAreaElement; this.growTextarea(el); this.firstComment = el.value; this.touched(); }}></textarea></label>`
          : editable ? html`<button type="button" class="text-[12px] text-muted hover:text-ink"
              @click=${() => { this.commentOpen = true; void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>("label textarea")?.focus()); }}>+ First comment</button>` : nothing}
        ${hooks.length
          ? html`<div class="flex flex-wrap items-center gap-1.5">
              <span class="text-[10px] text-muted/70 font-semibold">Other hooks</span>
              ${hooks.map((h) => html`<button type="button" title=${h}
                class="max-w-full truncate px-2 py-0.5 text-[11px] rounded-full border border-line text-muted hover:text-ink hover:border-ink"
                @click=${() => this.swapHook(h)}>${h}</button>`)}
            </div>`
          : nothing}
        ${this.renderChecks()}
        ${d && this.renderImage ? this.renderImage(d) : nothing}
      </section>`;
    return html`
      <div class="flex flex-col flex-1 min-h-0">
        ${this.renderHeader()}
        <div class="flex-1 min-h-0 overflow-y-auto p-3 pb-24" style="scrollbar-gutter:stable both-edges">
          <div class="mx-auto max-w-[40rem] space-y-3">${top}${rest}${showActions ? html`<div class="mana-card px-4 py-3">${this.renderActions()}</div>` : nothing}</div>
        </div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "publisher-editor": PublisherEditor;
  }
}
