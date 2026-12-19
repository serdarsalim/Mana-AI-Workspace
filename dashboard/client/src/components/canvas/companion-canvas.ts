// Companion canvas — renders (and lets you edit) HTML fragments from the
// vault's apps/companion/canvas/ (the server's canvasRootFor). Owner-only (the API rejects non-owners and the
// shell hides the Canvas chip).
//
// Each page = one .html FRAGMENT (no <html>/<head>/<style>) using the cockpit's
// own utility classes. The mana agent reads/edits these files with its Read/Edit
// tools; the human edits them in place with the Edit toggle, which runs a
// CanvasEditor over a live copy — drag/resize/group SVG objects, double-click
// text to retype it, insert images — then saves back to the same file. Both
// edit one artifact.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { CanvasEditor, type SelInfo } from "./canvas-editor";
import { compressImage } from "@/lib/compress-image";

type CanvasFile = { name: string; sizeBytes: number; modifiedAt: number };
const EMPTY_SEL: SelInfo = {
  count: 0, canGroup: false, canUngroup: false, canUndo: false, canRedo: false,
  labels: [], fill: null, stroke: null, opacity: 1,
};

@customElement("companion-canvas")
export class CompanionCanvas extends TailwindElement {
  @state() private files: CanvasFile[] = [];
  @state() private activeName: string | null = null;
  @state() private content: string = "";
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private saving = false;
  @state() private menuOpen = false;          // page dropdown
  @state() private confirmName: string | null = null; // page pending delete (modal)
  @state() private creating = false;          // new-page dialog
  @state() private createError: string | null = null;

  // ── edit mode (one mode: arrange objects + edit text) ──────────────────────
  @state() private editing = false;
  @state() private editDirty = false;
  @state() private editSel: SelInfo = EMPTY_SEL;
  @state() private editMenu: { x: number; y: number } | null = null; // right-click menu pos

  private pollTimer?: ReturnType<typeof setInterval>;
  private initialized = false;        // first file list received
  private activeMtime = 0;            // mtime of the active page we loaded
  private editPopulated = false;      // edit host has been seeded with content
  private editor?: CanvasEditor;      // active editing controller

  /** Edit mode holds reloads + page switches (an in-progress mutation). */
  private get busy() { return this.editing; }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadFiles();
    document.addEventListener("ops-event", this.onOpsEvent as EventListener);
    document.addEventListener("visibilitychange", this.onVisibility);
    document.addEventListener("paste", this.onPaste);
    // Poll so agent edits / new pages appear without a manual reload.
    this.pollTimer = setInterval(() => { void this.loadFiles(); }, 4000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("ops-event", this.onOpsEvent as EventListener);
    document.removeEventListener("visibilitychange", this.onVisibility);
    document.removeEventListener("paste", this.onPaste);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.editor?.detach();
  }

  private onOpsEvent = () => {
    if (this.busy) return;             // don't clobber an in-progress edit
    if (this.activeName) void this.loadContent(this.activeName);
    void this.loadFiles();
  };

  private onVisibility = () => {
    if (document.visibilityState === "visible" && this.activeName && !this.busy) {
      void this.loadContent(this.activeName);
    }
  };

  private async loadFiles() {
    if (this.busy) return;             // hold reloads while editing
    try {
      const res = await fetch("/api/canvas/files", { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}`);
      const data = await res.json() as { files: CanvasFile[] };
      const prev = new Set(this.files.map((f) => f.name));
      this.files = data.files;

      if (!this.initialized) {
        this.initialized = true;
        if (!this.activeName && data.files[0]) this.select(data.files[0].name);
        return;
      }
      // A page that wasn't here before just appeared (agent created it) → open it.
      const appeared = data.files.filter((f) => !prev.has(f.name));
      if (appeared.length) {
        const newest = appeared.reduce((a, b) => (b.modifiedAt > a.modifiedAt ? b : a));
        this.select(newest.name);
        return;
      }
      // Active page vanished → fall back to the first remaining.
      if (this.activeName && !data.files.some((f) => f.name === this.activeName)) {
        if (data.files[0]) this.select(data.files[0].name);
        else { this.activeName = null; this.content = ""; }
        return;
      }
      // Active page edited in place (by the agent) → reload it.
      if (this.activeName) {
        const cur = data.files.find((f) => f.name === this.activeName);
        if (cur && cur.modifiedAt > this.activeMtime) void this.loadContent(this.activeName);
      }
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  private async loadContent(name: string) {
    this.loading = true;
    this.error = null;
    try {
      const res = await fetch(`/api/canvas/files/${encodeURIComponent(name)}`, { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}`);
      const data = await res.json() as { content: string; modifiedAt: number };
      this.content = data.content;
      this.activeMtime = data.modifiedAt ?? 0;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.content = "";
    } finally {
      this.loading = false;
    }
  }

