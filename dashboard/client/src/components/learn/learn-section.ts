// Learn: one path is one island. Every chapter is an islet, every stop a house he walks to; what he has done is lit, and
// the day breaks as he gets on. The page draws this from the path alone, so a new path needs nothing built for it.
//
// Here: what is open, what is saved, and the name tags over the picture. The picture itself is a look (look.ts), a stop's
// screen is one of stops/, and whatever is counted there comes back as an Outcome (kit.ts).
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { chapterOf, nextPrize, PATHS_FULL, pathsFull, standing, stopsOf, type Chapter, type LearnPath, type Look, type Standing, type Stop, type Try } from "@shared/learn-path";
import type { LearnPaths, LearnPathSummary, LearnPathView, OpsAction } from "@shared/types";
import { TailwindElement } from "@/base/tailwind-element";
import { hearsKeys, onFrontPage, watchFront } from "@/lib/desktop";
import { infoTip } from "@/components/ui/info-tip";
import { openMenu } from "@/components/ui/open-menu";
import { sayOnScreen } from "@/store/on-screen";
import { takes, today, wants } from "./due";
import { ask, calm, type Outcome } from "./kit";
import { rowsOf } from "./layout";
import type { Island, IslandMap, IslandState } from "./look";
import { KIND, loadPictures } from "./pictures";
import { plainLook } from "./plain-look";
import { hush } from "./play";
import { resultOf } from "./result";
import "./bag";
import "./new-path";
import "./proof";
import "./stops/cards";
import "./stops/do";
import "./stops/order";
import "./stops/pick";
import "./stops/sort";
import "./stops/speak";
import "./stops/spot";
import "./stops/talk";
import "./stops/teach";
import "./stops/watch";
import "./learn.css";

type Sheet = "paths" | "new" | "proof" | "bag";
const AGAIN_MS = 4000;         // how often the page looks whether Claude is done writing

const number = (s: string): number => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const lookOf = (s: Stop): Look | undefined => "planned" in s ? undefined : s.kind === "talk" || s.kind === "pick" ? s.who.look : s.kind === "speak" ? s.to[0] : undefined;
const mapOf = (path: LearnPath, id: number): IslandMap => ({ seed: number(path.title) + id, islets: path.chapters.map((c) => ({ id: c.id, ...(c.land ? { land: c.land } : {}), places: c.stops.map((s) => { const look = lookOf(s); return { id: s.id, kind: s.kind, ...(look ? { look } : {}) }; }) })) });
const planned = (c: Chapter): boolean => c.stops.some((s) => "planned" in s);

/** No path yet, or one that Claude is still writing: a shore with the first house on it. */
const SHORE: IslandMap = { seed: 11, islets: [{ id: "shore", land: "meadow", places: [{ id: "first", kind: "cards" }] }] };

/** How high a pin is, with some air above it, at each distance (learn.css). The next stop's pin is the big one. */
const PIN = { far: 32, mid: 38, near: 48 }, NEXT = { far: 46, mid: 46, near: 48 };

