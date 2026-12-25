// Notes image library: every image in your notes, most recently used first.
// Click one to insert it at the cursor; upload, drop or paste to add more.
// Ported from an earlier app's Media Library (images only) and built for the slow link
// to the server: images shrink to ≤1600px WebP in the browser before they
// leave, go up as raw bytes with a progress bar, the grid shows ~10KB server
// thumbnails the browser keeps for good, and the list is cached between opens
// (shown at once, refreshed behind it). Loaded lazily with the first open.
// Publisher opens it too: to pick a post image, or to browse its Generated tab
// (images made by Publisher's image generation carry source "generated").

import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { compressImageBlob } from "@/lib/compress-image";
import { openPicture } from "@/lib/picture-viewer";
import { hearsKeys } from "@/lib/desktop";

export type MediaCredit = { source: "pexels"; name: string; url: string; page: string };
export type MediaItem = { id: string; name: string; url: string; thumb: string; width: number; height: number; bytes: number; usedAt: number; source?: "generated"; credit?: MediaCredit };
// A wide cover or a tall portrait shown whole, not cropped to the 4:3 tile:
// cropping cut the words off generated title cards and made them look broken.
const fillsTile = (item: MediaItem) => !item.width || !item.height || Math.abs(item.width / item.height - 4 / 3) < 0.3;
type Tab = "all" | "notes" | "generated" | "pexels";
const TABS: Array<{ key: Tab; label: string }> = [{ key: "all", label: "All" }, { key: "notes", label: "Uploaded" }, { key: "generated", label: "Generated" }, { key: "pexels", label: "Pexels" }];
type StockPhoto = { id: number; alt: string; width: number; height: number; thumb: string; credit: MediaCredit };
type Upload = { key: number; name: string; preview: string; pct: number; error?: string };
type ImageAspect = "1:1" | "4:5" | "1.91:1";
type GenerationJob = { id: string; status: "running" | "done" | "failed"; prompt: string; aspect: ImageAspect; item?: MediaItem; error?: string };

/** The library as last seen, so reopening it never waits on the network. */
let cache: MediaItem[] | null = null;

/** Drop the cached list, e.g. after the server added a generated image. */
export function forgetMediaCache(): void {
  cache = null;
}

const icon = (n: string, cls = "w-4 h-4") => html`<sc-icon name="lucide-${n}" class=${cls}></sc-icon>`;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isImage = (f: File) => f.type.startsWith("image/");

/** A clipboard image is always "image.png", so a paste is named for when it
 *  happened instead (the library's rule). Other files drop their extension. */
function libraryName(file: File, now = new Date()): string {
  const base = file.name.replace(/\.[^.]+$/, "").trim();
  if (base && !/^image$/i.test(base)) return base;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `Pasted ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}`;
}

/** The image files a paste carries, or none when it's really text: copying
 *  spreadsheet cells or a Word paragraph puts a picture of them on the
 *  clipboard beside the text, and the person meant the text. */
export function pastedImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []).filter(isImage);
  if (!files.length || (data.getData("text/plain") ?? "").trim()) return [];
  return files;
}

/** Shrink, then POST the raw bytes with upload progress (fetch can't report
 *  it). Same bytes as an existing image come back as that image. `large` sends
 *  more of it, and the server keeps a copy sharp enough for a whole screen. */
export async function uploadMedia(file: File, onProgress?: (pct: number) => void, large = false): Promise<MediaItem> {
  const blob = file.type === "image/gif" ? file : await (large ? compressImageBlob(file, 2560, 0.8) : compressImageBlob(file, 1600, 0.85));
  const item = await new Promise<MediaItem>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/media");
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", blob.type || file.type);
    xhr.setRequestHeader("x-file-name", encodeURIComponent(libraryName(file)));
    if (large) xhr.setRequestHeader("x-keep-large", "1");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        let message = `Could not upload “${file.name}” (${Math.ceil(file.size / 1024)} KB). Server returned ${xhr.status}.`;
        try { message = (JSON.parse(xhr.responseText) as { error?: string }).error || message; } catch { /* use the upload context */ }
        reject(new Error(message)); return;
      }
      try { resolve((JSON.parse(xhr.responseText) as { item: MediaItem }).item); } catch (e) { reject(e); }
    };
    xhr.onerror = () => reject(new Error("upload failed, check the connection"));
    xhr.send(blob);
  });
  if (cache) cache = [item, ...cache.filter((i) => i.id !== item.id)];
  return item;
}