  private select(name: string) {
    this.menuOpen = false;
    if (this.busy) return;             // ignore switches mid-edit
    this.activeName = name;
    this.updateViewContext();
    void this.loadContent(name);
  }

  /** Tell Mana which page is open and — crucially — what the user has selected,
   *  so "make this bigger / recolor these" resolves to the right <g data-obj>. */
  private updateViewContext() {
    if (!this.activeName) return;
    const base = `Canvas page "${this.activeName}" is open (apps/companion/canvas/${this.activeName}).`;
    const labels = this.editing ? this.editSel.labels : [];
    const sel = labels.length
      ? ` The user is in Edit mode and has selected: ${labels.join(", ")}. When they say "this", "these", "it", or "them", they mean these object(s) — edit the matching <g data-obj="…"> in the file.`
      : this.editing ? " The user is in Edit mode (nothing selected yet)." : "";
    manaStore.getState().setViewContext({ tool: "canvas", summary: base + sel });
  }

  // ── edit mode ──────────────────────────────────────────────────────────────
  private startEditing() {
    if (!this.activeName) return;
    this.editPopulated = false;
    this.editDirty = false;
    this.editSel = EMPTY_SEL;
    this.editMenu = null;
    this.editing = true;
    this.updateViewContext();
  }

  private teardownEditing() {
    this.editor?.detach();
    this.editor = undefined;
    this.editing = false;
    this.editPopulated = false;
    this.editDirty = false;
    this.editSel = EMPTY_SEL;
    this.editMenu = null;
    this.updateViewContext();
  }

  private cancelEditing() {
    this.teardownEditing();
    if (this.activeName) void this.loadContent(this.activeName); // discard, reload from disk
  }

