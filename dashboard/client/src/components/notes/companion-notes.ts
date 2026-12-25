// Companion notes: Markdown notes over Notes/*.md, shaped like Apple Notes.
//
// Same collaboration contract as the canvas: files on disk are the shared
// artifact. The mana agent reads/edits the .md with its tools; the human
// edits in place here (TipTap, autosave). The 4s poll picks up agent edits
// and auto-opens notes the agent creates. Vault-resident on purpose: MCP
// search_memory sees these notes like any other vault markdown.
//
// Layout: list beside the editor when the pane is wide; list, then note with a
// back button when it's narrow (phone, or a slim right pane).
//
// The server owns titles and filenames (first line of text → slug). The client
// only decides when: a new note gets its file on the first save that has text,
// and a note is retitled (or dropped, if it ended up empty) when you leave it.
// Every write goes through one serial queue, so a create, the saves after it
// and the rename on leave can never land out of order.

import { requestedNote } from "@/lib/tool-routes";
import { SITE } from "@/lib/site";
import { chatPaneActive } from "@/lib/chat-focus";
import { html, nothing, render as renderPortal } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { Editor } from "@tiptap/core";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { noteCopies } from "@/lib/note-copies";
import type { ImageAlign, ImageReplacement } from "./notes-editor";
import type { MediaItem } from "./notes-media";
import { logUsage } from "../../lib/usage-log";
import { articleDate, isPublishedArticle, readingMinutes } from "./note-reading";
import { hearsKeys, pageHash } from "@/lib/desktop";
// The editor stack (TipTap + ProseMirror + markdown-it, ~half the old bundle)
// loads when the notes pane first mounts, not on every cockpit boot. The
// helpers below only run once `this.editor` exists, i.e. after the import.
type NotesEditorModule = typeof import("./notes-editor");
// Editor text size: ⌘+ and ⌘− step it, ⌘0 goes back to the default. It's kept
// per device in localStorage, so it survives reloads. The default is one step
// above the original size (2026-10-25).
const TEXT_SCALES = [0.85, 0.92, 1, 1.08, 1.16, 1.25, 1.35, 1.5];
const DEFAULT_TEXT_STEP = 3;
const TEXT_STEP_KEY = "mana.notes.textStep";
function loadTextStep(): number {
  try {
    const raw = localStorage.getItem(TEXT_STEP_KEY), n = Number(raw);
    return raw !== null && Number.isInteger(n) && n >= 0 && n < TEXT_SCALES.length ? n : DEFAULT_TEXT_STEP;
  } catch { return DEFAULT_TEXT_STEP; }
}
let notesEditorMod: NotesEditorModule | null = null;
const getMarkdown: NotesEditorModule["getMarkdown"] = (...a) => notesEditorMod!.getMarkdown(...a);
const setMarkdown: NotesEditorModule["setMarkdown"] = (...a) => notesEditorMod!.setMarkdown(...a);
const alignSelectedImage: NotesEditorModule["alignSelectedImage"] = (...a) => notesEditorMod!.alignSelectedImage(...a);
const startTitledNote: NotesEditorModule["startTitledNote"] = (...a) => notesEditorMod!.startTitledNote(...a);
const isBlankNote: NotesEditorModule["isBlankNote"] = (...a) => notesEditorMod!.isBlankNote(...a);
// The image library (and its upload path) loads on first use too.
type MediaModule = typeof import("./notes-media");
let mediaMod: MediaModule | null = null;

type NoteBlog = { kind?: string; slug: string; url: string; published: boolean; categories: string[]; featuredImage: string; dirty: boolean; conflict: boolean; missing: boolean; syncedAt: number };
type NoteFile = { blog?: NoteBlog | null; name: string; title: string; preview: string; pinned: boolean; sizeBytes: number; modifiedAt: number };
type SearchHit = { name: string; title: string; snippet: string; pinned: boolean; modifiedAt: number };
type TrashItem = { name: string; title: string; deletedAt: number };
/** The open note. name stays null while it's a draft with nothing on disk yet.
 *  loaded: the editor holds this note's real text (never judge "empty" before that).
 *  version: the server version the editor's text started from; every save sends it,
 *  and the server refuses a save made on an older one.
 *  shown: the text put in the editor from a copy or the server, to tell a real change apart.
 *  epoch: bumped when a refused save reloads the note, so saves queued before it are dropped. */
type NoteHandle = { name: string | null; mtime: number; touched: boolean; loaded: boolean; version?: string; shown?: string; epoch?: number };
type PutResult = { ok: true; version?: string; modifiedAt: number } | { ok: false; content: string; version: string; modifiedAt: number };
type DropAt = { name: string | null; pos: "before" | "after" } | null;