@customElement("notes-media-library")
export class NotesMediaLibrary extends TailwindElement {
  @property() tab: Tab = "all";
  @property() heading = "Images";
  @property() pickLabel = "Insert";
  /** Browsing, not picking: a tile opens the full image instead of inserting it. */
  @property({ type: Boolean }) browse = false;
  /** Choosing for a whole screen: what's added here keeps a larger copy, and a new picture starts out wide. */
  @property({ type: Boolean }) large = false;
  @state() private items: MediaItem[] = cache ?? [];
  @state() private loaded = cache !== null;
  @state() private uploads: Upload[] = [];
  @state() private dragDepth = 0;
  @state() private renaming: string | null = null;
  @state() private confirm: { item: MediaItem; usedIn: string[] } | null = null;
  @state() private error: string | null = null;
  @state() private stockQuery = "";
  @state() private stock: StockPhoto[] = [];
  @state() private stockMore = false;
  @state() private stockLoading = false;
  @state() private importing: number | null = null;
  @state() private canGenerate = false;
  @state() private imagePrompt = "";
  @state() private imageAspect: ImageAspect = "1:1";
  @state() private generation: GenerationJob | null = null;
  @state() private startingGeneration = false;
  private generationPoll?: ReturnType<typeof setTimeout>;
  private stockPage = 1;
  private seq = 0;