  private async saveEditing() {
    if (!this.editor || !this.activeName) { this.teardownEditing(); return; }
    this.editor.flushText();                 // commit any in-progress text edit
    this.editor.consolidate();               // collapse stacked transforms → clean markup
    const edited = this.editor.serialize();
    this.saving = true;
    try {
      const res = await fetch(`/api/canvas/files/${encodeURIComponent(this.activeName)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: edited }),
      });
      if (!res.ok) throw new Error(`${res.status}`);
      const out = await res.json() as { modifiedAt?: number };
      this.content = edited;
      this.activeMtime = out.modifiedAt ?? this.activeMtime;
      this.teardownEditing();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.saving = false;
    }
  }

  private runMenu(action: () => void) {
    action();
    this.editMenu = null;
  }

  private openImagePicker() {
    this.querySelector<HTMLInputElement>("#canvas-img-input")?.click();
  }

  private onImageChosen(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ""; // allow re-picking the same file
    if (file) void this.insertImageFromFile(file);
  }

  /** Compress → upload as a real file → drop into the drawing. Shared by the
   *  picker and clipboard paste. The .html keeps a short /api/uploads/… URL,
   *  not a base64 blob the agent has to read. */
  private async insertImageFromFile(file: File) {
    if (!this.editor) return;
    try {
      const dataUrl = await compressImage(file, 1400, 0.82);
      const res = await fetch("/api/upload", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dataUrl }),
      });
      if (!res.ok) throw new Error(`upload ${res.status}`);
      const { url } = await res.json() as { url: string };
      const dim = await new Promise<{ w: number; h: number }>((resolve) => {
        const im = new Image();
        im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
        im.onerror = () => resolve({ w: 1, h: 1 });
        im.src = url;
      });
      this.editor.insertImage(url, dim.w, dim.h);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  /** Paste an image straight onto the canvas (Edit mode only; text edits pass through). */
  private onPaste = (e: ClipboardEvent) => {
    if (!this.editing || !this.editor || this.editor.isEditingText()) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const it of items) {
      if (it.type.startsWith("image/")) {
        const file = it.getAsFile();
        if (file) { e.preventDefault(); void this.insertImageFromFile(file); return; }
      }
    }
  };

  // Seed the edit host once on entry and wire the controller over it. The host
  // has no Lit bindings, so re-renders won't wipe the user's in-progress work.
  override updated() {
    if (this.editing && !this.editPopulated) {
      const scroll = this.querySelector<HTMLElement>("#edit-scroll");
      const wrap = this.querySelector<HTMLElement>("#edit-host");
      if (scroll && wrap) {
        wrap.innerHTML = this.content;
        this.editPopulated = true;
        this.editor = new CanvasEditor(
          scroll, wrap,
          () => { if (!this.editDirty) this.editDirty = true; },
          (info) => { this.editSel = info; this.updateViewContext(); },
          (pos) => { this.editMenu = pos; },
        );
        this.editor.attach();
      }
    }
  }

  private requestDelete() {
    if (this.busy || !this.activeName) return;
    this.menuOpen = false;
    this.confirmName = this.activeName;
  }

  private async confirmDeleteNow() {
    const name = this.confirmName;
    this.confirmName = null;
    if (!name) return;
    if (this.editing) this.teardownEditing(); // deleting the page ends its edit session
    try {
      const res = await fetch(`/api/canvas/files/${encodeURIComponent(name)}`, { method: "DELETE", credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}`);
      await this.loadFiles();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private labelFor(name: string): string {
    return name.replace(/\.html?$/i, "").replace(/[-_]/g, " ");
  }

  private openCreate() {
    if (this.busy) return;
    this.menuOpen = false;
    this.createError = null;
    this.creating = true;
  }

  private async createPageNow() {
    const input = this.querySelector<HTMLInputElement>("#new-page-name");
    const slug = (input?.value || "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!slug) { this.createError = "Enter a name (letters, numbers, dashes)."; return; }
    const name = `${slug}.html`;
    if (this.files.some((f) => f.name.toLowerCase() === name)) { this.createError = "A page with that name already exists."; return; }
    const starter = `<div class="space-y-3"><h2 class="text-lg font-semibold text-ink">${this.labelFor(name)}</h2><p class="text-muted">Click Edit to write here, or ask Mana to fill it in.</p></div>`;
    try {
      const res = await fetch(`/api/canvas/files/${encodeURIComponent(name)}`, {
        method: "PUT", credentials: "include",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ content: starter }),
      });
      if (!res.ok) throw new Error(`${res.status}`);
      this.creating = false;
      await this.loadFiles();
      this.select(name);
    } catch (e) {
      this.createError = e instanceof Error ? e.message : String(e);
    }
  }

  private renderToolbar() {
    if (!this.editing) {
      return html`
        <button type="button" title="New page" class="px-2 py-1 rounded text-xs font-mono text-muted hover:text-ink" @click=${this.openCreate}>+ page</button>
        ${this.activeName ? html`
          <button type="button" title="Edit: move/resize/group objects, type on text, insert images" class="px-2 py-1 rounded text-xs font-mono text-muted hover:text-ink" @click=${this.startEditing}>✎ edit</button>` : nothing}`;
    }
    const sel = this.editSel;
    const tool = (label: string, title: string, enabled: boolean, run: () => void) => html`
      <button type="button" title=${title} ?disabled=${!enabled}
        class="px-1.5 py-1 rounded text-xs font-mono ${enabled ? "text-muted hover:text-ink" : "opacity-30"}"
        @click=${run}>${label}</button>`;
    const sep = html`<span class="w-px h-4 bg-line mx-1"></span>`;
    return html`
      <span class="text-[0.65rem] font-mono text-muted mr-1 hidden lg:inline">click · 2×click drills in / edits text · ⇧click multi · drag/corners · ⌫ del</span>
      ${tool("↶", "Undo (⌘Z)", sel.canUndo, () => this.editor?.undo())}
      ${tool("↷", "Redo (⌘⇧Z)", sel.canRedo, () => this.editor?.redo())}
      ${sep}
      <button type="button" title="Insert image (or just paste one)" class="px-2 py-1 rounded text-xs font-mono text-muted hover:text-ink" @click=${this.openImagePicker}>🖼 image</button>
      ${sep}
      ${tool("⊞ group", "Group selection (⌘G)", sel.canGroup, () => this.editor?.groupSelection())}
      ${tool("⊟ ungroup", "Ungroup (⇧⌘G)", sel.canUngroup, () => this.editor?.ungroupSelection())}
      ${sep}
      <button type="button" title="Delete page" class="px-2 py-1 rounded text-xs font-mono text-muted hover:text-[#c87a3a]"
        @click=${() => { this.confirmName = this.activeName; }}>🗑</button>
      ${sep}
      <button type="button" class="px-2 py-1 rounded text-xs font-mono text-muted hover:text-ink" @click=${this.cancelEditing}>Cancel</button>
      <button type="button" class="px-2.5 py-1 rounded text-xs font-mono bg-hover text-ink font-semibold ${this.editDirty ? "" : "opacity-50"}" @click=${() => void this.saveEditing()}>
        ${this.saving ? "Saving…" : "Save"}
      </button>`;
  }

  /** Style row shown when something is selected: fill, stroke, opacity. */
  private renderInspector() {
    if (!this.editing || !this.editSel.count) return nothing;
    const s = this.editSel;
    const swatch = (label: string, prop: "fill" | "stroke", val: string) => html`
      <label class="flex items-center gap-1.5 text-muted">${label}
        <input type="color" .value=${val}
          class="w-6 h-6 rounded border border-line bg-transparent cursor-pointer p-0"
          @input=${(e: Event) => { this.editor?.styleSnapshot(); this.editor?.setStyle(prop, (e.target as HTMLInputElement).value); }}
          @change=${() => this.editor?.endStyle()} /></label>`;
    return html`
      <div class="flex items-center gap-4 px-3 sm:px-4 py-1.5 border-b border-line text-xs font-mono shrink-0">
        ${swatch("fill", "fill", s.fill ?? "#888888")}
        ${swatch("stroke", "stroke", s.stroke ?? "#000000")}
        <label class="flex items-center gap-1.5 text-muted">opacity
          <input type="range" min="0" max="1" step="0.05" .value=${String(s.opacity)} class="w-20 cursor-pointer"
            @input=${(e: Event) => { this.editor?.styleSnapshot(); this.editor?.setStyle("opacity", (e.target as HTMLInputElement).value); }}
            @change=${() => this.editor?.endStyle()} />
          <span class="w-8 text-right tabular-nums">${Math.round(s.opacity * 100)}%</span></label>
        <span class="ml-auto text-muted truncate max-w-[45%]" title=${s.labels.join(", ")}>${s.labels.join(", ")}</span>
      </div>`;
  }

  override render() {
    const activeLabel = this.activeName ? this.labelFor(this.activeName) : "no pages yet";
    return html`
      <div class="flex items-center gap-2 px-3 sm:px-4 pt-3 pb-2 border-b border-line shrink-0">
        <!-- workspace mode toggle -->
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" title="Notes" aria-label="Notes" class="p-1.5 rounded-md text-muted hover:text-ink"
            @click=${() => this.dispatchEvent(new CustomEvent("workspace-mode", { detail: { mode: "notes" }, bubbles: true, composed: true }))}>
            <sc-icon name="lucide-file-text" class="w-4 h-4"></sc-icon>
          </button>
          <button type="button" title="Canvas" aria-label="Canvas" class="p-1.5 rounded-md bg-hover text-ink">
            <sc-icon name="lucide-palette" class="w-4 h-4"></sc-icon>
          </button>
        </div>

        <!-- page dropdown -->
        <div class="relative shrink-0">
          <button
            type="button"
            ?disabled=${this.busy || this.files.length === 0}
            class="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-mono bg-hover text-ink ${this.busy ? "opacity-40" : "hover:brightness-110"}"
            @click=${() => { this.menuOpen = !this.menuOpen; }}
          >
            <span>${activeLabel}</span>
            <span class="opacity-60 text-[0.65rem]">▾</span>
          </button>
          ${this.menuOpen
            ? html`
                <div class="absolute z-30 mt-1 left-0 min-w-[12rem] max-h-72 overflow-y-auto rounded-lg border border-line bg-surface shadow-lg py-1">
                  ${this.files.map(
                    (f) => html`
                      <button
                        type="button"
                        class="block w-full text-left px-3 py-1.5 text-xs font-mono ${this.activeName === f.name ? "bg-hover text-ink font-semibold" : "text-muted hover:text-ink hover:bg-hover"}"
                        @click=${() => this.select(f.name)}
                      >${this.labelFor(f.name)}</button>
                    `,
                  )}
                </div>`
            : nothing}
        </div>

        <div class="ml-auto flex items-center gap-1 shrink-0">${this.renderToolbar()}</div>
      </div>

      ${this.renderInspector()}

      ${this.error
        ? html`<div class="px-4 pt-3 text-xs font-mono" style="color:#c87a3a;">canvas error: ${this.error}</div>`
        : nothing}

      ${this.editing
        ? html`
            <div id="edit-scroll" class="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
              <input id="canvas-img-input" type="file" accept="image/*" class="hidden"
                     @change=${(e: Event) => void this.onImageChosen(e)} />
              <div id="edit-host" style="touch-action:none;user-select:none;"></div>
            </div>`
        : html`
            <div class="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
              ${this.loading && !this.content
                ? html`<div class="text-muted text-xs font-mono">loading…</div>`
                : this.content
                  ? unsafeHTML(this.content)
                  : nothing}
            </div>`}

      <!-- click-away layer for the dropdown -->
      ${this.menuOpen ? html`<div class="fixed inset-0 z-20" @click=${() => { this.menuOpen = false; }}></div>` : nothing}

      <!-- right-click menu (z-order + delete) -->
      ${this.editing && this.editMenu
        ? html`
            <div class="fixed inset-0 z-40" @pointerdown=${() => { this.editMenu = null; }} @contextmenu=${(e: Event) => e.preventDefault()}></div>
            <div class="fixed z-50 min-w-[10rem] rounded-lg border border-line bg-surface shadow-xl py-1 text-sm"
                 style="left:${this.editMenu.x}px; top:${this.editMenu.y}px;"
                 @pointerdown=${(e: Event) => e.stopPropagation()}>
              <button type="button" class="block w-full text-left px-3 py-1.5 text-ink hover:bg-hover" @click=${() => this.runMenu(() => this.editor?.bringToFront())}>Bring to front</button>
              <button type="button" class="block w-full text-left px-3 py-1.5 text-ink hover:bg-hover" @click=${() => this.runMenu(() => this.editor?.sendToBack())}>Send to back</button>
              <div class="h-px bg-line my-1"></div>
              <button type="button" class="block w-full text-left px-3 py-1.5 hover:bg-hover" style="color:#c0392b;" @click=${() => this.runMenu(() => this.editor?.deleteSelected())}>Delete</button>
            </div>`
        : nothing}

      <!-- new page dialog -->
      ${this.creating
        ? html`
            <div class="fixed inset-0 z-40 flex items-center justify-center" style="background:rgba(0,0,0,0.5);" @click=${() => { this.creating = false; }}>
              <div class="w-[22rem] max-w-[90vw] rounded-xl border border-line bg-surface p-5 shadow-2xl" @click=${(e: Event) => e.stopPropagation()}>
                <div class="text-ink font-semibold mb-3">New page</div>
                <input id="new-page-name" type="text" placeholder="page name (e.g. roadmap)" autofocus
                  class="w-full px-3 py-2 rounded-lg bg-hover text-ink text-sm border border-line outline-none mb-2"
                  @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.createPageNow(); if (e.key === "Escape") this.creating = false; }} />
                ${this.createError ? html`<div class="text-xs mb-2" style="color:#c87a3a;">${this.createError}</div>` : nothing}
                <div class="flex justify-end gap-2 mt-2">
                  <button type="button" class="px-3 py-1.5 rounded-lg text-sm text-muted hover:text-ink hover:bg-hover" @click=${() => { this.creating = false; }}>Cancel</button>
                  <button type="button" class="px-3 py-1.5 rounded-lg text-sm font-semibold bg-hover text-ink" @click=${() => void this.createPageNow()}>Create</button>
                </div>
              </div>
            </div>`
        : nothing}

      <!-- delete confirmation dialog -->
      ${this.confirmName
        ? html`
            <div class="fixed inset-0 z-40 flex items-center justify-center" style="background:rgba(0,0,0,0.5);" @click=${() => { this.confirmName = null; }}>
              <div class="w-[20rem] max-w-[90vw] rounded-xl border border-line bg-surface p-5 shadow-2xl" @click=${(e: Event) => e.stopPropagation()}>
                <div class="text-ink font-semibold mb-1">Delete this page?</div>
                <div class="text-muted text-sm mb-4">“${this.labelFor(this.confirmName)}” will be permanently removed. This can't be undone.</div>
                <div class="flex justify-end gap-2">
                  <button type="button" class="px-3 py-1.5 rounded-lg text-sm text-muted hover:text-ink hover:bg-hover" @click=${() => { this.confirmName = null; }}>Cancel</button>
                  <button type="button" class="px-3 py-1.5 rounded-lg text-sm font-semibold text-white" style="background:#c0392b;" @click=${() => void this.confirmDeleteNow()}>Delete</button>
                </div>
              </div>
            </div>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "companion-canvas": CompanionCanvas;
  }
}