@customElement("learn-section")
export class LearnSection extends TailwindElement {
  @state() private all: LearnPaths | null = null;
  @state() private view: LearnPathView | null = null;
  @state() private problem = "";
  /** The chapter that is open in the panel, and the stop in it. */
  @state() private chapter: string | null = null;
  @state() private stop: string | null = null;
  @state() private step = 0;
  /** The try that was just made. saved: it reached Mana. */
  @state() private made: { outcome: Outcome; tried: Try | null; failed?: string } | null = null;
  @state() private sheet: Sheet | null = null;
  @state() private prize: Chapter | null = null;
  /** The path he just put away, and its place in the list: the row stays there, with an Undo. */
  @state() private gone: { row: LearnPathSummary; at: number } | null = null;
  @state() private busy = false;
  private island: Island | null = null;
  private drawn = "";          // the map that is drawn, so that only another one is drawn anew
  private dark = false;        // something is done whose lamps haven't come on yet, because the panel covers the island
  private zoom: keyof typeof PIN = "far";
  private run = 0;             // counts how often a stop was opened: each time is a fresh screen
  private tags: HTMLElement[] = [];
  private timer = 0;
  private stopFront: (() => void) | null = null;
  private sizes = new ResizeObserver(() => this.cover());
  private shape = new ResizeObserver(() => { clearTimeout(this.settling); this.settling = window.setTimeout(() => void this.draw(), 250); });
  private settling = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    this.dataset["picture"] = "";   // the window's corner shows the island, not paper
    document.addEventListener("visibilitychange", this.seen);
    window.addEventListener("keydown", this.key); document.addEventListener("ops-event", this.told);
    this.stopFront = watchFront(this, this.seen); this.shape.observe(this);
    void loadPictures(); void this.load();
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("visibilitychange", this.seen);
    window.removeEventListener("keydown", this.key); document.removeEventListener("ops-event", this.told);
    this.stopFront?.(); this.sizes.disconnect(); this.shape.disconnect(); clearTimeout(this.settling); clearTimeout(this.timer); this.island?.stop(); this.island = null; this.drawn = "";
  }

  // ── What Mana knows ──
  /** quiet: something changed elsewhere, so nothing is said when it fails and he isn't pulled out of a stop. */
  private async load(quiet = false): Promise<void> {
    if (!quiet) this.problem = "";
    try {
      const all = await ask<LearnPaths>("/api/learn/paths"); this.all = all; if (quiet && this.stop) return;
      if (quiet && all.open?.id !== this.view?.id) { this.leave(); this.sheet = null; }
      this.show(all.open); if (!all.open && !(quiet && this.sheet)) this.sheet = all.paths.length || this.gone ? "paths" : "new";
    } catch (e) { if (!quiet) this.problem = (e as Error).message; }
  }
  /** Mana's chat changed a path (the server's learn-chat.ts). */
  private told = (e: Event): void => { const o = (e as CustomEvent<OpsAction>).detail; if (o?.action === "refresh" && o.learn) void this.load(true); };
  /** Puts a path on the page, and keeps looking while Claude writes on it. */
  private show(view: LearnPathView | null): void {
    // An agent may have changed the path since it was opened: whoever stands at something it has lost steps back.
    const has = view?.id === this.view?.id ? view?.path?.chapters : undefined;
    if (this.chapter && !has?.some((c) => c.id === this.chapter)) this.leave(); else if (this.stop && !has?.some((c) => c.stops.some((s) => s.id === this.stop))) this.back();
    this.view = view; clearTimeout(this.timer);
    if (view && (view.status === "writing" || view.writing)) this.timer = window.setTimeout(() => void this.look(view.id), AGAIN_MS);
  }
  private async look(id: number): Promise<void> {
    try { const view = await ask<LearnPathView>(`/api/learn/paths/${id}`); if (this.view?.id === id) this.show(view); }
    catch { this.timer = window.setTimeout(() => void this.look(id), AGAIN_MS * 2); }
  }
  private open = async (id: number): Promise<void> => { this.leave(); this.sheet = null; try { this.show(await ask<LearnPathView>(`/api/learn/paths/${id}`)); } catch (e) { this.problem = (e as Error).message; } };
  private started = (e: CustomEvent<LearnPathView>): void => { this.leave(); this.sheet = null; this.show(e.detail); void this.list(); };
  private async list(): Promise<void> { try { this.all = await ask<LearnPaths>("/api/learn/paths"); } catch { /* the old list is still right enough */ } }
  private async putAway(row: LearnPathSummary): Promise<void> {
    const at = this.all!.paths.indexOf(row);
    try { await ask(`/api/learn/paths/${row.id}`, "DELETE"); this.gone = { row, at }; await this.load(); } catch (e) { this.problem = (e as Error).message; }
  }
  private async bringBack(id: number): Promise<void> {
    try { const view = await ask<LearnPathView>(`/api/learn/paths/${id}/back`, "POST", {}); this.gone = null; this.show(view); await this.list(); } catch (e) { this.problem = (e as Error).message; }
  }
  /** Has Claude write a chapter that is only planned so far. quiet: nobody waits for it yet. */
  private async write(chapter: string, quiet = false): Promise<void> {
    const v = this.view; if (!v || v.writing) return;
    try { this.show(await ask<LearnPathView>(`/api/learn/paths/${v.id}/chapters/${chapter}`, "POST", {})); } catch (e) { if (!quiet) this.view = { ...v, error: (e as Error).message }; }
  }

  private get path(): LearnPath | null { return this.view?.path ?? null; }
  private get tries(): Try[] { return this.view?.tries ?? []; }
  private get where(): Standing | null { return this.path ? standing(this.path, this.tries) : null; }
  private get people(): string[] { return [...new Set(this.tries.filter((t) => t.who).map((t) => t.who!).reverse())].slice(0, 6); }
  private stopOf(id: string | null): Stop | undefined { return this.path && id ? stopsOf(this.path).find((s) => s.id === id) : undefined; }

  // ── The island ──
  private state(): IslandState {
    if (!this.path) return { lit: { first: .35 }, at: "first", day: .12 };
    const w = this.where!, lit = { ...w.lit }, all = stopsOf(this.path!); if (w.next) lit[w.next.id] = Math.max(.35, lit[w.next.id] ?? 0);
    return { lit, at: this.stop ?? w.next?.id ?? all.at(-1)!.id, day: .12 + .88 * w.share ** .8 };
  }
  private async draw(): Promise<void> {
    const path = this.path, v = this.view; if (!path && !this.all) return;
    const canvas = document.createElement("canvas"), sea = this.querySelector(".ln-sea"); if (!sea?.clientHeight) return;
    const map = path && v ? mapOf(path, v.id) : SHORE, of = JSON.stringify(map), is = of + JSON.stringify(rowsOf(map, sea.clientWidth / sea.clientHeight)); if (is === this.drawn) return;
    // The same path in a window of another shape: the old island stays until the new one is ready.
    const old = this.drawn.startsWith(of) ? this.island : null; this.drawn = is;
    if (old) sea.append(canvas); else { this.island?.stop(); this.island = null; sea.replaceChildren(canvas); }
    const o = { canvas, map, state: this.state(), still: calm(), tap: (id: string) => void this.go(id), frame: this.frame };
    const look = await loadPictures(); if (this.drawn !== is || !this.isConnected) return;
    // a browser without 3D still gets its island, a flat one
    const island = await look.island(o).catch((e: unknown) => { console.warn("Learn's island couldn't be drawn, showing the flat one", e); const flat = document.createElement("canvas"); sea.replaceChildren(flat); return plainLook.island({ ...o, canvas: flat }); });
    if (this.drawn !== is || !this.isConnected) { island.stop(); canvas.remove(); return; }
    if (old) { old.stop(); while (sea.children.length > 1) sea.firstElementChild!.remove(); }
    this.island = island; this.cover(); island.view(this.chapter ?? "all", true); this.seen(); this.requestUpdate(); sea.classList.add("here");
  }
  /** After every picture: the tags follow their houses. */
  private frame = (): void => {
    const i = this.island; if (!i) return;
    let zoom = 1;
    const put = (el: HTMLElement, x: number, y: number, seen: boolean) => { el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; el.style.visibility = seen ? "" : "hidden"; };
    let pins: { x: number; top: number }[] = [];
    // the tags come chapter by chapter, first the pins and then the sign: it goes above the pins it would cover
    for (const el of this.tags) {
      const p = i.spot(el.dataset["at"]!), sign = el.classList.contains("sign"); zoom = p.zoom;
      if (!sign) pins.push({ x: p.x, top: p.y - (el.firstElementChild!.classList.contains("next") ? NEXT : PIN)[this.zoom] });
      put(el, p.x, sign ? Math.min(p.y, ...pins.filter((q) => Math.abs(q.x - p.x) < 96).map((q) => q.top)) : p.y, p.seen); if (sign) pins = [];
    }
    const near = zoom > 1.55 ? "near" : zoom > .8 ? "mid" : "far", root = this.querySelector<HTMLElement>(".ln"); if (root && this.zoom !== near) root.dataset["zoom"] = this.zoom = near;
  };
  /** The part of the picture under the panel doesn't count: the island moves beside it, or above it on a phone. */
  private cover(): void {
    // Where they lie in the page, not where they are drawn: the window and the panel may still be sliding in.
    const [root, p, next] = [".ln", ".ln-panel", ".ln-next"].map((s) => this.querySelector<HTMLElement>(s)); if (!root || !this.island) return;
    const w = root.clientWidth, h = root.clientHeight, wide = p && p.offsetWidth < w * .7;
    // under the card at the bottom may be shore, but no house. At the top is the bar, and the first signs below it.
    this.island.cover(wide ? p.offsetLeft + p.offsetWidth : 0, p && !wide ? Math.min(h - p.offsetTop, h * .8) : next ? (h - next.offsetTop) * .7 : 0, this.chapter ? 60 : 148); this.frame();
  }
  /** Does the panel hide the island? On a phone it does. */
  private get over(): boolean { const root = this.querySelector(".ln")?.clientWidth ?? 0; return !!this.stop && (this.querySelector(".ln-panel")?.clientWidth ?? 0) > root * .7; }
  /** The lamps come on, up to where he is now. */
  private light(id?: string): void { const was = this.tries.at(-1); this.dark = false; this.island?.set(this.state(), true); const at = id ?? was?.stop; if (at && this.where!.done.has(at)) this.island?.cheer(at); }
  private seen = (): void => { const here = document.visibilityState === "visible" && onFrontPage(this); this.island?.rest(!here); if (!here) hush(); };

  // ── Moving about ──
  private key = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.defaultPrevented || !hearsKeys(this)) return;
    if (this.prize) this.prize = null; else if (this.sheet) this.sheet = null; else if (this.stop) this.back(); else if (this.chapter) this.leave(); else return;
    e.preventDefault();
  };
  private leave(): void { hush(); this.chapter = this.stop = this.made = null; this.island?.view("all"); }
  private back(): void { hush(); this.stop = this.made = null; if (this.chapter) this.island?.view(this.chapter); }
  private enter(chapter: string): void { hush(); this.stop = this.made = null; this.chapter = chapter; this.island?.view(chapter); }
  /** Walks to a stop, then opens it. */
  private async go(id: string): Promise<void> {
    const path = this.path, c = path && chapterOf(path, id), s = this.stopOf(id); if (!c || !s) return;
    if (this.stop === id && !this.made) return;
    this.enter(c.id); this.sheet = null;
    if ("planned" in s) { void this.write(c.id); return; }
    if (this.island && !await this.island.go(id)) return;
    if (this.chapter !== c.id) return;
    this.run++; this.step = 0; this.stop = id;
  }

  // ── A try ──
  private done = (e: Event): void => { const outcome = (e as CustomEvent<Outcome>).detail; this.made = { outcome, tried: null }; void this.save(); };
  private async save(): Promise<void> {
    const v = this.view, m = this.made, id = this.stop; if (!v || !m || !id || m.tried) return;
    const had = this.where!.prizes; this.busy = true; if (m.failed) this.made = { outcome: m.outcome, tried: null };
    try {
      const { take, ...body } = m.outcome, tried = await ask<Try>(`/api/learn/paths/${v.id}/tries`, "POST", { stop: id, ...body });
      v.tries = [...v.tries, tried]; if (this.made?.outcome === m.outcome) this.made = { outcome: m.outcome, tried };
      if (take) void this.keep(tried, take);
      if (this.over) this.dark = true; else this.light(id);
      const c = chapterOf(v.path!, id)!; if (!had.has(c.id) && this.where!.prizes.has(c.id)) window.setTimeout(() => { if (this.chapter === c.id) this.prize = c; }, calm() ? 0 : 1900);
      // the next chapter is written while he does the last stop of this one
      const next = v.path!.chapters[v.path!.chapters.indexOf(c) + 1]; if (next && planned(next) && c.stops.filter((s) => !this.where!.done.has(s.id)).length <= 1) void this.write(next.id, true);
    } catch (err) { if (this.made?.outcome === m.outcome) this.made = { outcome: m.outcome, tried: null, failed: (err as Error).message }; }
    finally { this.busy = false; this.requestUpdate(); }
  }
  /** The recording goes up on its own: he is far away and doesn't have to wait for it. */
  private async keep(tried: Try, take: Uint8Array<ArrayBuffer>, again = 2): Promise<void> {
    try {
      const { takes } = await ask<{ takes: number[] }>(`/api/learn/tries/${tried.id}/take`, "PUT", take);
      if (!this.view?.tries.includes(tried)) return;
      this.view = { ...this.view, tries: this.view.tries.map((t) => { if (t.stop !== tried.stop) return t; const { take: _, ...rest } = t; return takes.includes(t.id) ? { ...rest, take: true as const } : rest; }) };
    } catch { if (again) window.setTimeout(() => void this.keep(tried, take, again - 1), 5000); }
  }
  /** What he does after a stop: what is still open behind it in its chapter, then the first thing open on the whole path. */
  private follow(id: string): Stop | null { const c = chapterOf(this.path!, id)!, w = this.where!; return c.stops.slice(c.stops.findIndex((s) => s.id === id) + 1).find((s) => !w.done.has(s.id)) ?? w.next; }
  private onward(): void { const next = this.stop ? this.follow(this.stop) : this.where?.next; if (next) void this.go(next.id); else this.leave(); }

  // ── The page ──
  protected override updated(changed: PropertyValues): void {
    this.tags = [...this.querySelectorAll<HTMLElement>("[data-at]")];
    this.sizes.disconnect(); const p = this.querySelector(".ln-panel"); if (p) this.sizes.observe(p); else this.cover();
    if (this.dark && !this.over) this.light();
    if (changed.has("view") || changed.has("all")) void this.draw();
    if (changed.has("view")) { if (this.path && this.island && !this.made && !this.dark) this.island.set(this.state()); }
    this.frame();
    const s = this.stopOf(this.stop), c = this.path?.chapters.find((x) => x.id === this.chapter);
    if (this.path) sayOnScreen("learn", `Learning path “${this.path.title}”${c ? `, chapter “${c.title}”` : ""}${s ? `, stop “${s.title}” (${KIND[s.kind].name})` : ""}`);
    if (changed.has("stop") && this.stop || changed.has("chapter") && this.chapter && !this.stop) this.querySelector<HTMLElement>(".ln-panel")?.focus({ preventScroll: true });
  }

  protected override render() {
    const w = this.where, path = this.path;
    return html`<div class="ln ${this.chapter ? "in" : ""}" data-zoom="far">
      <div class="ln-sea"></div>
      ${path && w ? html`<div class="ln-tags">${path.chapters.map((c) => this.tagsOf(c, w))}</div>${this.bar(path, w)}${this.sheet ? nothing : this.chapter ? this.panel(path, w) : this.nextCard(w)}` : this.empty()}
      ${this.sheet ? this.sheetOf(this.sheet) : nothing}
      ${this.prize ? this.prizeOf(this.prize) : nothing}
      ${this.problem ? html`<div class="ln-toast" role="alert"><span>${this.problem}</span><button class="ln-btn small" @click=${() => { this.problem = ""; if (!this.all) void this.load(); }}>${this.all ? "OK" : "Try again"}</button></div>` : nothing}
    </div>`;
  }

  /** Over the island: a sign for the chapter, a pin for each stop. */
  private tagsOf(c: Chapter, w: Standing): TemplateResult {
    const done = c.stops.filter((s) => w.done.has(s.id)).length;
    return html`${c.stops.map((s) => { const on = w.done.has(s.id), next = w.next?.id === s.id; return html`<div class="ln-at ${this.chapter === c.id ? "here" : ""}" data-at=${s.id}><button class="ln-pin ${on ? "done" : next ? "next" : (w.lit[s.id] ?? 0) > 0 ? "tried" : ""} ${"planned" in s ? "planned" : ""} ${this.stop === s.id ? "open" : ""}" aria-label=${`${s.title}, ${KIND[s.kind].name}${on ? ", done" : next ? ", next" : ""}`} @click=${() => this.go(s.id)}>
        <i><sc-icon name=${on ? "lucide-check" : KIND[s.kind].icon} aria-hidden="true"></sc-icon></i><span>${s.title}</span></button></div>`; })}
      <div class="ln-at sign" data-at=${c.id}><button class="ln-sign ${done === c.stops.length ? "done" : ""}" tabindex=${this.chapter ? -1 : 0} @click=${() => this.enter(c.id)}><b>${c.title}</b><span>${done} of ${c.stops.length}</span></button></div>`;
  }

  private bar(path: LearnPath, w: Standing): TemplateResult {
    const all = stopsOf(path).length, open = (k: Sheet) => { hush(); this.sheet = this.sheet === k ? null : k; }, round = (icon: string, label: string, run: () => void, k?: Sheet, n?: number) => html`<button class="ln-round ${k && this.sheet === k ? "on" : ""}" title=${label} aria-label=${label} aria-pressed=${k ? this.sheet === k : nothing} @click=${run}><sc-icon name=${icon} aria-hidden="true"></sc-icon>${n ? html`<b>${n}</b>` : nothing}</button>`;
    return html`<header class="ln-bar by-lights [--lead:14px]">
      <button class="ln-title ${this.sheet === "paths" ? "on" : ""}" title=${path.title} aria-pressed=${this.sheet === "paths"} @click=${() => open("paths")}><b>${path.title}</b><span class="ln-lamps" aria-label=${`${w.done.size} of ${all} stops done`}><i style="width:${w.done.size / all * 100}%"></i></span><small>${w.done.size}/${all}</small></button>
      <div>${this.chapter ? round("lucide-map", "The whole island", () => this.leave()) : nothing}${round("lucide-trending-up", "Am I getting better?", () => open("proof"), "proof")}${round("lucide-backpack", "What I carry", () => open("bag"), "bag", w.prizes.size)}</div>
    </header>`;
  }

  /** On the whole island: the one next step. */
  private nextCard(w: Standing): TemplateResult {
    const s = w.next; if (!s) return html`<div class="ln-next"><learn-thing name="medal" .size=${52}></learn-thing><div><b>Every lamp is on</b><span>You walked the whole path.</span></div><button class="ln-btn main" @click=${() => { this.sheet = "proof"; }}>See what changed</button></div>`;
    const c = chapterOf(this.path!, s.id)!, first = !this.tries.length;
    return html`<div class="ln-next"><i class="ln-kind"><sc-icon name=${KIND[s.kind].icon} aria-hidden="true"></sc-icon></i><div><b>${s.title}</b><span>${c.title}, ${s.minutes} min</span></div><button class="ln-btn main" @click=${() => this.go(s.id)}>${first ? "Start" : "Go on"}</button></div>`;
  }

  private panel(path: LearnPath, w: Standing): TemplateResult {
    const c = path.chapters.find((x) => x.id === this.chapter)!, s = this.stopOf(this.stop);
    return html`<aside class="ln-panel ${s ? "" : "half"}" tabindex="-1" role="region" aria-label=${s?.title ?? c.title}>
      <div class="ln-head">
        ${s ? html`<button class="ln-round flat" aria-label=${`Back to ${c.title}`} title=${`Back to ${c.title}`} @click=${() => this.back()}><sc-icon name="lucide-chevron-left" aria-hidden="true"></sc-icon></button><div><h2>${s.title}</h2><span>${KIND[s.kind].name}${s.test ? ", the test of this chapter" : ""}</span></div>` : html`<div><h2>${c.title}</h2><span>Chapter ${path.chapters.indexOf(c) + 1} of ${path.chapters.length}</span></div>`}
        <button class="ln-round flat" aria-label="Close" title="Close" @click=${() => this.leave()}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>
        ${s ? html`<div class="ln-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round((this.made ? 1 : this.step) * 100)}><i style="width:${this.made ? 100 : Math.max(3, this.step * 100)}%"></i></div>` : nothing}
      </div>
      <div class="ln-body" @stop-done=${this.done} @stop-step=${(e: CustomEvent<{ at: number; of: number }>) => { this.step = e.detail.of ? e.detail.at / e.detail.of : 0; }}>
        ${!s ? this.chapterOf(c, w) : this.made ? resultOf({ stop: s, chapter: c, where: w, ...this.made, tries: this.tries, busy: this.busy, next: this.follow(s.id), retry: () => void this.save(), again: () => { this.run++; this.step = 0; this.made = null; }, onward: () => this.onward(), back: () => this.back() }) : keyed(this.run, this.screen(s))}
      </div></aside>`;
  }
  private screen(s: Stop): TemplateResult | typeof nothing {
    if ("planned" in s) return nothing;
    const tries = this.tries.filter((t) => t.stop === s.id), people = this.people;
    switch (s.kind) {
      case "watch": return html`<learn-watch .stop=${s}></learn-watch>`;
      case "cards": return html`<learn-cards .stop=${s}></learn-cards>`;
      case "pick": return html`<learn-pick .stop=${s}></learn-pick>`;
      case "sort": return html`<learn-sort .stop=${s}></learn-sort>`;
      case "order": return html`<learn-order .stop=${s}></learn-order>`;
      case "spot": return html`<learn-spot .stop=${s}></learn-spot>`;
      case "talk": return html`<learn-talk .stop=${s}></learn-talk>`;
      case "speak": return html`<learn-speak .stop=${s} .tries=${tries}></learn-speak>`;
      case "teach": return html`<learn-teach .stop=${s} .people=${people}></learn-teach>`;
      case "do": return html`<learn-do .stop=${s} .people=${people}></learn-do>`;
    }
  }
  private chapterOf(c: Chapter, w: Standing): TemplateResult {
    const waits = planned(c), mine = this.view?.writing === c.id, wrong = mine ? undefined : this.view?.error, next = c.stops.find((s) => !w.done.has(s.id));
    return html`<div class="ln-chapter">
      <p class="ln-text big">${c.skill}</p>
      ${c.why ? html`<p class="ln-reason">${c.why.text}${c.why.url ? html` <a href=${c.why.url} target="_blank" rel="noopener noreferrer">Source<sc-icon name="lucide-external-link" aria-hidden="true"></sc-icon></a>` : nothing}</p>` : nothing}
      ${waits ? wrong ? html`<p class="ln-why bad" role="alert">${wrong}</p>` : html`<p class="ln-text">${mine ? "Claude is writing this chapter. It takes a few minutes, and you can leave the page." : "This chapter is planned. Claude writes it when you get here, from what you've done so far."}</p>${mine ? html`<div class="ln-wait"><i></i><i></i><i></i></div>` : nothing}` : nothing}
      <ol class="ln-stops">${c.stops.map((s) => { const on = w.done.has(s.id); return html`<li class=${on ? "done" : w.next?.id === s.id ? "next" : ""}><button ?disabled=${"planned" in s} @click=${() => this.go(s.id)}><i><sc-icon name=${on ? "lucide-check" : KIND[s.kind].icon} aria-hidden="true"></sc-icon></i><div><b>${s.title}</b><span>${KIND[s.kind].name}, ${s.minutes} min${s.test ? ", the test" : ""}</span></div></button></li>`; })}</ol>
      <div class="ln-carry ${w.prizes.has(c.id) ? "got" : ""}"><learn-thing name=${c.prize.thing} .size=${56}></learn-thing><div><b>${c.prize.name}</b><span>${w.prizes.has(c.id) ? "In your bag" : takes(c.by, today())}</span></div></div>
      ${waits ? mine ? nothing : html`<div class="ln-foot"><button class="ln-btn main" @click=${() => this.write(c.id)}>${wrong ? "Try again" : "Write this chapter"}</button></div>`
        : next ? html`<div class="ln-foot"><button class="ln-btn main" @click=${() => this.go(next.id)}>${next === c.stops[0] ? "Start" : "Go on"}</button></div>` : nothing}</div>`;
  }

  private prizeOf(c: Chapter): TemplateResult {
    const close = () => { this.prize = null; this.onward(); };
    return html`<div class="ln-prize" role="dialog" aria-modal="true" aria-label=${`${c.title} is done`}><div class="ln-rays" aria-hidden="true"></div>
      <div><learn-thing name=${c.prize.thing} .size=${148}></learn-thing><h2>${c.prize.name}</h2><p>You finished “${c.title}”.</p><button class="ln-btn main" autofocus @click=${close}>Put it in my bag</button></div></div>`;
  }

  /** His paths, a new one, what was measured, what he carries: the same panel, with something else in it. */
  private sheetOf(k: Sheet): TemplateResult {
    const TITLE: Record<Sheet, string> = { paths: "My paths", new: "A new path", proof: "Am I getting better?", bag: "What I carry" }, close = () => { hush(); this.sheet = null; };
    return html`<aside class="ln-panel" tabindex="-1" role="region" aria-label=${TITLE[k]}>
      <div class="ln-head">${k === "new" && this.all?.paths.length ? html`<button class="ln-round flat" aria-label="Back to my paths" title="Back to my paths" @click=${() => { this.sheet = "paths"; }}><sc-icon name="lucide-chevron-left" aria-hidden="true"></sc-icon></button>` : nothing}<div><h2>${TITLE[k]}</h2></div>
        ${k === "proof" ? infoTip("learn-measured", "Your voice is measured on this device, from the recording alone: words by their syllables, pauses by the silences between words, melody by how far your pitch moves. The good ranges are what speaking coaches work with, not a law. Everything else is a plain count. No AI grades you.") : nothing}
        <button class="ln-round flat" aria-label="Close" title="Close" @click=${close}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button></div>
      <div class="ln-body">${k === "paths" ? this.pathsOf() : k === "new" ? html`<learn-new-path .starters=${this.all?.starters ?? []} .have=${this.all?.paths.map((p) => p.title) ?? []} .full=${this.full} @started=${this.started}></learn-new-path>`
        : k === "proof" ? html`<learn-proof .path=${this.path} .tries=${this.tries} @go-to=${(e: CustomEvent<string>) => this.go(e.detail)}></learn-proof>` : html`<learn-bag .path=${this.path} .tries=${this.tries} @go-to=${(e: CustomEvent<string>) => { this.sheet = null; this.enter(e.detail); }}></learn-bag>`}</div></aside>`;
  }
  /** Are his three places taken? The path on screen counts with what he has done just now. */
  private get full(): boolean { return pathsFull((this.all?.paths ?? []).map((p) => p.id === this.view?.id && this.where ? { ...p, done: this.where.done.size } : p)); }
  private pathsOf(): TemplateResult {
    const rows = [...this.all?.paths ?? []], gone = this.gone, now = today(); if (gone && rows.every((p) => p.id !== gone.row.id)) rows.splice(gone.at, 0, gone.row);
    return html`<div><ul class="ln-paths">${rows.map((p) => { if (p === gone?.row) return html`<li class="gone"><div><b>${p.title}</b><span>Put away</span></div><button class="ln-btn small" @click=${() => this.bringBack(p.id)}>Undo</button></li>`; const mine = p.id === this.view?.id, done = mine && this.where ? this.where.done.size : p.done, next = mine && this.path ? nextPrize(this.path, this.tries) : p.next; return html`<li class=${mine ? "on" : ""}><button @click=${() => mine ? (this.sheet = null) : void this.open(p.id)}><b>${p.title}</b><span>${p.status === "writing" ? "Claude is writing it" : p.status === "failed" ? "It couldn't be written" : p.goal}</span>${next ? html`<span class="ln-due">${wants(next, now)}</span>` : nothing}${p.stops ? html`<span class="ln-lamps"><i style="width:${done / p.stops * 100}%"></i></span>` : nothing}</button>
        <button class="ln-round flat" title="More" aria-label=${`More for ${p.title}`} aria-haspopup="menu" @click=${(e: Event) => openMenu({ anchor: e.currentTarget as HTMLElement, label: p.title, side: "out", entries: [{ label: "Put away", icon: "lucide-archive", run: () => void this.putAway(p) }] })}><sc-icon name="lucide-ellipsis" aria-hidden="true"></sc-icon></button></li>`; })}</ul>
      <div class="ln-foot">${this.full ? html`<p class="ln-full">${PATHS_FULL}</p>` : nothing}<button class="ln-btn main" ?disabled=${this.full} @click=${() => { this.sheet = "new"; }}><sc-icon name="lucide-plus" aria-hidden="true"></sc-icon>A new path</button></div></div>`;
  }
  /** No path to draw yet: it is being written, or couldn't be. */
  private empty(): TemplateResult | typeof nothing {
    const v = this.view; if (!this.all || this.sheet) return nothing;
    if (!v) return html`<div class="ln-next"><learn-thing name="plan" .size=${52}></learn-thing><div><b>No path yet</b><span>Say what you want to be able to do.</span></div><button class="ln-btn main" @click=${() => { this.sheet = "new"; }}>A new path</button></div>`;
    const others = (this.all?.paths ?? []).some((p) => p.id !== v.id) ? html`<button class="ln-btn" @click=${() => { this.sheet = "paths"; }}>My paths</button>` : nothing;
    const again = async () => { this.busy = true; try { const view = await ask<LearnPathView>("/api/learn/paths", "POST", v.brief); void ask(`/api/learn/paths/${v.id}`, "DELETE").catch(() => undefined); this.show(view); void this.list(); } catch (e) { this.problem = (e as Error).message; } finally { this.busy = false; } };
    return html`<div class="ln-next tall">${v.status === "failed"
      ? html`<div><b>That didn't work</b><span>${v.error}</span></div>${others}<button class="ln-btn" @click=${() => { this.sheet = "new"; }}>Something else</button>${v.brief ? html`<button class="ln-btn main" ?disabled=${this.busy} @click=${again}>Try again</button>` : nothing}`
      : html`<learn-thing name="plan" .size=${64}></learn-thing><div><b>Claude is drawing your path</b><span>${v.brief?.goal ?? ""}</span><span>A few minutes. You can leave, it goes on without you.</span></div><div class="ln-wait"><i></i><i></i><i></i></div>${others}`}</div>`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-section": LearnSection } }