  private onPaste = (e: ClipboardEvent): void => {
    const files = pastedImages(e.clipboardData);
    if (!files.length || !hearsKeys(this)) return;
    e.preventDefault();
    this.addFiles(files);
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !hearsKeys(this)) return;
    if (this.confirm) this.confirm = null;
    else if (this.renaming) this.renaming = null;
    else this.close();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("paste", this.onPaste);
    window.addEventListener("keydown", this.onKey);
    if (this.large) this.imageAspect = "1.91:1";
    void this.refresh();
    void this.readGeneration();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("paste", this.onPaste);
    window.removeEventListener("keydown", this.onKey);
    clearTimeout(this.generationPoll);
    for (const u of this.uploads) URL.revokeObjectURL(u.preview);
  }

  override updated(changed: PropertyValues) {
    if (changed.has("renaming") && this.renaming) {
      this.querySelector<HTMLInputElement>("[data-rename]")?.focus();
    }
  }

  private async api<T>(method: string, url: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await fetch(url, {
      method,
      credentials: "include",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json() as T & { error?: string };
    if (!res.ok && res.status !== 409) throw new Error(data.error || `${res.status}`);
    return { status: res.status, data };
  }

  private applyGeneration(job: GenerationJob | null) {
    const previous = this.generation;
    this.generation = job;
    clearTimeout(this.generationPoll);
    if (job?.status === "running") {
      this.imagePrompt = job.prompt;
      this.imageAspect = job.aspect;
      if (this.isConnected) this.generationPoll = setTimeout(() => void this.readGeneration(), 2500);
    } else if (job?.status === "done" && job.item && (previous?.status === "running" || this.startingGeneration)) {
      this.items = [job.item, ...this.items.filter((i) => i.id !== job.item!.id)];
      cache = this.items;
      this.error = null;
    } else if (job?.status === "failed") {
      this.imagePrompt ||= job.prompt;
      this.error = job.error || "Image generation failed. Try again.";
    } else if (previous?.status === "running") {
      this.error = "Generation was interrupted by a server restart. Try again.";
    }
  }

  private async readGeneration() {
    try {
      const { data } = await this.api<{ available: boolean; job: GenerationJob | null }>("GET", "/api/media/generate");
      if (!this.isConnected) return;
      this.canGenerate = data.available;
      this.applyGeneration(data.job);
    } catch (e) {
      if (!this.isConnected) return;
      this.error = errText(e);
      if (this.generation?.status === "running") this.generationPoll = setTimeout(() => void this.readGeneration(), 5000);
    }
  }

  private async generate() {
    if (!this.imagePrompt.trim() || this.startingGeneration || this.generation?.status === "running") return;
    this.startingGeneration = true;
    this.error = null;
    try {
      const { data } = await this.api<{ job: GenerationJob }>("POST", "/api/media/generate", { prompt: this.imagePrompt.trim(), aspect: this.imageAspect, large: this.large });
      this.applyGeneration(data.job);
    } catch (e) {
      this.error = errText(e);
      // A lost response may still have started a job. Recover before allowing a retry.
      await this.readGeneration();
    } finally {
      this.startingGeneration = false;
    }
  }

  private renderGenerator() {
    const busy = this.startingGeneration || this.generation?.status === "running";
    return html`
      <form class="mb-3 flex flex-col gap-2" @submit=${(e: Event) => { e.preventDefault(); void this.generate(); }}>
        <label for="media-image-prompt" class="text-sm font-medium text-ink">Describe your image</label>
        <textarea id="media-image-prompt" rows="3" maxlength="4000" .value=${this.imagePrompt} ?disabled=${busy}
          class="w-full resize-none px-3 py-2 rounded-lg border border-line bg-surface text-base text-ink outline-none focus:border-accent"
          placeholder="What would you like to create?"
          @input=${(e: Event) => { this.imagePrompt = (e.target as HTMLTextAreaElement).value; }}></textarea>
        <div class="flex flex-wrap items-center gap-2">
          <div class="flex items-center gap-0.5 rounded-lg bg-hover p-0.5" role="group" aria-label="Image shape">
            ${([ ["1:1", "Square"], ["4:5", "Portrait"], ["1.91:1", "Landscape"] ] as const).map(([aspect, label]) => html`
              <button type="button" aria-pressed=${this.imageAspect === aspect} ?disabled=${busy}
                class="px-2.5 py-1 rounded-md text-sm ${this.imageAspect === aspect ? "bg-surface text-ink" : "text-muted hover:text-ink"}"
                @click=${() => { this.imageAspect = aspect; }}>${label}</button>`)}
          </div>
          <div class="flex-1"></div>
          <button type="submit" ?disabled=${busy || !this.imagePrompt.trim()}
            class="ml-auto flex items-center justify-center gap-1.5 h-9 w-32 rounded-lg text-sm font-semibold text-white bg-accent disabled:opacity-50">
            ${icon("sparkles")} ${busy ? "Generating…" : "Generate"}
          </button>
        </div>
      </form>`;
  }

  private async refresh() {
    try {
      const { data } = await this.api<{ items: MediaItem[] }>("GET", "/api/media");
      cache = data.items;
      this.items = data.items;
      this.loaded = true;
    } catch (e) {
      this.error = errText(e);
    }
  }

  private close() {
    this.dispatchEvent(new CustomEvent("close"));
  }

  private insert(item: MediaItem) {
    this.dispatchEvent(new CustomEvent<MediaItem>("insert", { detail: item }));
    cache = [item, ...(cache ?? this.items).filter((i) => i.id !== item.id)];
    void this.api("PATCH", `/api/media/${item.id}`, { used: true }).catch(() => { /* order only */ });
  }

  /** Pexels search. A new query starts over; "more" appends the next page. */
  private async searchStock(more = false) {
    const q = this.stockQuery.trim();
    if (!q || this.stockLoading) return;
    this.stockLoading = true;
    this.error = null;
    try {
      const page = more ? this.stockPage + 1 : 1;
      const res = await fetch(`/api/media/pexels?q=${encodeURIComponent(q)}&page=${page}`, { credentials: "include" });
      const data = await res.json() as { photos?: StockPhoto[]; hasMore?: boolean; error?: string };
      if (!res.ok) throw new Error(data.error || `${res.status}`);
      this.stock = more ? [...this.stock, ...(data.photos ?? [])] : data.photos ?? [];
      this.stockMore = !!data.hasMore;
      this.stockPage = page;
    } catch (e) {
      this.error = errText(e);
    } finally {
      this.stockLoading = false;
    }
  }

  /** The server downloads the photo into the library, then it inserts like any other image. */
  private async importStock(photo: StockPhoto) {
    if (this.importing !== null) return;
    this.importing = photo.id;
    this.error = null;
    try {
      const { data } = await this.api<{ item: MediaItem; error?: string }>("POST", "/api/media/pexels", { id: photo.id });
      this.items = [data.item, ...this.items.filter((i) => i.id !== data.item.id)];
      this.insert(data.item);
    } catch (e) {
      this.error = errText(e);
    } finally {
      this.importing = null;
    }
  }

  private renderStock() {
    return html`
      <form class="flex items-center gap-2 mb-3" @submit=${(e: Event) => { e.preventDefault(); void this.searchStock(); }}>
        <input type="search" placeholder="Search free photos on Pexels" aria-label="Search Pexels" .value=${this.stockQuery}
          class="flex-1 min-w-0 h-8 px-3 rounded-lg border border-line bg-surface text-base sm:text-sm text-ink outline-none focus:border-accent"
          @input=${(e: Event) => { this.stockQuery = (e.target as HTMLInputElement).value; }} />
        <button type="submit" class="h-8 px-3 rounded-lg text-sm font-semibold text-accent bg-accent-soft hover:brightness-105" ?disabled=${this.stockLoading}>Search</button>
      </form>
      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-3 gap-y-2">
        ${this.stock.map((p) => html`
          <div class="group min-w-0">
            <button type="button" class="relative block w-full aspect-[4/3] overflow-hidden rounded-lg bg-hover hover:ring-2 hover:ring-accent/50 outline-none"
              title=${`${this.pickLabel} ${p.alt || "photo"} by ${p.credit.name}`} aria-label=${`${this.pickLabel} ${p.alt || "photo"} by ${p.credit.name}`}
              ?disabled=${this.importing !== null} @click=${() => void this.importStock(p)}>
              <img src=${p.thumb} alt="" loading="lazy" decoding="async" class="w-full h-full object-cover ${this.importing === p.id ? "opacity-50" : ""}" />
              ${this.importing === p.id ? html`<span class="absolute inset-0 flex items-center justify-center"><span class="w-5 h-5 rounded-full border-2 border-white border-t-transparent animate-spin"></span></span>` : nothing}
            </button>
            <div class="mt-1 px-0.5 text-xs text-muted truncate">${p.credit.name}</div>
          </div>`)}
        ${this.stockLoading ? [0, 1, 2, 3].map(() => html`<div class="aspect-[4/3] rounded-lg bg-hover animate-pulse"></div>`) : nothing}
      </div>
      ${this.stockMore && !this.stockLoading ? html`<div class="mt-3 text-center"><button type="button" class="px-3 py-1.5 rounded-lg text-sm text-muted hover:text-ink hover:bg-hover" @click=${() => void this.searchStock(true)}>Load more</button></div>` : nothing}
      ${!this.stock.length && !this.stockLoading ? html`<div class="py-8 text-center text-sm text-muted">Search for a photo. Picking one adds it to your library.</div>` : nothing}
      <div class="mt-3 text-center text-xs text-muted"><a class="hover:text-ink underline" href="https://www.pexels.com" target="_blank" rel="noopener">Photos provided by Pexels</a></div>`;
  }

  private pickFiles() {
    this.querySelector<HTMLInputElement>("#media-file-input")?.click();
  }

  private addFiles(files: File[]) {
    for (const file of files.filter(isImage)) {
      const key = ++this.seq;
      // Local preview straight away; the bytes are still on their way to Austria.
      this.uploads = [...this.uploads, { key, name: libraryName(file), preview: URL.createObjectURL(file), pct: 0 }];
      void uploadMedia(file, (pct) => this.patchUpload(key, { pct }), this.large)
        .then((item) => {
          this.items = [item, ...this.items.filter((i) => i.id !== item.id)];
          this.dropUpload(key);
        })
        .catch((e) => this.patchUpload(key, { error: errText(e) }));
    }
  }

  private patchUpload(key: number, patch: Partial<Upload>) {
    this.uploads = this.uploads.map((u) => (u.key === key ? { ...u, ...patch } : u));
  }

  private dropUpload(key: number) {
    const u = this.uploads.find((x) => x.key === key);
    if (u) URL.revokeObjectURL(u.preview);
    this.uploads = this.uploads.filter((x) => x.key !== key);
  }

  private async rename(item: MediaItem, name: string) {
    this.renaming = null;
    const next = name.trim();
    if (!next || next === item.name) return;
    this.items = this.items.map((i) => (i.id === item.id ? { ...i, name: next } : i));
    cache = this.items;
    try { await this.api("PATCH", `/api/media/${item.id}`, { name: next }); }
    catch (e) { this.error = errText(e); void this.refresh(); }
  }

  /** First ask the server; if notes still show the image it answers with their
   *  titles and we confirm before deleting for real. */
  private async deleteItem(item: MediaItem, force = false) {
    try {
      const { status, data } = await this.api<{ usedIn?: string[] }>("DELETE", `/api/media/${item.id}${force ? "?force=1" : ""}`);
      if (status === 409) { this.confirm = { item, usedIn: data.usedIn ?? [] }; return; }
      this.confirm = null;
      this.items = this.items.filter((i) => i.id !== item.id);
      cache = this.items;
    } catch (e) {
      this.error = errText(e);
    }
  }

  // ── drag files onto the panel ──────────────────────────────────────────────
  // dragenter/leave fire for every child crossed, so a depth counter tells
  // "still over the panel" from "left it".

  private isFileDrag(e: DragEvent) {
    return Array.from(e.dataTransfer?.types ?? []).includes("Files");
  }

  private onDragEnter(e: DragEvent) {
    if (!this.isFileDrag(e)) return;
    e.preventDefault();
    this.dragDepth++;
  }

  private onDragLeave(e: DragEvent) {
    if (!this.isFileDrag(e)) return;
    this.dragDepth = Math.max(0, this.dragDepth - 1);
  }

  private onDrop(e: DragEvent) {
    if (!this.isFileDrag(e)) return;
    e.preventDefault();
    this.dragDepth = 0;
    this.addFiles(Array.from(e.dataTransfer?.files ?? []));
  }

  // ── render ─────────────────────────────────────────────────────────────────

  private renderTile(item: MediaItem) {
    const tileBtn = "flex items-center justify-center w-7 h-7 rounded-md bg-black/55 text-white";
    return html`
      <div class="group min-w-0">
        <div class="relative aspect-[4/3] overflow-hidden rounded-lg bg-hover hover:ring-2 hover:ring-accent/50">
          <button type="button" class="block w-full h-full outline-none" title=${this.browse ? `Open ${item.name}` : `${this.pickLabel} ${item.name}`} aria-label=${this.browse ? `Open ${item.name}` : `${this.pickLabel} ${item.name}`}
            @click=${() => { if (this.browse) openPicture(item.url, item.name); else this.insert(item); }}>
            <img src=${item.thumb} alt="" loading="lazy" decoding="async"
              class="w-full h-full ${fillsTile(item) ? "object-cover" : "object-contain"} transition-transform duration-200 group-hover:scale-[1.03]" />
          </button>
          <div class="absolute right-1.5 top-1.5 flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            <button type="button" title="Rename" aria-label="Rename" class="${tileBtn} hover:bg-black/75"
              @click=${() => { this.renaming = item.id; }}>${icon("pen", "w-3.5 h-3.5")}</button>
            <button type="button" title="Delete" aria-label="Delete" class="${tileBtn} hover:bg-red-600"
              @click=${() => void this.deleteItem(item)}>${icon("trash-2", "w-3.5 h-3.5")}</button>
          </div>
        </div>
        ${this.renaming === item.id ? html`
          <input type="text" .value=${item.name} data-rename
            class="mt-1 w-full px-1.5 py-0.5 rounded-md border border-accent bg-surface text-xs text-ink outline-none"
            @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === "Enter") void this.rename(item, (e.target as HTMLInputElement).value);
              if (e.key === "Escape") { e.stopPropagation(); this.renaming = null; }
            }}
            @blur=${(e: Event) => void this.rename(item, (e.target as HTMLInputElement).value)} />`
        : html`<div class="mt-1 px-0.5 text-xs text-muted truncate" title=${item.name}
            @dblclick=${() => { this.renaming = item.id; }}>${item.name}</div>`}
      </div>`;
  }

  private renderUpload(u: Upload) {
    return html`
      <div class="min-w-0">
        <div class="relative aspect-[4/3] overflow-hidden rounded-lg bg-hover">
          <img src=${u.preview} alt="" class="w-full h-full object-cover ${u.error ? "opacity-30" : "opacity-60"}" />
          ${u.error ? html`
            <div class="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center">
              <span class="text-xs font-semibold text-[#c0392b]">${u.error}</span>
              <button type="button" class="text-xs text-muted hover:text-ink underline" @click=${() => this.dropUpload(u.key)}>Dismiss</button>
            </div>`
          : html`
            <div class="absolute inset-x-2 bottom-2 h-1.5 rounded-full bg-black/20 overflow-hidden">
              <span class="block h-full rounded-full bg-accent transition-[width]" style="width:${Math.max(6, u.pct)}%"></span>
            </div>`}
        </div>
        <div class="mt-1 px-0.5 text-xs text-muted truncate">${u.name}</div>
      </div>`;
  }

  override render() {
    const shown = this.items.filter((i) => this.tab === "all" || (this.tab === "generated") === (i.source === "generated"));
    const stock = this.tab === "pexels";
    const count = shown.length;
    const showCount = this.loaded && !stock;
    const showGenerate = this.canGenerate && this.tab !== "generated";
    return html`
      <div class="absolute inset-0 z-30 flex items-center justify-center p-2 sm:p-4" style="background:rgba(0,0,0,0.35);"
        @click=${() => this.close()}
        @dragover=${(e: DragEvent) => { if (this.isFileDrag(e)) e.preventDefault(); }}
        @drop=${(e: DragEvent) => { if (this.isFileDrag(e)) e.preventDefault(); }}>
        <div class="relative flex flex-col w-full max-w-3xl h-full max-h-[40rem] rounded-2xl border border-line bg-surface shadow-2xl overflow-hidden"
          @click=${(e: Event) => e.stopPropagation()}
          @dragenter=${(e: DragEvent) => this.onDragEnter(e)}
          @dragleave=${(e: DragEvent) => this.onDragLeave(e)}
          @drop=${(e: DragEvent) => this.onDrop(e)}>
          <div class="flex flex-wrap sm:flex-nowrap items-center gap-2 px-4 py-3 border-b border-line shrink-0">
            <div class="text-sm font-semibold text-ink">${this.heading}</div>
            <span class="text-xs text-muted tabular-nums text-center shrink-0 ${showCount ? "" : "invisible"}" style="width:4ch"
              aria-hidden=${!showCount} aria-label=${showCount ? `${count} images` : nothing}>${count > 999 ? "999+" : count}</span>
            <div class="flex items-center gap-0.5 sm:ml-2 order-last sm:order-none w-full sm:w-auto" role="tablist">
              ${TABS.map((t) => html`<button type="button" role="tab" aria-selected=${this.tab === t.key}
                class="px-2.5 py-1 rounded-full text-xs ${this.tab === t.key ? "bg-active text-ink font-semibold" : "text-muted hover:text-ink"}"
                @click=${() => { this.tab = t.key; }}><span class="tab-label" data-label=${t.label}>${t.label}</span></button>`)}
            </div>
            <div class="flex-1"></div>
            <button type="button" aria-label="Generate" aria-hidden=${!showGenerate} tabindex=${showGenerate ? 0 : -1} ?disabled=${!showGenerate}
              class="flex items-center justify-center gap-1.5 h-8 w-8 sm:w-auto sm:px-3 shrink-0 rounded-lg text-sm text-accent hover:bg-accent-soft ${showGenerate ? "" : "invisible pointer-events-none"}"
              @click=${() => { this.tab = "generated"; void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>("#media-image-prompt")?.focus()); }}>${icon("sparkles")}<span class="hidden sm:inline">Generate</span></button>
            <button type="button" class="flex items-center gap-1.5 h-8 px-3 rounded-lg text-sm font-semibold text-accent bg-accent-soft hover:brightness-105"
              @click=${() => this.pickFiles()}>${icon("image-plus")} Upload</button>
            <button type="button" title="Close" aria-label="Close" class="flex items-center justify-center w-8 h-8 rounded-lg text-muted hover:text-ink hover:bg-hover"
              @click=${() => this.close()}>${icon("x")}</button>
          </div>
          ${this.error ? html`<div role="alert" class="px-4 pt-2 text-sm" style="color:#c87a3a;">${this.error}</div>` : nothing}
          <input id="media-file-input" type="file" accept="image/*" multiple class="hidden"
            @change=${(e: Event) => {
              const input = e.target as HTMLInputElement;
              this.addFiles(Array.from(input.files ?? []));
              input.value = "";
            }} />
          <div class="flex-1 min-h-0 overflow-y-auto p-3" style="scrollbar-gutter:stable;">
            ${this.tab === "generated" && this.canGenerate ? this.renderGenerator() : nothing}
            ${stock ? this.renderStock() : html`
            <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-3 gap-y-2">
              ${this.generation?.status === "running" && (this.tab === "all" || this.tab === "generated") ? html`
                <div class="min-w-0" role="status" aria-live="polite">
                  <div class="aspect-[4/3] rounded-lg bg-hover flex flex-col items-center justify-center gap-2 px-3 text-center text-muted">
                    ${icon("sparkles", "w-5 h-5")}<span class="text-sm">Creating your image…</span>
                    <span class="text-xs">You can close this window.</span>
                  </div>
                  <div class="mt-1 px-0.5 text-xs text-muted truncate">${this.generation.prompt}</div>
                </div>` : nothing}
              ${this.tab !== "generated" ? html`<button type="button"
                class="flex flex-col items-center justify-center gap-1 aspect-[4/3] rounded-lg border-2 border-dashed border-line px-3 text-center text-muted hover:border-accent hover:text-ink hover:bg-hover"
                @click=${() => this.pickFiles()}>
                ${icon("image-plus", "w-5 h-5")}
                <span class="text-xs font-semibold">Upload</span>
                <span class="text-[0.7rem]">or drop / paste here</span>
              </button>` : nothing}
              ${this.uploads.map((u) => this.renderUpload(u))}
              ${!this.loaded ? [0, 1, 2].map(() => html`<div class="aspect-[4/3] rounded-lg bg-hover animate-pulse"></div>`) : nothing}
              ${shown.map((i) => this.renderTile(i))}
            </div>
            ${this.loaded && !count && !this.uploads.length && this.generation?.status !== "running" ? html`
              <div class="py-8 text-center text-sm text-muted">${this.tab === "generated"
                ? (this.canGenerate ? "Describe an image above to create one." : "No generated images yet.")
                : "No images yet. Upload, drop or paste an image here."}</div>` : nothing}`}
          </div>
          ${this.confirm ? html`
            <div class="flex items-center gap-3 px-4 py-3 border-t border-line bg-surface shrink-0">
              <div class="flex-1 min-w-0 text-xs text-ink">
                <span class="font-semibold">Delete “${this.confirm.item.name}”?</span>
                <span class="text-muted">Used in ${this.confirm.usedIn.join(", ")}. These places will show a broken image.</span>
              </div>
              <button type="button" class="shrink-0 px-3 py-1.5 rounded-lg text-sm text-muted hover:text-ink hover:bg-hover"
                @click=${() => { this.confirm = null; }}>Cancel</button>
              <button type="button" class="shrink-0 px-3 py-1.5 rounded-lg text-sm font-semibold text-white" style="background:#c0392b;"
                @click=${() => void this.deleteItem(this.confirm!.item, true)}>Delete</button>
            </div>` : nothing}
          ${this.dragDepth > 0 ? html`
            <div class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-accent"
              style="background:color-mix(in srgb, var(--accent) 7%, var(--surface));">
              <div class="flex flex-col items-center gap-2 text-accent">${icon("image-plus", "w-6 h-6")}<span class="text-sm font-semibold">Drop images to upload</span></div>
            </div>` : nothing}
        </div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "notes-media-library": NotesMediaLibrary;
  }
}