/** The note with `suffix` added to its first line, its title. */
function withTitleSuffix(markdown: string, suffix: string): string {
  return markdown.replace(/^([ \t]*#{1,6}\s+)?([^\r\n]*)/, (_line, prefix: string | undefined, title: string) => `${prefix || ""}${title || "Untitled"} ${suffix}`);
}

/** Below this pane width the list and the note take turns instead of sitting side by side. */
const WIDE_MIN = 640;
const SIDEBAR_KEY = "mana.notes.sidebarHidden";
const SIDEBAR_WIDTH_KEY = "mana.notes.sidebarWidth";
const DAY = 86_400_000;
const MOD_LABEL = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
const NEW_NOTE_LABEL = `New note (${MOD_LABEL}N)`;

// Toolbar palettes. Hex (not CSS vars) so the inline color survives the
// Markdown round-trip and renders anywhere the .md is opened, not just here.
const TEXT_COLORS: { name: string; v: string | null }[] = [
  { name: "Default", v: null },
  { name: "Gray", v: "#6b7280" },
  { name: "Red", v: "#e5484d" },
  { name: "Orange", v: "#e8590c" },
  { name: "Amber", v: "#bd8400" },
  { name: "Green", v: "#2f9e44" },
  { name: "Blue", v: "#1971c2" },
  { name: "Violet", v: "#7048e8" },
  { name: "Pink", v: "#c2255c" },
];
const HIGHLIGHTS: { name: string; v: string }[] = [
  { name: "Yellow", v: "#fff3a3" },
  { name: "Green", v: "#c3f0ca" },
  { name: "Blue", v: "#c5e2ff" },
  { name: "Pink", v: "#ffd6e7" },
  { name: "Orange", v: "#ffe0b8" },
  { name: "Purple", v: "#ecd5ff" },
];

/** The note that writes the bio on the owner's website's About page: about-<owner name>.md
 *  (notes-blog.ts ABOUT_NOTE), or the note whose blog link is the About post. It gets a star, updates the page instead of publishing an article, and can't be deleted. */
const ABOUT_NOTE = /^about-[a-z0-9-]+\.md$/;
const isAboutNote = (name?: string | null, blog?: NoteBlog | null) => blog ? blog.kind === "about" : !!name && ABOUT_NOTE.test(name);
const ABOUT_TITLE = "This note is your website's About page. Changes go live when you choose Update About page.";
const icon = (n: string, cls = "w-4 h-4") => html`<sc-icon name="lucide-${n}" class=${cls}></sc-icon>`;
const iconBtn = (name: string, label: string, run: () => void, cls = "text-muted hover:text-ink") => html`
  <button type="button" title=${label} aria-label=${label}
    class="flex items-center justify-center w-8 h-8 shrink-0 rounded-lg hover:bg-hover ${cls}"
    @click=${(e: Event) => { e.stopPropagation(); run(); }}>${icon(name)}</button>`;
/** Article tags are parked until the public site uses them (2026-12-03). Stored tags stay. */
const SHOW_TAGS = false;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

@customElement("companion-notes")
export class CompanionNotes extends TailwindElement {
  @state() private files: NoteFile[] = [];
  @state() private trashCount = 0;
  /** Mirrors cur for rendering: the open note's file, or isDraft for an unsaved one. */
  @state() private activeName: string | null = null;
  @state() private isDraft = false;
  @state() private error: string | null = null;
  @state() private initialized = false;
  @state() private wide = true;
  /** Narrow layout only: which of the two panels is showing. */
  @state() private view: "list" | "note" = "list";
  /** Wide layout only: list collapsed for a focused writing view. Per browser. */
  @state() private sidebarHidden = false;
  @state() private sidebarWidth = 256;
  private sidebarDrag: { pointerId: number; x: number; width: number; hidden: boolean; moved: boolean } | null = null;

  private get sidebarMaxWidth(): number {
    return Math.max(192, Math.min(480, this.clientWidth - 328));
  }
  private saveSidebar(): void {
    try {
      localStorage.setItem(SIDEBAR_KEY, this.sidebarHidden ? "1" : "0");
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(this.sidebarWidth));
    } catch { /* storage blocked */ }
  }
  private onSidebarDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.focus();
    handle.setPointerCapture(e.pointerId);
    this.sidebarDrag = {
      pointerId: e.pointerId, x: e.clientX,
      width: Math.min(this.sidebarWidth, this.sidebarMaxWidth),
      hidden: this.sidebarHidden, moved: false,
    };
  };
  private onSidebarMove = (e: PointerEvent): void => {
    const drag = this.sidebarDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
    drag.moved = true;
    const width = (drag.hidden ? 0 : drag.width) + e.clientX - drag.x;
    this.sidebarHidden = width < 120;
    if (!this.sidebarHidden) this.sidebarWidth = Math.max(192, Math.min(this.sidebarMaxWidth, width));
  };
  private onSidebarUp = (e: PointerEvent): void => {
    const drag = this.sidebarDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    this.sidebarDrag = null;
    if (!drag.moved && this.sidebarHidden) this.sidebarHidden = false;
    this.saveSidebar();
  };
  private onSidebarCancel = (): void => {
    if (!this.sidebarDrag) return;
    this.sidebarWidth = this.sidebarDrag.width;
    this.sidebarHidden = this.sidebarDrag.hidden;
    this.sidebarDrag = null;
  };
  private resetSidebar = (): void => {
    this.sidebarHidden = false;
    this.sidebarWidth = 256;
    this.saveSidebar();
  };
  private onSidebarKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.sidebarDrag) { this.onSidebarCancel(); return; }
    if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "].includes(e.key)) return;
    e.preventDefault();
    if (e.key === "Enter" || e.key === " ") { this.toggleSidebar(); return; }
    if (e.key === "Home") this.sidebarHidden = true;
    else if (e.key === "End" || (e.key === "ArrowRight" && this.sidebarHidden)) this.sidebarHidden = false;
    else if (e.key === "ArrowLeft" && this.sidebarWidth <= 192) this.sidebarHidden = true;
    else this.sidebarWidth = Math.max(192, Math.min(this.sidebarMaxWidth, this.sidebarWidth + (e.key === "ArrowLeft" ? -16 : 16)));
    this.saveSidebar();
  };
  @state() private searchQ = "";
  @state() private hits: SearchHit[] | null = null;
  @state() private trashOpen = false;
  @state() private trashItems: TrashItem[] = [];
  @state() private toast: { text: string; undo?: () => void } | null = null;
  @state() private tbMenu: "format" | "list" | "more" | "shortcuts" | "row" | "tags" | "manage-tags" | "featured-image" | null = null;
  private tbTrigger: HTMLButtonElement | null = null;
  private toolbarPortal: HTMLDivElement | null = null;
  @state() private blogEnabled = false;
  @state() private blogConnected = false;
  @state() private blogBusy = false;
  @state() private tagSaving = false;
  @state() private syncingBlog = false;
  @state() private activeBlog: NoteBlog | null = null;
  @state() private blogLocalDirty = false;
  /** The list's globe switch: every note, or only articles published on the public site. */
  @state() private noteFilter: "all" | "published" = "all";
  @state() private allBlogTags: Array<{ name: string; count: number }> = [];
  @state() private blogDeleteName: string | null = null;
  /** Title of the note waiting on "publish for the first time?"; null when no dialog. */
  @state() private publishConfirm: string | null = null;
  private rowMenuName: string | null = null;

  private async loadBlogStatus(): Promise<void> {
    try {
      const status = await this.api<{ enabled: boolean; connected: boolean; lastSync: number }>("GET", "/api/notes/blog/status");
      this.blogEnabled = status.enabled;
      this.blogConnected = status.connected;
      if (status.connected && Date.now() - status.lastSync > 60_000) void this.syncBlogLibrary(true);
    } catch { /* regular Notes remains available if the blog is offline */ }
  }
  private async syncBlogLibrary(quiet = false): Promise<void> {
    if (this.syncingBlog) return;
    this.syncingBlog = true;
    try {
      this.flush();
      await this.queue;
      const result = await this.api<{ imported: number; updated: number; conflicts: number }>("POST", "/api/notes/blog/sync", { activeName: this.cur?.name });
      await this.loadFiles();
      if (!quiet || result.conflicts) this.showToast(result.conflicts ? `${result.conflicts} article(s) have changes on both sides` : `Blog synced: ${result.imported} imported, ${result.updated} updated`);
    } catch (e) { this.showToast(errText(e)); }
    finally { this.syncingBlog = false; }
  }
  private async savedNote(): Promise<NoteHandle> {
    const handle = this.cur;
    this.flush();
    await this.queue;
    if (!handle?.name || (handle === this.cur && this.dirty)) throw new Error("Save a note with a title and content first.");
    return handle;
  }
  private async blogAction(action: "publish" | "save-draft" | "unpublish" | "pull"): Promise<void> {
    if (this.blogBusy || this.tagSaving || this.uploading) return;
    this.blogBusy = true;
    try {
      const handle = await this.savedNote();
      const result = await this.api<{ blog: NoteBlog }>("POST", `/api/notes/blog/${action === "save-draft" ? "publish" : action}`, { name: handle.name, published: action !== "save-draft" });
      if (handle === this.cur) { this.activeBlog = result.blog; this.blogLocalDirty = this.dirty || result.blog.dirty; }
      if (action === "pull" && handle === this.cur) { noteCopies.delete(handle.name!); await this.loadContent(handle); }
      await this.loadFiles();
      this.showToast(action === "publish" && result.blog.kind === "about" ? "About page updated on your website" : action === "publish" ? "Published to blog" : action === "save-draft" ? "Draft saved to blog" : action === "unpublish" ? "Unpublished from blog" : "Latest blog version pulled. Any local edits were kept as a separate note.");
    } catch (e) { this.showToast(errText(e)); }
    finally { this.blogBusy = false; }
  }
  private async saveTags(categories: string[]): Promise<void> {
    if (this.tagSaving) return;
    this.tagSaving = true;
    try {
      await this.enqueue(async () => {});
      const handle = await this.savedNote();
      const result = await this.enqueue(() => this.api<{ blog: NoteBlog }>("PATCH", "/api/notes/blog/tags", { name: handle.name, categories }));
      if (handle === this.cur) this.activeBlog = result.blog;
      void this.loadFiles();
    } catch (e) { this.showToast(errText(e)); }
    finally { this.tagSaving = false; }
  }
  private async openTags(manager = false): Promise<void> {
    try { this.allBlogTags = (await this.api<{ tags: Array<{ name: string; count: number }> }>("GET", "/api/notes/blog/tags")).tags; }
    catch { this.allBlogTags = []; }
    if (this.isConnected) this.tbMenu = manager ? "manage-tags" : "tags";
  }
  private async renameTag(from: string, to: string): Promise<void> {
    to = to.trim();
    if (!to || to === from) return;
    if (this.blogBusy) return;
    this.blogBusy = true;
    try {
      const result = await this.api<{ updated: number; failed: number }>("POST", "/api/notes/blog/rename-tag", { from, to });
      await this.loadFiles();
      this.allBlogTags = (await this.api<{ tags: Array<{ name: string; count: number }> }>("GET", "/api/notes/blog/tags")).tags;
      this.showToast(result.failed ? `${result.updated} articles updated; ${result.failed} could not be updated` : "Tag renamed across the blog");
    } catch (e) { this.showToast(errText(e)); }
    finally { this.blogBusy = false; }
  }
  private async confirmBlogDelete(): Promise<void> {
    const name = this.blogDeleteName;
    if (!name || this.blogBusy) return;
    this.blogBusy = true;
    try {
      await this.api("POST", "/api/notes/blog/delete", { name, confirm: true });
      this.blogDeleteName = null;
      this.trashNote(name);
      if (this.cur?.name === name) this.activeBlog = null;
      this.showToast("Article deleted from the blog");
    } catch (e) { this.showToast(errText(e)); }
    finally { this.blogBusy = false; }
  }
  private matchesNoteFilter(name: string): boolean {
    return this.noteFilter === "all" || !!this.files.find(f => f.name === name)?.blog?.published;
  }
  private rowMenuPoint: { x: number; y: number } | null = null;
  private duplicating = false;
  @state() private pinnedCollapsed = false;

  private openRowMenu(e: MouseEvent | KeyboardEvent, name: string): void {
    e.preventDefault();
    e.stopPropagation();
    this.closeToolbar();
    const row = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-drop-row]");
    const anchor = row?.querySelector<HTMLButtonElement>("button");
    if (!anchor) return;
    const bounds = anchor.getBoundingClientRect();
    this.rowMenuName = name;
    this.rowMenuPoint = "clientX" in e && (e.clientX || e.clientY)
      ? { x: e.clientX, y: e.clientY } : { x: bounds.left + 16, y: bounds.top + 24 };
    this.tbTrigger = anchor;
    this.tbMenu = "row";
    void this.updateComplete.then(() => this.toolbarPortal?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
  }

  private openDraftMenu(e: MouseEvent): void {
    const more = this.querySelector<HTMLButtonElement>('[data-notes-header] [aria-label="Note actions"]');
    if (!more) return;
    e.preventDefault();
    this.rowMenuPoint = { x: e.clientX, y: e.clientY };
    this.tbTrigger = more;
    this.tbMenu = "more";
  }

  private async noteMarkdown(name: string): Promise<string> {
    await this.queue;
    name = this.renamed.get(name) ?? name;
    if (this.cur?.name === name && this.cur.loaded && this.editor) return getMarkdown(this.editor);
    return (await this.api<{ content: string }>("GET", `/api/notes/files/${encodeURIComponent(name)}`)).content;
  }

  private async duplicateNote(name: string): Promise<void> {
    if (this.duplicating) return;
    this.duplicating = true;
    try {
      const markdown = await this.noteMarkdown(name);
      const content = withTitleSuffix(markdown, "(copy)");
      const out = await this.enqueue(() => this.api<{ name: string; version?: string; modifiedAt: number }>("POST", "/api/notes/files", { content }));
      this.selfNames.add(out.name);
      noteCopies.set(out.name, content, out.version);
      this.mutGen++;
      await this.loadFiles();
      this.open(out.name);
      this.showToast("Note duplicated");
    } catch (e) { this.error = errText(e); }
    finally { this.duplicating = false; }
  }

  private async copyNote(name: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(await this.noteMarkdown(name));
      this.showToast("Note copied");
    } catch { this.showToast("Could not copy note"); }
  }

  private closeToolbar = (): void => { this.tbMenu = null; };
  private onToolbarScroll = (e: Event): void => {
    if (e.target instanceof Node && this.toolbarPortal?.contains(e.target)) return;
    this.closeToolbar();
  };
  private paintToolbarPortal(): void {
    if (!this.tbMenu || !this.tbTrigger?.isConnected || !this.editor) {
      if (this.toolbarPortal) {
        renderPortal(nothing, this.toolbarPortal);
        this.toolbarPortal.remove();
        this.toolbarPortal = null;
      }
      return;
    }
    if (!this.toolbarPortal) {
      this.toolbarPortal = document.createElement("div");
      this.toolbarPortal.className = "fixed z-[100] rounded-xl border border-line bg-surface text-ink p-2 shadow-lg overflow-y-auto";
      this.toolbarPortal.id = "notes-toolbar-menu";
      this.toolbarPortal.setAttribute("role", "dialog");
      document.body.appendChild(this.toolbarPortal);
    }
    this.toolbarPortal.setAttribute("role", this.tbMenu === "row" ? "menu" : "dialog");
    this.toolbarPortal.setAttribute("aria-label", { format: "Text formatting", list: "Lists", more: "Note actions", shortcuts: "Keyboard shortcuts", row: "Note actions", tags: "Article tags", "manage-tags": "Manage blog tags", "featured-image": "Featured image" }[this.tbMenu]);
    this.toolbarPortal.style.fontFamily = getComputedStyle(this).fontFamily;
    this.toolbarPortal.style.width = `${Math.min(272, window.innerWidth - 16)}px`;
    this.toolbarPortal.style.maxHeight = `${window.innerHeight - 16}px`;
    renderPortal(this.renderToolbarMenu(), this.toolbarPortal);
    const anchor = this.tbTrigger.getBoundingClientRect();
    const bounds = this.toolbarPortal.getBoundingClientRect();
    const atPoint = this.rowMenuPoint && (this.tbMenu === "row" || this.tbMenu === "more");
    const x = atPoint ? this.rowMenuPoint!.x : anchor.left;
    this.toolbarPortal.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
    const top = atPoint ? this.rowMenuPoint!.y
      : anchor.bottom + 6 + bounds.height > window.innerHeight - 8 ? anchor.top - bounds.height - 6 : anchor.bottom + 6;
    this.toolbarPortal.style.top = `${Math.max(8, Math.min(top, window.innerHeight - bounds.height - 8))}px`;
  }
  private onToolbarMenuKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault(); this.closeToolbar(); this.tbTrigger?.focus(); return;
    }
    if (e.target instanceof HTMLInputElement) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const buttons = [...this.toolbarPortal!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (current + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    e.preventDefault(); buttons[next]?.focus();
  };
  /** Bumped by onTransaction so toolbar active-states re-render. */
  @state() private editorTick = 0;
  /** First line of text in the editor, so the open note's row retitles as you type. */
  @state() private liveTitle = "";
  /** Row being dragged, and where it would land: a pinned row (before/after) or,
   *  with name null, the "drop here to pin" zone shown when nothing is pinned. */
  @state() private dragName: string | null = null;
  @state() private dropAt: DropAt = null;
  @state() private mediaOpen = false;
  private mediaPurpose: "body" | "featured" = "body";
  private mediaNote: NoteHandle | null = null;
  private mediaReplacement: ImageReplacement | null = null;
  /** Images pasted or dropped into the editor that are still uploading. */
  @state() private uploading = 0;
  @state() private uploadPct = 0;
  /** A drag just ended on a row: swallow the click that follows the pointerup. */
  private suppressClick = false;

  private editor?: Editor;
  private hostReady = false;
  private cur: NoteHandle | null = null;
  private dirty = false;
  private pending = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /** Bumped by every local create/rename/trash/pin, so a list poll that was
   *  already in flight can't undo it (e.g. close a note it hasn't seen yet). */
  private mutGen = 0;
  /** Files this client created or renamed: not "new from the agent", don't auto-open. */
  private selfNames = new Set<string>();
  /** old → new for notes renamed on leave, for row actions that still hold the old name. */
  private renamed = new Map<string, string>();
  private pollTimer?: ReturnType<typeof setInterval>;
  /** The last list poll failed; the next good one clears its error. */
  private pollFailed = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private searchTimer?: ReturnType<typeof setTimeout>;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private resizeObs?: ResizeObserver;
  private selectionText = "";

  /** Close any open toolbar dropdown when a pointer lands outside the bar. */
  private onDocDown = (e: Event): void => {
    if (!this.tbMenu) return;
    const inBar = e.composedPath().some((n) => n instanceof HTMLElement && n.hasAttribute("data-tb-root"));
    if (!inBar && !e.composedPath().includes(this.toolbarPortal!)) this.closeToolbar();
  };

  private focusNotesSearch(): void {
    this.closeToolbar();
    if (this.wide) { this.sidebarHidden = false; this.saveSidebar(); }
    else this.view = "list";
    void this.updateComplete.then(() => {
      const search = this.querySelector<HTMLInputElement>("[data-notes-search]");
      search?.focus();
      search?.select();
    });
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.isComposing || !this.getClientRects().length || this.mediaOpen || !hearsKeys(this)) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    // Notes shortcuts must not take over typing in chat, settings or another dialog.
    if (target && !this.contains(target) && !this.toolbarPortal?.contains(target)
      && (target.isContentEditable || target.closest("input, textarea, select, [role=dialog], [role=menu]"))) return;
    if (e.key === "Escape" && this.tbMenu) {
      e.preventDefault(); this.closeToolbar(); this.tbTrigger?.focus(); return;
    }
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
    // Cmd+N in the chat pane starts a new chat (the composer handles it), not a note.
    const newNote = ((mod && !e.shiftKey && e.code === "KeyN") && !chatPaneActive())
      || (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === "KeyN");
    const search = mod && e.shiftKey && e.code === "KeyF";
    const toggleList = mod && !e.shiftKey && e.code === "Backslash";
    const save = mod && !e.shiftKey && e.code === "KeyS";
    const zoom = !mod ? 0 : e.code === "Equal" || e.code === "NumpadAdd" ? 1 : e.code === "Minus" || e.code === "NumpadSubtract" ? -1 : e.code === "Digit0" || e.code === "Numpad0" ? 2 : 0;
    if (zoom) { e.preventDefault(); e.stopPropagation(); this.setTextStep(zoom === 2 ? DEFAULT_TEXT_STEP : this.textStep + zoom); return; }
    if (!newNote && !search && !toggleList && !save) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (newNote) { this.closeToolbar(); this.newNote(); }
    else if (search) this.focusNotesSearch();
    else if (toggleList) {
      this.closeToolbar();
      if (this.wide) this.toggleSidebar();
      else this.view = this.view === "note" ? "list" : (this.cur ? "note" : "list");
      const listVisible = this.wide ? !this.sidebarHidden : this.view === "list";
      if (listVisible) this.focusNotesSearch();
      else void this.updateComplete.then(() => this.editor?.commands.focus());
    } else if (save) this.flush();
  };

  private textStep = loadTextStep();
  private setTextStep(step: number): void {
    this.textStep = Math.max(0, Math.min(TEXT_SCALES.length - 1, step));
    this.style.setProperty("--notes-scale", String(TEXT_SCALES[this.textStep]));
    try { localStorage.setItem(TEXT_STEP_KEY, String(this.textStep)); } catch { /* private mode: it lasts this visit */ }
  }

  /** Phone backgrounded or tab hidden: save now and give the note its title's name. */
  private onVisibility = (): void => {
    if (document.visibilityState !== "hidden") return;
    this.flush();
    const h = this.cur;
    if (h?.touched) { h.touched = false; this.queueRetitle(h); }
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.style.setProperty("--notes-scale", String(TEXT_SCALES[this.textStep]));
    try {
      this.sidebarHidden = localStorage.getItem(SIDEBAR_KEY) === "1";
      const width = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
      if (Number.isFinite(width) && width >= 192) this.sidebarWidth = Math.min(480, width);
    } catch { /* storage blocked */ }
    this.resizeObs = new ResizeObserver(() => {
      this.onSidebarCancel();
      const wide = this.clientWidth >= WIDE_MIN;
      if (wide !== this.wide) this.wide = wide;
      else this.requestUpdate();
    });
    this.resizeObs.observe(this);
    void this.loadFiles();
    void this.loadBlogStatus();
    this.pollTimer = setInterval(() => { if (!document.hidden) void this.loadFiles(); }, 4000);
    window.addEventListener("pointerdown", this.onDocDown, true);
    window.addEventListener("keydown", this.onKey, true);
    document.addEventListener("visibilitychange", this.onVisibility);
    document.addEventListener("scroll", this.onToolbarScroll, true);
    window.addEventListener("resize", this.closeToolbar);
    window.addEventListener("mana:notes-settle", this.onSettle);
    window.addEventListener("mana:note-changed", this.onNoteChanged);
    window.addEventListener("mana:open-note", this.onOpenNote);
    window.addEventListener("hashchange", this.onNoteHash);
    // The public website: Back and Forward between an article's own path (/notes/<slug>) and the panes.
    if (import.meta.env.VITE_DEMO) window.addEventListener("popstate", this.onNoteHash);
  }

  /** Following an article link while Notes is open. */
  private onNoteHash = () => {
    const asked = requestedNote(location.hash);
    if (!asked || asked === this.cur?.name || !this.files.some((f) => f.name === asked)) return;
    this.clearSearch();
    if (!this.matchesNoteFilter(asked)) this.noteFilter = "all";
    this.open(asked);
  };

  /** Mana's companion is about to change a note: save what's typed now, and
   * tell it when every queued write has landed, so this pane's autosave can't
   * overwrite the change a second later. */
  private onSettle = (e: Event) => {
    this.flush();
    (e as CustomEvent<{ wait?: (p: Promise<unknown>) => void }>).detail?.wait?.(this.enqueue(async () => {}));
  };

  /** The companion changed a note: show it now rather than at the next poll. */
  private onNoteChanged = (e: Event) => {
    const d = (e as CustomEvent<{ file?: string; change?: { from?: string; to?: string } }>).detail;
    const change = d?.change;
    if (change?.from && this.cur?.name === change.from && !this.dirty) {
      noteCopies.delete(change.from);
      this.files = this.files.filter(f => f.name !== change.from);
      this.mutGen++;
      if (!change.to) this.closeCurrent();
      else {
        this.cur.name = change.to;
        this.cur.mtime = 0;
        this.cur.touched = false;
        this.selfNames.add(change.to);
        this.syncActive();
        void this.loadContent(this.cur);
      }
    } else if (this.cur?.name && this.cur.name === d?.file && !this.dirty) void this.loadContent(this.cur);
    void this.loadFiles();
  };

  /** He asked Mana, the companion, for one of his notes: open it here. The
   *  ack tells the companion this pane heard; without one it switches to the
   *  notes pane and asks again once the pane has mounted. */
  private onOpenNote = (e: Event) => {
    const d = (e as CustomEvent<{ file?: string; ack?: () => void }>).detail;
    if (!d?.file || !/^(?!\.)[^/\\\0]+\.md$/.test(d.file)) return;
    d.ack?.();
    this.clearSearch();
    if (!this.matchesNoteFilter(d.file)) this.noteFilter = "all";   // so the list shows what opened
    this.open(d.file);
  };

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("mana:notes-settle", this.onSettle);
    window.removeEventListener("mana:note-changed", this.onNoteChanged);
    window.removeEventListener("mana:open-note", this.onOpenNote);
    window.removeEventListener("hashchange", this.onNoteHash);
    if (import.meta.env.VITE_DEMO) window.removeEventListener("popstate", this.onNoteHash);
    window.removeEventListener("pointerdown", this.onDocDown, true);
    window.removeEventListener("keydown", this.onKey, true);
    document.removeEventListener("visibilitychange", this.onVisibility);
    document.removeEventListener("scroll", this.onToolbarScroll, true);
    window.removeEventListener("resize", this.closeToolbar);
    this.tbMenu = null;
    this.paintToolbarPortal();
    this.resizeObs?.disconnect();
    this.onSidebarCancel();
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.closeMedia();
    this.leave();                              // saves the tail of typing, then retitles
    this.editor?.destroy();
    this.editor = undefined;
  }

  /** Editing in flight: don't reload or switch the open note out from under the user. */
  private get holdReload(): boolean {
    return this.dirty || this.pending > 0 || (this.editor?.isFocused ?? false);
  }

  private async api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch(url, {
      method,
      credentials: "include",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) { const error = await res.json().catch(() => ({})) as { error?: string }; throw new Error(error.error || `Request failed (${res.status})`); }
    return await res.json() as T;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // ── list ───────────────────────────────────────────────────────────────────

  private async loadFiles() {
    if (this.dragName) return;                 // don't reshuffle rows mid-drag
    const gen = this.mutGen;
    try {
      const data = await this.api<{ files: NoteFile[]; trashCount?: number }>("GET", "/api/notes/files");
      if (gen !== this.mutGen) return;         // a local change landed meanwhile; the next poll is fresher
      if (this.pollFailed) { this.pollFailed = false; this.error = null; }   // the server is back
      const prev = new Set(this.files.map((f) => f.name));
      this.files = data.files;
      noteCopies.keepOnly(new Set(data.files.map((f) => f.name)));
      this.trashCount = data.trashCount ?? 0;
      if (this.cur?.name) {
        this.activeBlog = this.files.find(f => f.name === this.cur!.name)?.blog ?? null;
        if (!this.dirty && !this.pending) this.blogLocalDirty = !!this.activeBlog?.dirty;
      }

      if (!this.initialized) {
        this.initialized = true;
        // An article's address (#/notes/<slug>) opens that note, on phones too.
        const asked = requestedNote(pageHash(this));
        if (!this.cur && asked && data.files.some((f) => f.name === asked)) this.open(asked);
        else if (this.wide && !this.cur && data.files[0]) this.open(data.files[0].name);
        return;
      }
      // A note the agent just created: open it, unless you're mid-edit.
      const appeared = data.files.filter((f) => !prev.has(f.name) && !this.selfNames.has(f.name));
      if (appeared.length && !this.holdReload && !this.syncingBlog) {
        const newest = appeared.reduce((a, b) => (b.modifiedAt > a.modifiedAt ? b : a));
        this.open(newest.name);
        return;
      }
      const cur = this.cur;
      if (!cur?.name || this.holdReload) return;
      const f = data.files.find((x) => x.name === cur.name);
      if (!f) this.closeCurrent();             // deleted or renamed elsewhere
      else if (f.modifiedAt > cur.mtime) void this.loadContent(cur);   // the agent edited it
    } catch (e) {
      this.error = errText(e);
      this.pollFailed = true;
    }
  }

  private async loadContent(h: NoteHandle) {
    if (!h.name) return;
    try {
      const data = await this.api<{ content: string; version?: string; modifiedAt: number }>("GET", `/api/notes/files/${encodeURIComponent(h.name)}`);
      const copy = noteCopies.get(h.name);
      // Text typed here that never reached the server (closed or offline mid-save).
      if (copy?.unsaved && data.version && copy.content !== data.content) {
        if (h !== this.cur || !this.editor || this.dirty) return;  // handled on the next open, or by the next save
        this.error = null;
        h.mtime = data.modifiedAt ?? 0;
        if (copy.version === data.version) {
          // Made on this very version: save it now.
          h.version = data.version;
          if (h.loaded && h.shown === copy.content) this.onEdit();
        } else {
          // Made on an older version: it becomes a conflict copy, the note shows the newer text.
          await this.enqueue(() => this.onSaveRefused(h, copy.content, { content: data.content, version: data.version!, modifiedAt: data.modifiedAt ?? 0 }));
          if (h === this.cur && this.editor && !this.dirty) {
            if (h.shown !== data.content) { setMarkdown(this.editor, data.content); h.shown = data.content; }
            h.loaded = true;
            this.setEditable(true);
          }
        }
        return;
      }
      noteCopies.set(h.name, data.content, data.version);
      if (h !== this.cur || !this.editor || this.dirty) return;   // moved on, or already typing
      h.mtime = data.modifiedAt ?? 0;
      h.version = data.version;
      this.error = null;
      if (!(h.loaded && h.shown === data.content)) {     // unchanged: leave the cursor where it is
        setMarkdown(this.editor, data.content);
        h.shown = data.content;
      }
      h.loaded = true;
      this.setEditable(true);
    } catch (e) {
      this.error = errText(e);
    }
  }

  private open(name: string) {
    this.trashOpen = false;
    this.activeBlog = this.files.find(f => f.name === name)?.blog ?? null;
    this.blogLocalDirty = !!this.activeBlog?.dirty;
    if (this.cur?.name === name) { this.view = "note"; return; }
    this.leave();
    logUsage({ app: "notes", action: "opened", item: name.replace(/\.md$/, "") });
    // The public website counts article reads from this (demo/track.ts).
    window.dispatchEvent(new CustomEvent("mana:note-opened", { detail: { name } }));
    SITE?.showNoteAddress(name, this.files.find((f) => f.name === name)?.title);
    const h: NoteHandle = { name, mtime: 0, touched: false, loaded: false };
    this.cur = h;
    this.syncActive();
    this.view = "note";
    this.dirty = false;
    this.showCached(h);
    void this.loadContent(h);
  }

  /** The device's copy right away, then loadContent brings the fresh one. The
   *  copy is editable: its saves carry the version it came from, and the server
   *  refuses them if the note changed since (see onSaveRefused). With no copy
   *  the editor goes blank and read-only until the text lands, so typing can
   *  never overwrite a note whose text hasn't arrived yet. */
  private showCached(h: NoteHandle) {
    const ed = this.editor;
    if (!ed || !h.name) return;
    const copy = noteCopies.get(h.name);
    if (!copy && !noteCopies.isReady) {
      // The saved copies are still being read (first open after a start): try again when they are.
      void noteCopies.ready.then(() => { if (h === this.cur && !h.loaded && noteCopies.get(h.name!)) this.showCached(h); });
    }
    setMarkdown(ed, copy?.content ?? "");
    h.shown = copy?.content;
    h.version = copy?.version;
    h.loaded = copy != null && !!copy.version;
    this.setEditable(h.loaded);
  }

  private newNote() {
    this.activeBlog = null;
    this.blogLocalDirty = false;
    this.noteFilter = "all";
    const ed = this.editor;
    if (!ed) return;
    this.trashOpen = false;
    this.clearSearch();
    if (!(this.cur && !this.cur.name && isBlankNote(ed))) {
      this.leave();
      this.cur = { name: null, mtime: 0, touched: false, loaded: true };
      this.syncActive();
      startTitledNote(ed);
      this.setEditable(true);
      this.dirty = false;
    }
    this.view = "note";
    void this.updateComplete.then(() => this.editor?.commands.focus("start"));
  }

  private setEditable(on: boolean) {
    this.editor?.setEditable(on, false);
  }

  /** The open note went away: show the next one (wide) or the list (narrow). */
  private closeCurrent() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.dirty = false;
    this.cur = null;
    this.syncActive();
    if (this.editor) setMarkdown(this.editor, "");
    if (this.wide && this.files[0]) this.open(this.files[0].name);
    else { this.view = "list"; SITE?.showNoteAddress(null); }
  }

  private back() {
    this.leave();
    this.view = "list";
    SITE?.showNoteAddress(null);
  }

  private syncActive() {
    this.activeName = this.cur?.name ?? null;
    this.isDraft = !!this.cur && !this.cur.name;
    this.updateViewContext();
  }

  // ── save / leave ───────────────────────────────────────────────────────────

  private onEdit() {
    if (this.activeBlog?.url) this.blogLocalDirty = true;
    if (!this.cur) { this.cur = { name: null, mtime: 0, touched: false, loaded: true }; this.syncActive(); }
    this.cur.touched = true;
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 900);
  }

  /** Snapshot the editor now and queue the write for the open note. */
  private flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
    const h = this.cur, ed = this.editor;
    if (!h || !ed || !this.dirty) return;
    this.dirty = false;
    // Single trailing newline so agent-side appends (>> file) stay valid markdown.
    const md = getMarkdown(ed).replace(/\n*$/, "\n");
    const blank = isBlankNote(ed);
    if (h.name) noteCopies.set(h.name, md, h.version, true);   // not saved yet: the copy keeps its base version
    const epoch = h.epoch ?? 0;
    this.pending++;
    void this.enqueue(async () => {
      try {
        if ((h.epoch ?? 0) !== epoch) return;  // a refused save reloaded the note; this text is in the conflict copy
        if (!h.name) {
          if (blank) return;                   // a draft gets a file only once it has text
          const out = await this.api<{ name: string; version?: string; modifiedAt: number }>("POST", "/api/notes/files", { content: md });
          h.name = out.name;
          h.mtime = out.modifiedAt;
          h.version = out.version;
          this.selfNames.add(out.name);
          noteCopies.set(out.name, md, out.version);
          if (h === this.cur) this.syncActive();
          this.mutGen++;
          void this.loadFiles();
        } else {
          const out = await this.putNote(h.name, md, h.version);
          if (!out.ok) { await this.onSaveRefused(h, md, out); return; }
          h.mtime = out.modifiedAt;
          h.version = out.version;
          h.shown = md;
          // Text typed since this save started stays marked unsent, now based on this version.
          const now = noteCopies.get(h.name);
          if (now?.unsaved && now.content !== md) noteCopies.set(h.name, now.content, out.version, true);
          else noteCopies.set(h.name, md, out.version);
        }
        this.error = null;
      } catch (e) {
        if (h === this.cur) this.dirty = true;  // keep it pending, retry on the next change
        this.error = errText(e);
      } finally {
        this.pending--;
      }
    });
  }

  /** Save a note's text. The server answers 409 when the note changed since `base`. */
  private async putNote(name: string, content: string, base: string | undefined): Promise<PutResult> {
    const res = await fetch(`/api/notes/files/${encodeURIComponent(name)}`, {
      method: "PUT",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(base ? { content, baseVersion: base } : { content }),
    });
    const data = await res.json().catch(() => ({})) as { error?: string; content?: string; version?: string; modifiedAt?: number };
    if (res.status === 409 && typeof data.content === "string" && data.version) {
      return { ok: false, content: data.content, version: data.version, modifiedAt: data.modifiedAt ?? 0 };
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return { ok: true, version: data.version, modifiedAt: data.modifiedAt ?? 0 };
  }

  /** The note changed elsewhere (an agent, another device) while this text was
   *  written on an older version. Nothing is overwritten and nothing is lost:
   *  this text, with anything typed since, becomes a "(conflict copy)" note,
   *  and the note itself shows the newer version. */
  private async onSaveRefused(h: NoteHandle, md: string, latest: { content: string; version: string; modifiedAt: number }) {
    const name = h.name!;
    const ed = this.editor;
    const onScreen = !!ed && h === this.cur && h.loaded;
    // Hold typing while the copy is made, so nothing typed in between is missed.
    if (onScreen) ed.setEditable(false, false);
    try {
      const mine = onScreen ? getMarkdown(ed).replace(/\n*$/, "\n") : md;
      if (mine !== latest.content) {
        // The copy is made first: if that fails, this text stays in the editor
        // on its old version, and the next save is refused and tries again.
        const content = withTitleSuffix(mine, "(conflict copy)");
        const out = await this.api<{ name: string; version?: string }>("POST", "/api/notes/files", { content });
        this.selfNames.add(out.name);
        noteCopies.set(out.name, content, out.version);
        this.mutGen++;
        void this.loadFiles();
        this.showToast("This note changed elsewhere. Your version is saved as a conflict copy.");
      }
      h.epoch = (h.epoch ?? 0) + 1;
      h.version = latest.version;
      h.mtime = latest.modifiedAt;
      noteCopies.set(name, latest.content, latest.version);
      if (onScreen && h === this.cur) {
        if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
        this.dirty = false;
        setMarkdown(ed, latest.content);
        h.shown = latest.content;
      }
    } finally {
      if (onScreen && h === this.cur) this.setEditable(true);
    }
  }

  /** Done with the open note: save its tail, then retitle it, or remove it if it ended up empty. */
  private leave() {
    const h = this.cur, ed = this.editor;
    if (h && ed) {
      this.flush();
      const empty = h.loaded && isBlankNote(ed);
      const touched = h.touched;
      h.touched = false;
      if (empty) {
        // ifEmpty: the server re-checks the file, so a note with text on disk is never removed here.
        void this.enqueue(async () => {
          if (!h.name) return;
          try {
            await this.api("DELETE", `/api/notes/files/${encodeURIComponent(h.name)}?ifEmpty=1`);
            noteCopies.delete(h.name);
          } catch (e) { this.error = errText(e); }
          this.mutGen++;
          void this.loadFiles();
        });
      } else if (touched) {
        this.queueRetitle(h);
      }
    }
    this.cur = null;
    this.syncActive();
  }

  private queueRetitle(h: NoteHandle) {
    void this.enqueue(async () => {
      if (!h.name) return;
      const old = h.name;
      try {
        const out = await this.api<{ name: string }>("POST", "/api/notes/retitle", { name: old });
        if (out.name === old) return;
        h.name = out.name;
        this.selfNames.add(out.name);
        this.renamed.set(old, out.name);
        noteCopies.move(old, out.name);
        if (h === this.cur) this.syncActive();
        this.mutGen++;
        void this.loadFiles();
      } catch (e) {
        this.error = errText(e);
      }
    });
  }

  // ── pin / trash / restore ──────────────────────────────────────────────────

  private get pinnedNames(): string[] {
    return this.files.filter((f) => f.pinned).map((f) => f.name);
  }

  private togglePin(name: string) {
    const f = this.files.find((x) => x.name === name);
    if (!f) return;
    if (!f.pinned) this.pinnedCollapsed = false;
    const rest = this.pinnedNames.filter((n) => n !== name);
    this.setPins(f.pinned ? rest : [name, ...rest]);
  }

  /** Pinned notes in exactly this order, everything else newest first. Optimistic,
   *  then the server gets the whole list (it re-sorts the same way). */
  private setPins(order: string[]) {
    const byName = new Map(this.files.map((f) => [f.name, f]));
    const pinned = order.map((n) => byName.get(n)).filter((f): f is NoteFile => !!f).map((f) => ({ ...f, pinned: true }));
    const rest = this.files.filter((f) => !order.includes(f.name)).map((f) => ({ ...f, pinned: false }))
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
    this.files = [...pinned, ...rest];
    this.mutGen++;
    void this.enqueue(async () => {
      try { await this.api("PUT", "/api/notes/pins", { order: order.map((n) => this.renamed.get(n) ?? n) }); }
      catch (e) { this.error = errText(e); }
      this.mutGen++;
      void this.loadFiles();
    });
  }

  // ── drag: reorder Pinned, drag a note in to pin it, out to unpin ───────────
  // Pointer events, not HTML5 DnD, so it works on touch too. Mouse: the drag
  // starts after a few px of movement, so a plain click still opens the note.
  // Touch: hold ~350ms first; moving before that is a normal scroll. Once a
  // touch drag is live, touchmove is cancelled so the list doesn't scroll.

  private onRowPointerDown(e: PointerEvent, name: string) {
    if (e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY, touch = e.pointerType === "touch";
    let live = false;
    const begin = () => {
      live = true;
      this.dragName = name;
      this.pinnedCollapsed = false;
      this.suppressClick = true;
      if (touch) navigator.vibrate?.(10);
    };
    const timer = touch ? setTimeout(begin, 350) : undefined;
    const blockScroll = (ev: TouchEvent) => { if (live) ev.preventDefault(); };
    const move = (ev: PointerEvent) => {
      if (!live) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        if (touch) { stop(); return; }          // moved before the hold: it's a scroll
        begin();
      }
      this.trackDrop(ev.clientY);
    };
    const up = () => { const was = live; stop(); if (was) this.drop(); };
    const cancel = () => { stop(); this.dragName = null; this.dropAt = null; this.suppressClick = false; };
    const stop = () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchmove", blockScroll);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", blockScroll, { passive: false });
  }

  private trackDrop(y: number) {
    let next: DropAt = null;
    for (const row of this.querySelectorAll<HTMLElement>("[data-drop-row]")) {
      const r = row.getBoundingClientRect();
      if (y < r.top || y > r.bottom) continue;
      next = { name: row.dataset.dropRow || null, pos: y < r.top + r.height / 2 ? "before" : "after" };
      break;
    }
    if (next?.name !== this.dropAt?.name || next?.pos !== this.dropAt?.pos) this.dropAt = next;
  }

  private drop() {
    const from = this.dragName, at = this.dropAt;
    this.dragName = null;
    this.dropAt = null;
    setTimeout(() => { this.suppressClick = false; }, 0);   // after the click this pointerup fires
    if (!from) return;
    const pins = this.pinnedNames;
    if (at && (at.name === null || pins.includes(at.name))) {
      if (at.name === from) return;
      const order = pins.filter((n) => n !== from);
      let i = at.name === null ? order.length : order.indexOf(at.name) + (at.pos === "after" ? 1 : 0);
      if (i < 0) i = order.length;
      order.splice(i, 0, from);
      this.setPins(order);
    } else if (pins.includes(from)) {
      this.setPins(pins.filter((n) => n !== from));         // dragged out of Pinned
    }
  }

  private trashNote(name: string) {
    if (isAboutNote(name, this.files.find((f) => f.name === name)?.blog)) { this.showToast("This note is your website's About page, so it can't be deleted."); return; }
    if (this.cur?.name === name) { this.trashCurrent(); return; }
    this.files = this.files.filter((f) => f.name !== name);
    this.mutGen++;
    void this.enqueue(() => this.doTrash(this.renamed.get(name) ?? name));
  }

  private trashCurrent() {
    const h = this.cur;
    if (!h) return;
    if (isAboutNote(h.name, this.activeBlog)) { this.showToast("This note is your website's About page, so it can't be deleted."); return; }
    this.flush();                              // the trash keeps the latest text
    if (h.name) this.files = this.files.filter((f) => f.name !== h.name);
    this.mutGen++;
    this.closeCurrent();
    void this.enqueue(async () => { if (h.name) await this.doTrash(h.name); });
  }

  private async doTrash(name: string) {
    try {
      const out = await this.api<{ trashed?: string }>("DELETE", `/api/notes/files/${encodeURIComponent(name)}`);
      noteCopies.delete(name);
      const trashed = out.trashed;
      if (trashed) this.showToast("Moved to Recently deleted", () => void this.restore(trashed));
    } catch (e) {
      this.error = errText(e);
    }
    this.mutGen++;
    void this.loadFiles();
  }

  private async restore(trashName: string) {
    this.toast = null;
    try {
      const out = await this.enqueue(() => this.api<{ name: string }>("POST", "/api/notes/restore", { name: trashName }));
      this.selfNames.add(out.name);
      this.mutGen++;
      await this.loadFiles();
      this.open(out.name);
    } catch (e) {
      this.error = errText(e);
    }
  }

  private async openTrash() {
    this.clearSearch();
    this.trashOpen = true;
    try {
      this.trashItems = (await this.api<{ items: TrashItem[] }>("GET", "/api/notes/trash")).items;
    } catch (e) {
      this.error = errText(e);
    }
  }

  private showToast(text: string, undo?: () => void) {
    this.toast = { text, undo };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toast = null; }, 6000);
  }

  // ── search ─────────────────────────────────────────────────────────────────

  private onSearchInput(q: string) {
    this.searchQ = q;
    this.trashOpen = false;
    if (q.trim() && this.wide && this.sidebarHidden) { this.sidebarHidden = false; this.saveSidebar(); }
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (!q.trim()) { this.hits = null; return; }
    this.searchTimer = setTimeout(() => { void this.runSearch(q); }, 180);
  }

  private async runSearch(q: string) {
    try {
      const data = await this.api<{ results: SearchHit[] }>("GET", `/api/notes/search?q=${encodeURIComponent(q)}`);
      if (q === this.searchQ) this.hits = data.results;
    } catch (e) {
      this.error = errText(e);
    }
  }

  private clearSearch() {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchQ = "";
    this.hits = null;
  }

  // ── context for Mana ───────────────────────────────────────────────────────

  private updateViewContext() {
    const name = this.cur?.name;
    const base = name
      ? `Note "${name}" is open in the notes pane (vault path: Notes/${name}). It's a Markdown file. Edit it with Read/Edit/Write and the cockpit re-renders live.`
      : this.cur
        ? "A new note is open in the notes pane. It gets a file under Notes/ once the user has typed something."
        : "The notes list is open in the notes pane; no note is selected.";
    const sel = this.selectionText
      ? ` The user has selected this text: "${this.selectionText.slice(0, 600)}". When they say "this" or ask to rewrite/expand/fix something, they mean the selected passage. Edit that part of the file.`
      : "";
    manaStore.getState().setViewContext({ tool: "notes", summary: base + sel, note: name ?? null });
  }

  // ── editor lifecycle ───────────────────────────────────────────────────────

  override updated() {
    this.paintToolbarPortal();
    if (this.hostReady || this.editor) return;
    const host = this.querySelector<HTMLElement>("#note-host");
    if (!host) return;
    this.hostReady = true;
    void this.mountEditor(host);
  }

  private async mountEditor(host: HTMLElement) {
    notesEditorMod ??= await import("./notes-editor");
    if (!this.isConnected || this.editor) return;
    this.editor = notesEditorMod.createNotesEditor({
      host,
      uploadImage: (f) => this.uploadImage(f),
      onReplaceImage: (target) => { void this.openMedia("body", target); },
      onUpdate: () => this.onEdit(),
      onTransaction: () => {
        this.editorTick++;
        let title = "";
        this.editor?.state.doc.forEach((n) => { if (!title) title = n.textContent.trim(); });
        this.liveTitle = title;
      },
      onSelection: (text) => {
        if (text === this.selectionText) return;
        this.selectionText = text;
        this.updateViewContext();
      },
    });
    const h = this.cur;
    if (h?.name) {
      this.showCached(h);
      void this.loadContent(h);
    }
  }

  /** Paste/drop into the editor: goes through the library (so it shows up
   *  there, deduped), with a progress pill while it travels. */
  private async uploadImage(file: File): Promise<{ url: string; alt: string }> {
    mediaMod ??= await import("./notes-media");
    this.uploading++;
    this.uploadPct = 0;
    try {
      const item = await mediaMod.uploadMedia(file, (pct) => { this.uploadPct = pct; });
      return { url: item.url, alt: item.name };
    } catch (e) {
      this.error = errText(e);
      throw e;
    } finally {
      this.uploading--;
    }
  }

  private async openMedia(purpose: "body" | "featured" = "body", replacement: ImageReplacement | null = null) {
    this.mediaReplacement?.release();
    this.mediaReplacement = replacement;
    this.editor?.commands.blur();
    this.mediaPurpose = purpose;
    this.mediaNote = this.cur;
    this.tbMenu = null;
    try { mediaMod ??= await import("./notes-media"); } catch (e) { this.closeMedia(); this.error = errText(e); return; }
    this.mediaOpen = true;
  }

  private closeMedia() {
    this.mediaOpen = false;
    this.mediaReplacement?.release();
    this.mediaReplacement = null;
  }

  private onMediaInsert(item: MediaItem) {
    const replacement = this.mediaReplacement;
    this.mediaReplacement = null;
    this.mediaOpen = false;
    if (this.mediaNote !== this.cur || !this.cur?.loaded) { replacement?.release(); return; }
    if (this.mediaPurpose === "featured") { void this.saveFeaturedImage(item.url); return; }
    if (!this.editor) { replacement?.release(); return; }
    const caption = item.credit ? {
      type: "paragraph", content: [
        { type: "text", text: "Photo: ", marks: [{ type: "italic" }] },
        { type: "text", text: item.credit.name, marks: [{ type: "italic" }, { type: "link", attrs: { href: item.credit.url } }] },
        { type: "text", text: " on ", marks: [{ type: "italic" }] },
        { type: "text", text: "Pexels", marks: [{ type: "italic" }, { type: "link", attrs: { href: item.credit.page } }] },
      ],
    } : undefined;
    if (replacement) {
      if (!replacement.replace({ src: item.url, alt: item.name }, caption)) this.error = "The original image is no longer available. Select an image and try again.";
      return;
    }
    const chain = this.editor.chain().focus().setImage({ src: item.url, alt: item.name });
    if (caption) chain.insertContent(caption);
    chain.run();
  }

  private async saveFeaturedImage(source: string): Promise<void> {
    if (this.blogBusy || this.tagSaving) return;
    this.tagSaving = true;
    try {
      const handle = await this.savedNote();
      const result = await this.api<{ blog: NoteBlog }>("PATCH", "/api/notes/blog/featured-image", { name: handle.name, source });
      if (handle === this.cur) this.activeBlog = result.blog;
      await this.loadFiles();
      this.showToast(source ? "Featured image selected. Publish or update the blog post to apply it." : "Featured image removed. The first image in the note will be used.");
    } catch (e) { this.showToast(errText(e)); }
    finally { this.tagSaving = false; }
  }

  private toggleSidebar() {
    this.sidebarHidden = !this.sidebarHidden;
    this.saveSidebar();
  }

  // ── dates ──────────────────────────────────────────────────────────────────

  private bucket(ts: number): string {
    const t = ts * 1000;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (t >= today) return "Today";
    if (t >= today - DAY) return "Yesterday";
    if (t >= today - 7 * DAY) return "Previous 7 days";
    if (t >= today - 30 * DAY) return "Previous 30 days";
    const d = new Date(t);
    return d.getFullYear() === now.getFullYear() ? d.toLocaleDateString("en-GB", { month: "long" }) : String(d.getFullYear());
  }

  private dateLabel(ts: number): string {
    const d = new Date(ts * 1000);
    // The public site's Blog lists articles by their date, not by how recent they are.
    const b = import.meta.env.VITE_DEMO ? "" : this.bucket(ts);
    if (b === "Today") return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    if (b === "Yesterday") return b;
    if (b === "Previous 7 days") return d.toLocaleDateString("en-GB", { weekday: "long" });
    const otherYear = d.getFullYear() !== new Date().getFullYear();
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(otherYear ? { year: "numeric" } : {}) });
  }

  // ── render: list side ──────────────────────────────────────────────────────

  /** Wrap search terms in <mark>. */
  private mark(text: string) {
    const terms = this.searchQ.trim().split(/\s+/).filter(Boolean).map(escapeRe);
    if (!terms.length) return text;
    return text.split(new RegExp(`(${terms.join("|")})`, "gi"))
      .map((part, i) => (i % 2 ? html`<mark class="bg-accent-soft text-ink rounded-sm">${part}</mark>` : part));
  }

  /** Apple Notes keeps search top right of the note; the list pane is hidden
   *  on a phone, so there it sits above the list instead. */
  private renderSearch() {
    const q = this.searchQ.trim();
    return html`
      <label class="flex items-center gap-1.5 ${this.wide ? `w-44 ${this.tight ? "min-w-[4.5rem]" : "min-w-[7.5rem]"} shrink` : "flex-1 min-w-0"} h-8 px-3 rounded-full border border-line bg-hover text-muted transition-colors focus-within:bg-surface focus-within:border-accent">
        ${icon("search", "w-3.5 h-3.5 shrink-0")}
        <input data-notes-search type="text" placeholder=${this.noteFilter === "published" ? "Search published" : "Search"} aria-label="Search notes" title=${`Search notes (${MOD_LABEL}Shift+F)`} .value=${this.searchQ}
          class="flex-1 min-w-0 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
          @input=${(e: Event) => this.onSearchInput((e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Escape") this.clearSearch();
            if (e.key === "Enter" && this.hits?.[0]) this.open(this.hits[0].name);
          }} />
        ${q ? html`<button type="button" title="Clear search" aria-label="Clear search" class="shrink-0 text-muted hover:text-ink"
          @click=${() => this.clearSearch()}>${icon("x", "w-3.5 h-3.5")}</button>` : nothing}
      </label>`;
  }

  private renderSidebar() {
    const q = this.searchQ.trim();
    const total = this.files.filter((f) => this.matchesNoteFilter(f.name)).length;
    const hits = this.hits?.filter((h) => this.matchesNoteFilter(h.name)).length;
    return html`
      ${this.wide ? nothing : html`<div class="by-lights [--lead:12px] flex items-center px-3 pt-3 shrink-0">${this.renderSearch()}</div>`}
      <div class="${this.wide ? "by-lights [--lead:16px]" : ""} flex items-center gap-1.5 pl-4 pr-3 pt-3 pb-2 shrink-0">
        ${/* The count is a pill beside the title; "67 notes" under "Notes" said notes twice (2026-11-29). */ ""}
        <div class="flex-1 min-w-0"><div class="${q || this.noteFilter === "published" ? "" : "page-name"} flex items-center gap-1.5">
          <div class="text-sm font-semibold text-ink truncate">${q ? "Search" : this.noteFilter === "published" ? "Published" : "Notes"}</div>
          ${q && hits === undefined
            ? html`<span class="shrink-0 text-xs text-muted" role="status">Searching…</span>`
            : html`<span class="shrink-0 text-[11px] text-muted px-1.5 py-0.5 rounded-full leading-none tabular-nums" style="background:color-mix(in srgb, var(--color-muted) 13%, transparent);"
                role=${q ? "status" : nothing} aria-label=${q ? `Found ${hits} ${hits === 1 ? "note" : "notes"}` : `${total} ${total === 1 ? "note" : "notes"}`}>${q ? hits : total}</span>`}
        </div></div>
        ${/* The globe only switches the list to published articles and back; syncing runs by itself when Notes opens (2026-12-03). */ ""}
        ${this.blogEnabled ? html`<button type="button" aria-pressed=${this.noteFilter === "published"}
            title=${this.noteFilter === "published" ? "Show all notes" : "Show only published articles"} aria-label="Only published articles"
            class="flex items-center justify-center w-8 h-8 shrink-0 rounded-lg ${this.noteFilter === "published" ? "bg-accent-soft text-accent" : "text-muted hover:text-ink hover:bg-hover"}"
            @click=${() => { this.noteFilter = this.noteFilter === "published" ? "all" : "published"; this.clearSearch(); }}>${icon("globe")}</button>` : nothing}
        ${/* On a wide screen New note sits by the search, top right (2026-11-29). */ ""}
        ${this.wide ? nothing : iconBtn("square-pen", NEW_NOTE_LABEL, () => this.newNote(), "text-accent")}
        ${/* Collapse sits on the list itself, at its right edge; once hidden, the note's header shows the button that brings it back (2026-12-03). */ ""}
        ${this.wide ? iconBtn("layout-sidebar", "Hide notes list", () => this.toggleSidebar()) : nothing}
      </div>
      <div class="notes-list-scroll flex-1 min-h-0 overflow-y-auto px-2 pb-2" style="scrollbar-gutter:stable;">
        ${this.trashOpen ? this.renderTrash() : q ? this.renderHits() : this.renderList()}
      </div>
      ${!this.trashOpen && this.trashCount ? html`
        <button type="button" class="flex items-center gap-2 mx-2 mb-2 px-3 py-2 rounded-lg text-xs text-muted hover:text-ink hover:bg-hover shrink-0"
          @click=${() => void this.openTrash()}>
          ${icon("trash-2", "w-3.5 h-3.5")} Recently deleted <span class="ml-auto">${this.trashCount}</span>
        </button>` : nothing}`;
  }

  private groupLabel(label: string, collapsible = false) {
    return collapsible
      ? html`<button type="button" class="notes-group-heading flex items-center justify-between w-full text-left" aria-expanded=${!this.pinnedCollapsed}
          @click=${() => { this.pinnedCollapsed = !this.pinnedCollapsed; }}><span>${label}</span>${icon(this.pinnedCollapsed ? "chevron-right" : "chevron-down", "w-3.5 h-3.5 text-muted")}</button>`
      : html`<h3 class="notes-group-heading">${label}</h3>`;
  }

  private renderList() {
    if (!this.files.length && !this.isDraft) {
      return this.initialized ? html`<div class="px-3 py-8 text-center text-sm text-muted">No notes yet</div>` : nothing;
    }
    const groups: { label: string; items: NoteFile[] }[] = [];
    for (const f of this.files.filter(f => this.matchesNoteFilter(f.name))) {
      // On the public site (the Blog) articles are one plain list, newest first:
      // "Previous 7 days" headings suit a notebook, not a blog (2026-12-06).
      const label = f.pinned ? "Pinned" : import.meta.env.VITE_DEMO ? "" : this.bucket(f.modifiedAt);
      const last = groups[groups.length - 1];
      if (last?.label === label) last.items.push(f);
      else groups.push({ label, items: [f] });
    }
    const dragging = this.files.find((f) => f.name === this.dragName);
    return html`
      ${dragging && !dragging.pinned && !groups.some((g) => g.label === "Pinned") ? html`
        <div data-drop-row=""
          class="mx-1 mt-2 px-3 py-3 rounded-lg border-2 border-dashed text-xs text-center ${this.dropAt?.name === null ? "border-accent text-accent" : "border-line text-muted"}">
          Drop here to pin</div>` : nothing}
      ${this.isDraft ? html`
        <div class="px-3 py-2 mt-1 rounded-lg bg-accent-soft" @contextmenu=${(e: MouseEvent) => this.openDraftMenu(e)}>
          <div class="text-sm font-semibold text-ink leading-snug line-clamp-2 break-words">${this.liveTitle || "New note"}</div>
          <div class="mt-0.5 text-xs text-muted">Now</div>
        </div>` : nothing}
      ${groups.map((g) => html`<section class="notes-list-group">${g.label ? this.groupLabel(g.label, g.label === "Pinned") : nothing}${g.label === "Pinned" && this.pinnedCollapsed ? nothing : g.items.map((f) => this.renderRow(f))}</section>`)}`;
  }

  /** Up/down on a focused row opens the note above or below, like Apple Notes,
   *  instead of scrolling the list. */
  private onRowArrow(e: KeyboardEvent) {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const rows = [...this.querySelectorAll<HTMLButtonElement>("#notes-list .notes-list-row")];
    const next = rows[rows.indexOf(e.currentTarget as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1)];
    e.preventDefault();
    if (!next) return;
    next.focus();
    next.scrollIntoView({ block: "nearest" });
    next.click();
  }

  private renderRow(f: NoteFile) {
    const active = f.name === this.activeName;
    const title = (active ? this.liveTitle : "") || f.title || "Untitled";
    // Drop line: an accent rule on the side of the pinned row the note would land.
    const line = this.dragName && f.pinned && this.dropAt?.name === f.name && this.dragName !== f.name
      ? `box-shadow: inset 0 ${this.dropAt.pos === "before" ? "2px" : "-2px"} 0 var(--accent);` : "";
    return html`
      <div class="group relative select-none rounded-lg ${this.dragName === f.name ? "opacity-40" : ""}"
        style="-webkit-touch-callout:none;${line}"
        data-drop-row=${f.name}
        @contextmenu=${(e: MouseEvent) => this.openRowMenu(e, f.name)}
        @pointerdown=${(e: PointerEvent) => this.onRowPointerDown(e, f.name)}>
        <button type="button" class="notes-list-row w-full text-left rounded-lg ${active ? "bg-accent-soft" : "hover:bg-hover"}"
          aria-current=${active ? "true" : nothing}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) this.openRowMenu(e, f.name); else this.onRowArrow(e); }}
          @click=${(e: MouseEvent) => { if (this.suppressClick) return; (e.currentTarget as HTMLButtonElement).focus({ preventScroll: true }); this.open(f.name); }}>
          <div class="notes-list-title flex items-center gap-1.5 min-w-0"><span class="truncate">${title}</span>${isAboutNote(f.name, f.blog) ? html`<span class="shrink-0 text-accent" title=${ABOUT_TITLE}>${icon("star", "w-3 h-3")}</span>` : f.blog?.url ? html`<span class="shrink-0 ${f.blog.published ? "text-nsc-green" : "text-muted"}" title=${f.blog.published ? "Published on blog" : "Blog draft"}>${icon("globe", "w-3 h-3")}</span>` : nothing}</div>
          <div class="notes-list-preview flex gap-2 min-w-0">
            <span class="shrink-0">${this.dateLabel(f.modifiedAt)}</span>
            <span class="truncate">${f.preview || "No additional text"}</span>
          </div>
        </button>
        <button type="button" aria-label=${`Actions for ${title}`} title="Note actions"
          class="notes-row-menu absolute right-1 top-2 flex items-center justify-center w-7 h-7 rounded-md bg-surface text-muted hover:text-ink hover:bg-hover opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto"
          @pointerdown=${(e: Event) => e.stopPropagation()}
          @click=${(e: MouseEvent) => this.openRowMenu(e, f.name)}>${icon("ellipsis", "w-4 h-4")}</button>
      </div>`;
  }

  private renderHits() {
    if (this.hits === null) return html`<div class="px-3 py-6 text-center text-xs text-muted">Searching…</div>`;
    if (!this.hits.length) return html`<div class="px-3 py-6 text-center text-sm text-muted">No matches</div>`;
    return html`
      ${this.hits.filter(h => this.matchesNoteFilter(h.name)).map((h) => html`
        <button type="button" class="w-full text-left px-3 py-2 rounded-lg ${h.name === this.activeName ? "bg-accent-soft" : "hover:bg-hover"}"
          @click=${() => this.open(h.name)}>
          <div class="text-sm font-semibold text-ink leading-snug line-clamp-2 break-words">${this.mark(h.title || "Untitled")}</div>
          ${h.snippet ? html`<div class="mt-0.5 text-xs text-muted line-clamp-2 break-words">${this.mark(h.snippet)}</div>` : nothing}
        </button>`)}`;
  }

  private renderTrash() {
    return html`
      <button type="button" class="flex items-center gap-0.5 mt-1 px-2 py-1 rounded-md text-xs text-muted hover:text-ink hover:bg-hover"
        @click=${() => { this.trashOpen = false; }}>${icon("chevron-left", "w-3.5 h-3.5")} Notes</button>
      ${this.groupLabel("Recently deleted")}
      <div class="px-3 pb-2 text-xs text-muted">Deleted notes stay here for 30 days.</div>
      ${!this.trashItems.length ? html`<div class="px-3 py-6 text-center text-sm text-muted">Nothing here</div>` : nothing}
      ${this.trashItems.map((t) => html`
        <div class="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-hover">
          <div class="flex-1 min-w-0">
            <div class="text-sm text-ink truncate">${t.title || "Untitled"}</div>
            <div class="text-xs text-muted">${this.dateLabel(t.deletedAt)}</div>
          </div>
          <button type="button" class="shrink-0 px-2 py-1 rounded-md text-xs font-semibold text-accent hover:bg-accent-soft"
            @click=${() => void this.restore(t.name)}>Restore</button>
        </div>`)}`;
  }

  // ── render: note side ──────────────────────────────────────────────────────

  /** The note's side is too narrow to keep its tools in the middle: they start at the left and the search gives way. */
  private get tight(): boolean {
    return this.wide && this.clientWidth - (this.sidebarHidden ? 0 : Math.min(this.sidebarWidth, this.sidebarMaxWidth)) < 500;
  }

  private renderNoteHeader() {
    return html`
      <div data-notes-header class="${this.wide && !this.sidebarHidden ? "" : "by-lights [--lead:12px]"} grid ${this.tight ? "grid-cols-[auto_auto_minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)]"} items-center px-2 sm:px-3 py-2 shrink-0 min-w-0">
        <div class="flex items-center justify-start min-w-0">${this.wide
          ? (this.sidebarHidden ? iconBtn("layout-sidebar", "Show notes list", () => this.toggleSidebar()) : nothing)
          : html`<button type="button" aria-label="Back to notes" class="flex items-center justify-center w-8 h-8 rounded-lg text-accent hover:bg-hover shrink-0"
              @click=${() => this.back()}>${icon("chevron-left")}</button>`}
          ${isAboutNote(this.activeName, this.activeBlog) ? html`<a class="notes-blog-status text-accent" href=${this.activeBlog?.url || nothing} target="_blank" rel="noopener noreferrer"
            title=${ABOUT_TITLE} aria-label="Your website's About page. Open your website">
            ${icon("star", "w-4 h-4")}<span class="notes-blog-status-label">${this.activeBlog?.conflict ? "About page changed" : !this.activeBlog?.published ? "About page, not live yet" : this.blogLocalDirty || this.activeBlog.dirty ? "About page: changes not live" : "Live on About page"}</span></a>`
          : this.activeBlog?.url ? html`<a class="notes-blog-status ${this.activeBlog.published ? "text-nsc-green" : "text-muted"}" href=${this.activeBlog.published ? this.activeBlog.url : nothing} target="_blank" rel="noopener noreferrer"
            aria-label=${this.activeBlog.published ? "Published. Open blog article" : "Blog draft"}
            title=${this.activeBlog.conflict ? "Changed on both sides. Open blog article" : this.blogLocalDirty || this.activeBlog.dirty ? "Unpublished changes. Open blog article" : this.activeBlog.published ? "Published. Open blog article" : "Unpublished. Open blog article"}>
            ${icon("globe", "w-4 h-4")}<span class="notes-blog-status-label">${this.activeBlog.missing ? "Removed" : this.activeBlog.conflict ? "Blog changed" : this.blogLocalDirty || this.activeBlog.dirty ? "Unpublished changes" : this.activeBlog.published ? "Published" : "Blog draft"}</span></a>` : nothing}
          ${/* An article's tags sit beside its status in the top bar, one click to edit. Hidden while tagging
               is parked: the public site shows no tags, so they'd be data nobody sees (2026-12-03). */ ""}
          ${SHOW_TAGS && this.activeBlog && this.activeName ? html`<span data-tb-root class="min-w-0 flex"><button type="button" class="notes-tags-trigger ${this.tbMenu === "tags" ? "bg-hover" : ""}"
              aria-haspopup="dialog" aria-expanded=${this.tbMenu === "tags"} title="Edit tags"
              aria-label=${this.activeBlog.categories.length ? `Tags: ${this.activeBlog.categories.join(", ")}. Edit tags` : "Add tags"}
              @pointerdown=${(e: PointerEvent) => e.preventDefault()}
              @click=${(e: MouseEvent) => { if (this.tbMenu === "tags") { this.closeToolbar(); return; } this.tbTrigger = e.currentTarget as HTMLButtonElement; this.rowMenuPoint = null; void this.openTags(); }}>
              ${icon("tag", "w-3.5 h-3.5 shrink-0")}<span class="truncate">${this.activeBlog.categories.length ? this.activeBlog.categories.join(", ") : "Add tags"}</span></button></span>` : nothing}
        </div>
        ${this.renderToolbar()}
        <div data-tb-root class="flex items-center justify-end gap-1 min-w-0">
          ${this.wide ? nothing : iconBtn("square-pen", NEW_NOTE_LABEL, () => this.newNote(), "text-accent")}
          ${this.editor && (this.activeName || this.isDraft) ? this.renderToolbarTrigger("more", "Note actions", icon("ellipsis")) : nothing}
          ${this.wide ? html`${iconBtn("square-pen", NEW_NOTE_LABEL, () => this.newNote(), "text-accent")}${this.renderSearch()}` : nothing}
        </div>
      </div>`;
  }

  private renderToolbarTrigger(key: NonNullable<CompanionNotes["tbMenu"]>, label: string, content: unknown) {
    return html`
      <button type="button" title=${label} aria-label=${label} aria-haspopup="dialog"
        aria-expanded=${this.tbMenu === key} aria-controls=${this.tbMenu === key ? "notes-toolbar-menu" : nothing}
        class="flex items-center justify-center w-8 h-8 shrink-0 rounded-lg text-ink hover:bg-hover ${this.tbMenu === key ? "bg-hover" : ""}"
        @pointerdown=${(e: PointerEvent) => e.preventDefault()}
        @click=${(e: MouseEvent) => {
          if (this.tbMenu === key) { this.closeToolbar(); return; }
          this.tbTrigger = e.currentTarget as HTMLButtonElement;
          this.rowMenuPoint = null;
          this.tbMenu = key;
          if (e.detail === 0) void this.updateComplete.then(() => this.toolbarPortal?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
        }}>${content}</button>`;
  }

  private renderToolbar() {
    void this.editorTick;
    if (!this.editor || (!this.activeName && !this.isDraft)) return html`<div></div>`;
    const ed = this.editor;
    const tool = (label: string, glyph: string, action: () => void, active = false) => html`
      <button type="button" title=${label} aria-label=${label} aria-pressed=${active}
        class="flex items-center justify-center w-8 h-8 shrink-0 rounded-lg text-ink hover:bg-hover ${active ? "bg-accent-soft text-accent" : ""}"
        @pointerdown=${(e: PointerEvent) => e.preventDefault()}
        @click=${() => { this.closeToolbar(); action(); }}>${icon(glyph)}</button>`;
    return html`<div data-tb-root role="toolbar" aria-label="Note tools" class="flex items-center justify-center gap-1">
      <div class="flex items-center gap-0.5 rounded-full bg-hover px-1">
        ${this.renderToolbarTrigger("format", "Text formatting", html`<span class="text-lg leading-none">Aa</span>`)}
        <div class="flex items-center">
          ${tool("Checklist", "list-todo", () => { ed.chain().focus().toggleTaskList().run(); }, ed.isActive("taskList"))}
          <button type="button" title="List styles" aria-label="List styles" aria-haspopup="dialog"
            aria-expanded=${this.tbMenu === "list"} aria-controls=${this.tbMenu === "list" ? "notes-toolbar-menu" : nothing}
            class="flex items-center justify-center w-4 h-8 shrink-0 rounded-md text-ink hover:bg-hover"
            @pointerdown=${(e: PointerEvent) => e.preventDefault()}
            @click=${(e: MouseEvent) => {
              if (this.tbMenu === "list") { this.closeToolbar(); return; }
              this.tbTrigger = e.currentTarget as HTMLButtonElement;
              this.tbMenu = "list";
              if (e.detail === 0) void this.updateComplete.then(() => this.toolbarPortal?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
            }}>${icon("chevron-down", "w-3 h-3")}</button>
        </div>
        ${tool("Insert table", "table", () => { ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); })}
        ${tool("Images", "image", () => void this.openMedia())}
      </div>
    </div>`;
  }

  private renderToolbarMenu() {
    const ed = this.editor!;
    const run = (fn: () => void) => { this.closeToolbar(); fn(); };
    const btn = (label: string, content: unknown, active: boolean, action: () => void, disabled = false) => html`
      <button type="button" title=${label} aria-label=${label} aria-pressed=${active} ?disabled=${disabled}
        class="flex items-center justify-center w-8 h-8 shrink-0 rounded-md text-sm ${active ? "bg-accent-soft text-accent" : "text-ink hover:bg-hover"} ${disabled ? "opacity-30" : ""}"
        @pointerdown=${(e: PointerEvent) => e.preventDefault()} @click=${() => run(action)}>${content}</button>`;
    const action = (label: string, glyph: string, fn: () => void, disabled = false) => html`
      <button type="button" role=${this.tbMenu === "row" ? "menuitem" : nothing} ?disabled=${disabled} class="flex items-center gap-3 w-full px-2 py-2 text-sm rounded-lg text-left hover:bg-hover ${disabled ? "opacity-30" : ""}"
        @pointerdown=${(e: PointerEvent) => e.preventDefault()} @click=${() => run(fn)}>${icon(glyph)}<span>${label}</span></button>`;
    const group = (label: string, content: unknown) => html`<div class="mb-2 last:mb-0"><div class="px-1 mb-1 text-xs font-medium text-muted">${label}</div><div class="flex flex-wrap gap-1">${content}</div></div>`;
    const align = (a: string) => {
      if (a !== "justify" && alignSelectedImage(ed, a as ImageAlign)) return;
      ed.chain().focus().setTextAlign(a).run();
    };
    let content: unknown = nothing;
    if (this.tbMenu === "format") {
      const heading = ed.isActive("heading", { level: 1 }) ? 1 : ed.isActive("heading", { level: 2 }) ? 2 : ed.isActive("heading", { level: 3 }) ? 3 : 0;
      const imgSelected = ed.isActive("image");
      const curAlign = imgSelected ? String(ed.getAttributes("image").align || "center") : ed.isActive({ textAlign: "center" }) ? "center" : ed.isActive({ textAlign: "right" }) ? "right" : ed.isActive({ textAlign: "justify" }) ? "justify" : "left";
      const curColor = (ed.getAttributes("textStyle").color as string) || null;
      const curHighlight = (ed.getAttributes("highlight").color as string) || null;
      content = html`
        ${group("Style", [0, 1, 2, 3].map((level) => {
          const label = ["Body", "Title", "Heading", "Subheading"][level]!;
          return html`<button type="button" aria-label=${label} aria-pressed=${heading === level}
            class="w-full text-left px-2 py-1 rounded-lg hover:bg-hover ${heading === level ? "bg-accent-soft text-accent" : "text-ink"}"
            style=${`font-size:${[13, 22, 17, 15][level]}px;font-weight:${level ? 600 : 400};`}
            @pointerdown=${(e: PointerEvent) => e.preventDefault()}
            @click=${() => run(() => { (level ? ed.chain().focus().setHeading({ level: level as 1 | 2 | 3 }) : ed.chain().focus().setParagraph()).run(); })}>${label}</button>`;
        }))}
        ${group("Text", html`
          ${btn("Bold (⌘B)", html`<b>B</b>`, ed.isActive("bold"), () => { ed.chain().focus().toggleBold().run(); })}
          ${btn("Italic (⌘I)", html`<i>I</i>`, ed.isActive("italic"), () => { ed.chain().focus().toggleItalic().run(); })}
          ${btn("Underline (⌘U)", html`<u>U</u>`, ed.isActive("underline"), () => { ed.chain().focus().toggleUnderline().run(); })}
          ${btn("Strikethrough", html`<s>S</s>`, ed.isActive("strike"), () => { ed.chain().focus().toggleStrike().run(); })}`)}
        ${group("Blocks", html`
          ${btn("Quote", icon("quote"), ed.isActive("blockquote"), () => { ed.chain().focus().toggleBlockquote().run(); })}
          ${btn("Code block", icon("code"), ed.isActive("codeBlock"), () => { ed.chain().focus().toggleCodeBlock().run(); })}`)}
        ${group("Alignment", ["left", "center", "right", "justify"].map((a) => btn(`Align ${a}`, icon(`align-${a}`), curAlign === a, () => align(a), imgSelected && a === "justify")))}
        ${group("Text color", TEXT_COLORS.map((c) => btn(c.name, html`<span class="flex items-center justify-center w-5 h-5 rounded-full text-xs font-semibold ${c.v ? "text-white" : "text-ink"}" style=${c.v ? `background:${c.v}` : ""}>A</span>`, curColor === c.v, () => { (c.v ? ed.chain().focus().setColor(c.v) : ed.chain().focus().unsetColor()).run(); })))}
        ${group("Highlight", [null, ...HIGHLIGHTS].map((c) => btn(c ? `${c.name} highlight` : "No highlight", html`<span class="w-5 h-5 rounded-md ${c ? "" : "border border-line"}" style=${c ? `background:${c.v}` : ""}></span>`, curHighlight === (c?.v ?? null), () => { (c ? ed.chain().focus().setHighlight({ color: c.v }) : ed.chain().focus().unsetHighlight()).run(); })))}`;
    } else if (this.tbMenu === "list") {
      content = html`
        ${action("Bullet list", "list", () => { ed.chain().focus().toggleBulletList().run(); })}
        ${action("Numbered list", "list-ordered", () => { ed.chain().focus().toggleOrderedList().run(); })}
        ${action("Checklist", "list-todo", () => { ed.chain().focus().toggleTaskList().run(); })}`;
    } else if (this.tbMenu === "more") {
      const pinned = this.files.some((f) => f.name === this.activeName && f.pinned);
      content = html`
        ${action("Undo", "undo-2", () => { ed.chain().focus().undo().run(); }, !ed.can().undo())}
        ${action("Redo", "redo-2", () => { ed.chain().focus().redo().run(); }, !ed.can().redo())}
        ${this.activeName ? action(pinned ? "Unpin" : "Pin", pinned ? "pin-off" : "pin", () => this.togglePin(this.activeName!)) : nothing}
        ${isAboutNote(this.activeName, this.activeBlog) ? html`
          ${action(this.blogBusy ? "Updating…" : "Update About page", "star", () => void this.blogAction("publish"),
            this.blogBusy || !!this.uploading || !this.blogConnected || !this.blogEnabled)}
          ${this.activeBlog?.url ? action("Pull latest from website", "redo-2", () => void this.blogAction("pull"), this.blogBusy) : nothing}`
        : this.blogEnabled ? html`
          ${action(this.blogBusy ? "Publishing…" : this.activeBlog?.published ? "Update blog post" : "Publish to blog", "globe", () => {
            // Going public is the one step a misclick can't take back (RSS readers keep it), so it asks; updates don't.
            if (this.activeBlog?.published) void this.blogAction("publish");
            else this.publishConfirm = this.liveTitle || this.files.find((f) => f.name === this.activeName)?.title || "this note";
          }, this.blogBusy || this.tagSaving || !!this.uploading || !this.blogConnected)}
          ${!this.activeBlog?.published ? action("Save draft to blog", "file-text", () => void this.blogAction("save-draft"), this.blogBusy || this.tagSaving || !!this.uploading || !this.blogConnected) : nothing}
          ${action("Featured image", "image", () => { this.tbMenu = "featured-image"; }, this.blogBusy || this.tagSaving)}
          ${this.activeBlog?.url ? html`
            ${this.activeBlog.published ? action("Unpublish from blog", "eye-off", () => void this.blogAction("unpublish"), this.blogBusy) : nothing}
            ${action("Pull latest from blog", "redo-2", () => void this.blogAction("pull"), this.blogBusy)}
            ${action("Delete article from blog", "trash-2", () => { this.blogDeleteName = this.activeName; })}` : nothing}` : nothing}
        ${!this.activeBlog?.url && !isAboutNote(this.activeName, this.activeBlog) ? action("Delete note", "trash-2", () => this.trashCurrent()) : nothing}
        ${action("Keyboard shortcuts", "type", () => { this.tbMenu = "shortcuts"; })}`;
    }
    if (this.tbMenu === "row" && this.rowMenuName) {
      const name = this.renamed.get(this.rowMenuName) ?? this.rowMenuName;
      const file = this.files.find((f) => f.name === name);
      content = html`
        ${action("Open note", "file-text", () => this.open(name))}
        ${action(file?.pinned ? "Unpin note" : "Pin note", file?.pinned ? "pin-off" : "pin", () => this.togglePin(name))}
        ${action("Duplicate note", "file-text", () => void this.duplicateNote(name), this.duplicating)}
        ${action("Copy note", "file-text", () => void this.copyNote(name))}
        ${action("New note", "square-pen", () => this.newNote())}
        ${isAboutNote(name, file?.blog) ? nothing
          : file?.blog?.url
          ? action("Delete article from blog", "trash-2", () => { this.blogDeleteName = name; })
          : action("Delete note", "trash-2", () => this.trashNote(name))}`;
    }
    if (this.tbMenu === "featured-image") {
      const source = this.activeBlog?.featuredImage;
      content = html`<div class="px-1 text-sm font-semibold mb-2">Featured image</div>
        ${source ? html`<img src=${source} alt="Featured image" class="w-full rounded-lg mb-2" style="max-height:160px;object-fit:cover" />` : nothing}
        ${action(source ? "Change image" : "Choose image", "image", () => void this.openMedia("featured"), this.tagSaving || this.blogBusy)}
        ${source ? action("Remove image", "trash-2", () => void this.saveFeaturedImage(""), this.tagSaving || this.blogBusy) : nothing}
        <p class="px-1 mt-2 text-xs text-muted">Used for the blog preview and sharing. Without one, the first image in the note is used.</p>`;
    }
    if (this.tbMenu === "tags") {
      const selected = this.activeBlog?.categories ?? [];
      const add = (value: string) => { const tag = value.trim(); if (tag && !selected.some(t => t.toLocaleLowerCase() === tag.toLocaleLowerCase())) void this.saveTags([...selected, tag]); };
      content = html`<div class="text-sm font-semibold mb-2">Tags</div>
        <div class="flex flex-wrap gap-1 mb-2">${selected.map(tag => html`<button type="button" class="px-2 py-1 rounded-full bg-accent-soft text-sm" aria-label=${`Remove tag ${tag}`} ?disabled=${this.tagSaving} @click=${() => void this.saveTags(selected.filter(t => t !== tag))}>${tag} ×</button>`)}</div>
        <input type="text" aria-label="Add tag" ?disabled=${this.tagSaving} placeholder="Add tag" class="w-full rounded-lg border border-line px-2 py-1.5 text-base"
          @blur=${(e: FocusEvent) => { const input = e.target as HTMLInputElement; if (input.value.trim()) { add(input.value); input.value = ""; } }} @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); add((e.target as HTMLInputElement).value); (e.target as HTMLInputElement).value = ""; } }} />
        <div class="mt-2 flex flex-wrap gap-1">${this.allBlogTags.filter(t => !selected.includes(t.name)).map(tag => html`<button type="button" class="px-2 py-1 rounded-full text-sm hover:bg-hover" ?disabled=${this.tagSaving} @click=${() => add(tag.name)}>${tag.name}</button>`)}</div>
        ${this.allBlogTags.length ? html`<button type="button" class="mt-2 px-1 text-xs text-muted hover:text-ink" @click=${() => { this.tbMenu = "manage-tags"; }}>Rename tags across articles</button>` : nothing}`;
    }
    if (this.tbMenu === "manage-tags") {
      content = html`<div class="text-sm font-semibold mb-2">Blog tags</div>
        ${this.allBlogTags.length ? this.allBlogTags.map(tag => html`<div class="flex items-center gap-2 mb-2"><input type="text" aria-label=${`Rename tag ${tag.name}`} title="Rename this tag across all blog articles" class="w-full min-w-0 rounded-lg border border-line px-2 py-1 text-base" .value=${tag.name} ?disabled=${this.blogBusy}
          @blur=${(e: FocusEvent) => void this.renameTag(tag.name, (e.target as HTMLInputElement).value)} @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") (e.target as HTMLInputElement).value = tag.name; }} /><span class="text-xs text-muted">${tag.count}</span></div>`)
          : html`<p class="text-sm text-muted">Add tags from an article’s actions menu.</p>`}`;
    }
    if (this.tbMenu === "shortcuts") {
      const rows = [
        ["New note", `${MOD_LABEL}N`], ["Search notes", `${MOD_LABEL}Shift+F`],
        ["Show / hide list", `${MOD_LABEL}\\`], ["Save now", `${MOD_LABEL}S`],
        ["Bold / italic / underline", `${MOD_LABEL}B / I / U`],
        ["Undo", `${MOD_LABEL}Z`], ["Redo", `${MOD_LABEL}Shift+Z`],
        ["Checklist", `${MOD_LABEL}Shift+9`], ["Bullet list", `${MOD_LABEL}Shift+8`],
        ["Numbered list", `${MOD_LABEL}Shift+7`], ["Heading 1, 2, 3", `${MOD_LABEL}Alt+1 / 2 / 3`],
      ];
      content = html`<div class="px-1"><div class="text-sm font-semibold mb-2">Keyboard shortcuts</div>
        <dl class="space-y-2">${rows.map(([label, keys]) => html`<div class="flex items-center justify-between gap-3 text-xs"><dt>${label}</dt><dd class="shrink-0 font-mono text-muted">${keys}</dd></div>`)}</dl>
      </div>`;
    }
    return html`<div @keydown=${this.onToolbarMenuKey}>${content}</div>`;
  }

  /** Above a published article: its date and read time, as the blog showed them.
   *  No photo or name: every article here is the owner's (2026-12-03). */
  private renderArticleMeta() {
    void this.editorTick;
    const file = this.files.find(f => f.name === this.cur?.name);
    if (!isPublishedArticle(file)) return nothing;
    const doc = this.editor?.state.doc;
    const minutes = readingMinutes(doc ? doc.textBetween(0, doc.content.size, " ", " ") : "");
    const seconds = file?.modifiedAt || this.cur?.mtime || 0;
    const date = articleDate(seconds);
    return html`<div class="notes-article-meta">
      ${date ? html`<time datetime=${new Date(seconds * 1000).toISOString()}>${date}</time><span aria-hidden="true">·</span>` : nothing}
      <span>${minutes} min read</span>
    </div>`;
  }

  private renderEmpty() {
    return html`
      <div class="h-full flex flex-col items-center justify-center gap-3">
        <div class="text-sm text-muted">${this.files.length ? "Pick a note, or start a new one." : "No notes yet."}</div>
        <button type="button" class="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold text-accent bg-accent-soft hover:brightness-105"
          @click=${() => this.newNote()}>${icon("square-pen")} New note</button>
      </div>`;
  }

  // The editor host must stay in one fixed spot in this template: Lit would
  // recreate it (and orphan TipTap's view) if it moved between templates, so
  // the two layouts only differ by classes.
  override render() {
    const hasNote = this.activeName !== null || this.isDraft;
    const showList = this.wide ? !this.sidebarHidden : this.view === "list";
    const showNote = this.wide || this.view === "note";
    return html`
      <div class="relative flex flex-1 min-h-0 h-full ${this.dragName ? "cursor-grabbing" : ""}">
        <aside id="notes-list" aria-label="Notes list"
          class="${showList ? "flex" : "hidden"} flex-col min-h-0 ${this.wide ? "shrink-0" : "flex-1 min-w-0"}"
          style=${this.wide ? `width: ${Math.min(this.sidebarWidth, this.sidebarMaxWidth)}px;` : ""}>
          ${this.renderSidebar()}
        </aside>
        ${this.wide ? html`<div class="notes-sidebar-divider group relative flex shrink-0 items-center justify-center w-2 cursor-col-resize select-none touch-none focus-visible:outline-2 focus-visible:outline-accent"
          role="separator" tabindex="0" aria-label="Resize notes list" aria-orientation="vertical"
          aria-controls="notes-list" aria-valuemin="0" aria-valuemax=${this.sidebarMaxWidth}
          aria-valuenow=${this.sidebarHidden ? 0 : Math.min(this.sidebarWidth, this.sidebarMaxWidth)}
          aria-valuetext=${this.sidebarHidden ? "Notes list hidden" : `${Math.round(Math.min(this.sidebarWidth, this.sidebarMaxWidth))} pixels`}
          @pointerdown=${this.onSidebarDown} @pointermove=${this.onSidebarMove}
          @pointerup=${this.onSidebarUp} @pointercancel=${this.onSidebarCancel}
          @lostpointercapture=${this.onSidebarCancel} @dblclick=${this.resetSidebar} @keydown=${this.onSidebarKey}>
          <div class="absolute inset-y-0 left-1/2 w-px bg-line"></div>
          <div class="relative w-[3px] h-12 rounded-full bg-line group-hover:bg-muted group-focus-visible:bg-muted"></div>
        </div>` : nothing}
        <section class="notes-editor-pane ${showNote ? "flex" : "hidden"} flex-col flex-1 min-w-0 min-h-0">
          ${this.renderNoteHeader()}
          ${this.error ? html`<div class="px-4 pt-1 text-xs font-mono" style="color:#c87a3a;">notes error: ${this.error}</div>` : nothing}
          <div class="notes-content-scroll flex-1 min-h-0 overflow-y-auto flex flex-col">
            ${hasNote ? this.renderArticleMeta() : nothing}
            <div id="note-host" class="flex-1 ${hasNote ? "" : "hidden"}"></div>
            ${!hasNote && this.initialized ? this.renderEmpty() : nothing}
          </div>
        </section>
        <sc-dialog label="Publish to the blog?" .open=${this.publishConfirm !== null} @sc-hide=${() => { this.publishConfirm = null; }}>
          <p class="text-sm">“${this.publishConfirm}” will go live on the blog, its home page and RSS feed, and your website within a minute.</p>
          <div slot="footer" class="flex items-center gap-2">
            <button type="button" autofocus class="px-3 py-2 rounded-lg hover:bg-hover text-sm" @click=${() => { this.publishConfirm = null; }}>Cancel</button>
            <button type="button" class="px-3 py-2 rounded-lg bg-accent text-white text-sm" ?disabled=${this.blogBusy} @click=${() => { this.publishConfirm = null; void this.blogAction("publish"); }}>Publish</button>
          </div>
        </sc-dialog>
        <sc-dialog label="Delete blog article" .open=${!!this.blogDeleteName} @sc-hide=${() => { this.blogDeleteName = null; }}>
          <p class="text-sm">Permanently delete this article from the blog? Its local note will move to Recently deleted.</p>
          <div slot="footer" class="flex items-center gap-2">
            <button type="button" class="px-3 py-2 rounded-lg hover:bg-hover text-sm" @click=${() => { this.blogDeleteName = null; }}>Cancel</button>
            <button type="button" class="px-3 py-2 rounded-lg bg-nsc-red text-white text-sm" ?disabled=${this.blogBusy} @click=${() => void this.confirmBlogDelete()}>Delete article</button>
          </div>
        </sc-dialog>
        ${this.mediaOpen ? html`
          <notes-media-library .heading=${this.mediaPurpose === "featured" ? "Featured image" : this.mediaReplacement ? "Replace image" : "Images"} .pickLabel=${this.mediaPurpose === "featured" ? "Select" : this.mediaReplacement ? "Replace" : "Insert"}
            @close=${() => this.closeMedia()}
            @insert=${(e: CustomEvent<MediaItem>) => this.onMediaInsert(e.detail)}></notes-media-library>` : nothing}
        ${this.uploading ? html`
          <div class="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-3 py-1.5 rounded-full border border-line bg-surface shadow-md text-xs text-ink">
            <span class="w-3 h-3 rounded-full border-2 border-accent border-t-transparent animate-spin"></span>
            Uploading ${this.uploading > 1 ? `${this.uploading} images` : "image"}… ${this.uploadPct}%
          </div>` : nothing}
        ${this.toast ? html`
          <div class="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2 rounded-xl bg-ink text-surface text-sm shadow-lg text-center" style="max-width:calc(100% - 2rem)">
            <span>${this.toast.text}</span>
            ${this.toast.undo ? html`<button type="button" class="font-semibold hover:underline" @click=${this.toast.undo}>Undo</button>` : nothing}
          </div>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "companion-notes": CompanionNotes;
  }
}
