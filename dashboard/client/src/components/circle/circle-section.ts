// Circles: the people he keeps in touch with. Three views in one pane, no pop-ups: everybody (who to reach out to now,
// who he's in touch with, what he owes, then each circle), one person, and what Mana wants confirmed.
//
// Last talked, last met and the photo fill in by themselves from WhatsApp and his calendar (server: lib/circle-sync.ts),
// and who to reach out to follows from those days (lib/circle-model.ts). Everything here can also be done in chat with
// the Circle keeper.
//
// Projects opens somebody at #/app/circle?person=<id>, and their profile then leads back to the project or the client he
// came from (ui/way-back.ts) instead of to Circles. It's also where what a client needs to know of them is kept: which
// clients they're at, what goes to them there, and what dictation hears their name as.

import { html, nothing, type TemplateResult } from "lit";
import { customElement, state, query } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/date-picker";
import type { ManaDatePicker } from "@/components/ui/date-picker";
import { infoTip } from "@/components/ui/info-tip";
import { openMenu, type MenuEntry } from "@/components/ui/open-menu";
import { cameFrom, wayBack, type CameFrom } from "@/components/ui/way-back";
import { compressImage } from "@/lib/compress-image";
import { clientHref, parseToolRoute, requestedId } from "@/lib/tool-routes";
import type { PersonClient } from "@shared/lib/projects-types";
import { dueAfter, followsOnly, lastContact, overdueBy, reachOut, RHYTHMS, rhythmLabel, rhythmOf, type Reason } from "@shared/lib/circle-model";
import { Ago, dayText, every, findPeople, initials, lastText, nameColor, offered, reasonText, roleLine, ymd } from "./circle-format";
import { PICKED_TEXT } from "@/components/ui/picked-text";
import { chatHref } from "@/lib/chat-mentions";
import { hearsKeys, pageHash } from "@/lib/desktop";
import { quoteInChat } from "@/lib/row-text-actions";
import { showUndo } from "@/lib/touch-rows";
import { onScreenName, sayOnScreen } from "@/store/on-screen";

interface Circle { id: number; name: string; sort_order: number }
interface Person {
  id: number; name: string; circle_id: number | null; photo: string | null;
  photo_own?: boolean; photo_whatsapp?: boolean; // whose photo that is; both can be there
  title: string | null; company: string | null; location: string | null;
  email: string | null; phone: string | null; bio: string | null;
  heard_as?: string | null; // how dictation writes their name when it gets it wrong
  next_meet_date: string | null; last_talked_at: number | null; last_met_at: number | null;
  rhythm_days?: number | null; usual_days?: number | null; contact_days?: number; open_actions?: number;
  last_note?: string | null; // the first line of the newest note
  wa_link?: string | null; // the WhatsApp name they're linked to
  circle_ids?: number[]; // every circle they're in; circle_id is the first
}
interface Fact { id: number; label: string | null; value: string }
interface Note { id: number; title: string | null; body: string; occurred_on: string | null; created_at: number }
interface Action { id: number; body: string; done: number }
interface Owed { id: number; person_id: number; body: string }
interface Detail extends Person { facts: Fact[]; notes: Note[]; actions: Action[]; clients?: PersonClient[]; months?: Array<{ month: string; days: number }> }
interface Pending { id: number; person_id: number | null; person_hint: string | null; target_kind: string; suggestion: string }

const CARD = "min-w-0 rounded-xl border border-line bg-surface p-2 sm:p-3";
const ROWS = "grid grid-cols-1 @min-[48rem]:grid-cols-2 @min-[48rem]:gap-x-6";
const WIDTH = "w-full max-w-[35rem] lg:max-w-none mx-auto";
const BLUE = "inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-xs font-medium text-accent hover:bg-accent/10 whitespace-nowrap shrink-0";
const EDIT = "w-full px-2 py-1.5 text-sm text-ink bg-surface border border-line rounded-md placeholder:text-muted focus:outline-none focus:border-ink";
const ICON = "grid place-items-center w-8 h-8 rounded-md text-muted hover:text-ink hover:bg-hover shrink-0";
// Shown on hover or focus, always on a touch screen; its room is always kept.
const QUIET = "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";
const PREVIEW = 3;
const BAR_PX = 48; // the tallest month
// What a detail with one of these labels fills in on the person, instead of becoming a detail.
const FIELDS: Readonly<Record<string, "title" | "company" | "location" | "heard_as" | "email" | "phone">> = { role: "title", company: "company", location: "location", "heard as": "heard_as", email: "email", phone: "phone" };

const icon = (name: string) => html`<sc-icon name=${name} aria-hidden="true"></sc-icon>`;
const plus = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>`;

@customElement("circle-section")
export class CircleSection extends TailwindElement {
  @state() private view: "list" | "person" | "review" = "list";
  @state() private circles: Circle[] = [];
  @state() private people: Person[] = [];
  @state() private owed: Owed[] = [];
  @state() private pendingCount = 0;
  @state() private pending: Pending[] = [];
  @state() private loading = true;
  @state() private error = "";
  @state() private missing = false; // what this view needs didn't load
  @state() private tab = ""; // a circle's name; "" is everyone
  @state() private selectedId: number | null = null;
  @state() private detail: Detail | null = null;
  // The one thing being edited: a field, "note:<id>", "new-note", "new-person"… null when nothing is.
  @state() private editing: string | null = null;
  @state() private open: ReadonlySet<string> = new Set(); // cards and notes shown in full
  @state() private waNames: Array<{ name: string; chats: string[] }> | null = null;
  @state() private searching = false;
  @state() private query = "";
  @state() private from: CameFrom | null = null; // the page outside Circles that this person was opened from

  @query("#circle-photo") private photoInput?: HTMLInputElement;
  private focused: string | null = null;

  // ── The rest of the app ──
  // Mana changed something in chat: read it again, but never while he's typing here.
  private onOps = (e: Event): void => {
    const d = (e as CustomEvent<{ action?: string; person?: number }>).detail;
    if (d?.action === "open-person" && typeof d.person === "number") void this.show(d.person);
    else if (d?.action === "refresh" && this.editing == null) void this.refresh();
  };
  private onLive = (): void => { if (this.editing == null) void this.refresh(); };
  // A notification opens the review: the flag is for a page that's only now opening, the event for one already open.
  private onReview = (): void => {
    try { localStorage.removeItem("circle.intent"); } catch { /* private window */ }
    void this.openReview();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("ops-event", this.onOps);
    document.addEventListener("circle-live", this.onLive);
    document.addEventListener("circle-open-review", this.onReview);
    document.addEventListener("paste", this.onPaste);
    window.addEventListener("hashchange", this.onHash);
    // The person who was open before a reload is read alongside the list, not after it: the server is far away.
    let last: string | null = null, intent: string | null = null;
    try { last = localStorage.getItem("circle.open"); intent = localStorage.getItem("circle.intent"); } catch { /* private window */ }
    const asked = requestedId(pageHash(this), "person");
    const first = asked ?? (last ? Number(last) : null);
    void (first == null ? this.refresh() : this.show(first, asked == null ? null : cameFrom())).then(() => {
      if (first != null) this.leaveIfGone(first);
      if (intent === "review") this.onReview();
    });
  }
  // Somebody the address or the last visit names who isn't there any more gives the way back. Gone only when their own
  // page didn't come either: the list a pane opens on can be the copy saved before they were added (lib/api-cache.ts).
  private leaveIfGone(id: number): void {
    if (this.selectedId === id && this.people.length && this.detail?.id !== id && !this.people.some((p) => p.id === id)) this.back();
  }
  // Back or Forward to somebody opened from another page, or Circles clicked in the sidebar while one is open.
  private onHash = (): void => {
    if (parseToolRoute(location.hash)?.mode !== "circle") return;
    const asked = requestedId(location.hash, "person");
    if (asked != null) void this.show(asked, cameFrom()).then(() => this.leaveIfGone(asked));
    else if (this.from) { this.from = null; this.back(); }
  };
  override disconnectedCallback(): void {
    document.removeEventListener("ops-event", this.onOps);
    document.removeEventListener("circle-live", this.onLive);
    document.removeEventListener("circle-open-review", this.onReview);
    document.removeEventListener("paste", this.onPaste);
    window.removeEventListener("hashchange", this.onHash);
    this.reportFocus(null);
    super.disconnectedCallback();
  }
  // What opens for editing gets the cursor.
  protected override updated(): void {
    const person = this.view === "person" && this.detail?.id === this.selectedId ? this.detail : null;
    sayOnScreen("circle", person ? `Circles: ${onScreenName(person.name)}'s page` : `Circles: the list${this.tab ? ` of ${onScreenName(this.tab)}` : ""}`);
    if (this.focused === this.editing) return;
    this.focused = this.editing;
    const field = this.editing ? this.querySelector<HTMLInputElement | HTMLTextAreaElement>("[data-focus]") : null;
    if (!field) return;
    field.focus();
    if (field instanceof HTMLTextAreaElement) this.grow(field);
  }

  // ── Data ──
  private async refresh(): Promise<void> {
    const id = this.selectedId;
    const get = async <T>(url: string): Promise<T | null> => {
      try { const r = await fetch(url); return r.ok ? ((await r.json()) as T) : null; } catch { return null; }
    };
    const [list, one] = await Promise.all([
      get<{ circles: Circle[]; people: Person[]; owed?: Owed[]; pending_count: number }>("/api/circle"),
      id == null ? null : get<{ person: Detail }>(`/api/circle/person/${id}`),
    ]);
    if (list) { this.circles = list.circles; this.people = list.people; this.owed = list.owed ?? []; this.pendingCount = list.pending_count; }
    if (one && this.selectedId === id) this.detail = one.person;
    this.missing = this.selectedId === id && (list ? id != null && this.detail?.id !== id : !this.people.length || (id != null && this.detail?.id !== id));
    this.loading = false;
  }
  private async save(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: Record<string, unknown>): Promise<{ id?: number } | null> {
    this.error = "";
    let answer: { id?: number } | null = null;
    try {
      const r = await fetch(path.startsWith("/") ? path : `/api/circle/${path}`, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
      if (r.ok) answer = (await r.json().catch(() => ({}))) as { id?: number };
    } catch { /* said below */ }
    if (!answer) this.error = "That wasn't saved. Check your connection and try again.";
    await this.refresh();
    return answer;
  }
  private patchPerson(body: Record<string, unknown>) { return this.save("PATCH", `person/${this.selectedId}`, body); }
  private async loadNames(): Promise<void> {
    if (this.waNames) return;
    try {
      const r = await fetch("/api/circle/whatsapp");
      if (r.ok) this.waNames = ((await r.json()) as { names: Array<{ name: string; chats: string[] }> }).names;
    } catch { /* the row stays out */ }
  }

  /** `from`: the page they were opened from. Then it's the address that holds them, and who's open in Circles itself
   * stays who it was. */
  private show(id: number, from: CameFrom | null = null): Promise<void> {
    this.selectedId = id; this.view = "person"; this.editing = null; this.error = ""; this.missing = false; this.open = new Set();
    if (this.detail?.id !== id) this.detail = null;
    if (from) this.from = from;
    else {
      this.endVisit();
      try { localStorage.setItem("circle.open", String(id)); } catch { /* private window */ }
    }
    this.reportFocus(id);
    void this.loadNames();
    return this.refresh();
  }
  private endVisit(): void {
    this.from = null;
    if (requestedId(location.hash, "person") != null) history.replaceState(null, "", location.hash.replace(/\?.*$/, ""));
  }
  /** Out of what's open: to the page they were opened from, or to everybody. */
  private back(): void {
    if (this.from) { location.hash = this.from.href; return; }
    this.endVisit();
    this.view = "list"; this.selectedId = null; this.detail = null; this.editing = null; this.error = ""; this.missing = false;
    try { localStorage.removeItem("circle.open"); } catch { /* private window */ }
    this.reportFocus(null);
    void this.refresh();
  }
  // Which person is on screen, so Mana sees who he means.
  private reportFocus(id: number | null): void {
    void fetch("/api/circle/focus", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => undefined);
  }

  // ── Small things ──
  private get now(): number { return Date.now() / 1000; }
  private circlesOf(p: Person): string[] {
    const ids = p.circle_ids?.length ? p.circle_ids : p.circle_id != null ? [p.circle_id] : [];
    const names = ids.map((id) => this.circles.find((c) => c.id === id)?.name).filter((n): n is string => !!n);
    return names.length ? names : ["New"];
  }
  private overdue(p: Person): number { return overdueBy(p, this.circlesOf(p), this.now, ymd(this.now)); }
  private toggleOpen(key: string): void {
    const next = new Set(this.open);
    if (!next.delete(key)) next.add(key);
    this.open = next;
  }
  private avatar(p: Person, size: string) {
    return p.photo
      ? html`<img src=${p.photo} alt="" class="${size} rounded-full object-cover shrink-0 bg-hover" loading="lazy" />`
      : html`<span class="${size} rounded-full grid place-items-center text-white font-medium shrink-0 select-none" style="background:${nameColor(p.name)}" aria-hidden="true">${initials(p.name)}</span>`;
  }
  private check(done: boolean, label: string, toggle: () => void) {
    return html`<button type="button" role="checkbox" aria-checked=${done} aria-label=${label} class="grid place-items-center w-8 h-8 -my-1.5 -ml-2 shrink-0" @click=${toggle}>
      <span class="grid place-items-center w-4 h-4 rounded-full border-[1.5px] ${done ? "bg-accent border-accent" : "border-muted hover:border-ink"}">
        ${done ? html`<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5 L6.5 12 L13 4.5" /></svg>` : nothing}
      </span></button>`;
  }
  private cardTitle(title: string, o: { count?: number; info?: string; action?: unknown } = {}) {
    return html`<div class="flex items-center justify-between gap-3 px-3 pt-1 pb-2 min-h-10">
      <div class="flex items-center gap-2 min-w-0">
        <h3 class="text-base font-medium text-ink truncate">${title}${o.count ? html`<span class="ml-2 text-xs font-normal text-muted tabular-nums">${o.count}</span>` : nothing}</h3>
        ${o.info ? infoTip(`circle-info-${title.toLowerCase().replace(/\W+/g, "-")}`, o.info) : nothing}
      </div>
      ${o.action ?? nothing}
    </div>`;
  }
  private errorLine() {
    if (this.missing) return html`<p role="alert" class="flex flex-wrap items-center gap-x-2 px-3 text-sm text-nsc-red">This didn't load. Check your connection.
      <button type="button" class="${BLUE} -ml-2" @click=${() => { this.missing = false; this.loading = !this.people.length; void this.refresh(); }}>Try again</button></p>`;
    return this.error ? html`<p role="alert" class="px-3 py-2 text-sm text-nsc-red">${this.error}</p>` : nothing;
  }
  private grow(el: HTMLTextAreaElement): void { el.style.height = "auto"; el.style.height = `${el.scrollHeight + 2}px`; }

  /** Saves and closes a form once the cursor leaves all of it. */
  private leave = (key: string, run: (form: HTMLElement) => void) => (e: FocusEvent): void => {
    const form = e.currentTarget as HTMLElement;
    if (this.editing !== key || (e.relatedTarget instanceof Node && form.contains(e.relatedTarget))) return;
    this.editing = null;
    run(form);
  };
  private keys = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.stopPropagation(); this.editing = null; }
    else if (e.key === "Enter" && (!(e.target instanceof HTMLTextAreaElement) || e.metaKey || e.ctrlKey)) { e.preventDefault(); (e.target as HTMLElement).blur(); }
  };
  private value(form: HTMLElement, name: string): string { return form.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value.trim() ?? ""; }

  /** Text he edits where it stands: a click makes it a field, and leaving the field saves it. */
  private editable(key: string, value: string, label: string, cls: string, save: (v: string) => void, shown = value) {
    return this.editing === key
      ? html`<input data-focus class="${EDIT} ${cls}" .value=${value} aria-label=${label} @keydown=${this.keys}
          @blur=${(e: Event) => { if (this.editing !== key) return; this.editing = null; const v = (e.target as HTMLInputElement).value.trim(); if (v !== value) save(v); }} />`
      : html`<button type="button" class="${cls} max-w-full text-left rounded px-1 -mx-1 cursor-text hover:bg-hover [overflow-wrap:anywhere]" title="Edit ${label.toLowerCase()}" @click=${() => { this.editing = key; }}>${shown}</button>`;
  }

  // ── Everybody ──
  private row(p: Person, o: { sub?: string; right?: string; warn?: boolean; next?: string } = {}) {
    return html`<li class="min-w-0"><button type="button" class="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left hover:bg-hover" @click=${() => void this.show(p.id)}>
      ${this.avatar(p, "w-10 h-10 text-sm")}
      <span class="flex-1 min-w-0">
        <span class="block text-sm font-medium text-ink truncate" title=${p.name}>${p.name}</span>
        ${o.sub ? html`<span class="block text-xs text-muted truncate" title=${o.sub}>${o.sub}</span>` : nothing}
      </span>
      <span class="shrink-0 text-right text-xs tabular-nums whitespace-nowrap">
        ${o.right ? html`<span class="block ${o.warn ? "text-[color:var(--warn)] font-medium" : "text-muted"}">${o.right}</span>` : nothing}
        ${o.next ? html`<span class="block text-ink">${o.next}</span>` : nothing}
      </span>
    </button></li>`;
  }
  private personRow = (p: Person) => {
    const last = lastContact(p);
    const n = p.open_actions ?? 0;
    const upcoming = p.next_meet_date && p.next_meet_date >= ymd(this.now) ? p.next_meet_date : null;
    return this.row(p, {
      sub: [roleLine(p), n ? `${n} to do` : ""].filter(Boolean).join(" · "),
      ...(last && !followsOnly(this.circlesOf(p)) ? { right: Ago(last, this.now), warn: this.overdue(p) > 0 } : {}),
      ...(upcoming ? { next: dayText(upcoming, this.now, true) } : {}),
    });
  };
  private why(p: Person, reason: Reason): string {
    return reasonText(p, reason, rhythmLabel(rhythmOf(p, this.circlesOf(p))), this.now);
  }
  /** Their chat, when it's one Mana watches. For anybody else Mana gets the question for a message, with who it's for,
   *  and he sends what it writes from his own WhatsApp. */
  private async write(p: Person): Promise<void> {
    await this.loadNames();
    const chat = this.waNames?.find((n) => n.name === p.wa_link && n.chats.includes(n.name));
    if (chat) { location.hash = chatHref(chat.name); return; }
    const due = reachOut([p], (x) => this.circlesOf(x), this.now, ymd)[0];
    const last = lastContact(p) ? lastText(p, this.now) : "";
    const note = this.people.find((x) => x.id === p.id)?.last_note;
    quoteInChat([`${p.name} (${this.circlesOf(p).join(", ")})`, due ? this.why(p, due.reason) : last, note ? `Last note: ${note}` : ""].filter(Boolean).join(". "),
      "Circles", `person:${p.id}`, `Write ${p.name.split(" ")[0]} a short WhatsApp message, in the language we use.`);
  }
  /** Changes somebody at once, and offers to take it back. */
  private async change(p: Person, to: Partial<Person>, said: string): Promise<void> {
    const was = Object.fromEntries(Object.keys(to).map((k) => [k, p[k as keyof Person] ?? null]));
    const show = (v: Partial<Person>) => {
      this.people = this.people.map((x) => (x.id === p.id ? { ...x, ...v } : x));
      if (this.detail?.id === p.id) this.detail = { ...this.detail, ...v };
    };
    show(to);
    if (await this.save("PATCH", `person/${p.id}`, to)) showUndo(said, { onUndo: () => { show(was); void this.save("PATCH", `person/${p.id}`, was); } });
    else show(was);
  }
  private talkedToday(p: Person): MenuEntry[] {
    if (followsOnly(this.circlesOf(p)) || ymd(lastContact(p) ?? 0) === ymd(this.now)) return [];
    return [{ label: "Talked today", icon: "lucide-check", run: () => void this.change(p, { last_talked_at: Math.floor(this.now) }, `Talked to ${p.name} today`) }];
  }
  private reachMenu(e: Event, p: Person): void {
    const later = (label: string, days: number): MenuEntry => ({ label, icon: "lucide-clock", run: () => {
      const day = ymd(this.now + days * 86400);
      void this.change(p, { next_meet_date: day }, `Back on ${dayText(day, this.now, true)}`);
    } });
    this.menu(e, p.name, [
      ...this.talkedToday(p), later("Remind me in a week", 7), later("Remind me in a month", 30),
      { label: "Stop reminding me", icon: "lucide-bell-off", run: () => void this.change(p, { rhythm_days: 0, next_meet_date: null }, `No more reminders for ${p.name}`) },
    ], "out");
  }
  private reachRow = ({ p, reason }: { p: Person; reason: Reason }) => {
    const why = this.why(p, reason);
    return html`<li class="flex items-center gap-1 pr-2 rounded-lg hover:bg-hover">
      <button type="button" class="flex-1 min-w-0 flex items-center gap-3 pl-3 sm:pr-3 py-2 rounded-lg text-left" @click=${() => void this.show(p.id)}>
        ${this.avatar(p, "w-10 h-10 text-sm")}
        <span class="flex-1 min-w-0">
          <span class="block text-sm font-medium text-ink truncate" title=${p.name}>${p.name}</span>
          <span class="block text-xs text-muted @min-[48rem]:truncate" title=${why}>${why}</span>
          ${p.last_note ? html`<span class="block text-xs text-muted truncate" title=${p.last_note}>Last note: ${p.last_note}</span>` : nothing}
        </span>
      </button>
      <button type="button" class=${BLUE} aria-label="Write to ${p.name}" @click=${() => void this.write(p)}>Write</button>
      <button type="button" class=${ICON} aria-label="More for ${p.name}" title="More" aria-haspopup="menu" @click=${(e: Event) => this.reachMenu(e, p)}>${icon("lucide-ellipsis")}</button>
    </li>`;
  };
  private overviewCard<T>(key: string, title: string, info: string, people: T[], row: (p: T) => TemplateResult, size: string) {
    if (!people.length) return nothing;
    const all = this.open.has(key);
    return html`<section class="${CARD} ${size}">
      ${this.cardTitle(title, { info })}
      <ul class="pb-1">${(all ? people : people.slice(0, PREVIEW)).map(row)}</ul>
      ${people.length > PREVIEW ? html`<button type="button" class="h-9 px-3 rounded-md text-xs font-medium text-accent hover:bg-accent/10" aria-expanded=${all} @click=${() => this.toggleOpen(key)}>${all ? "Show less" : `Show all ${people.length}`}</button>` : nothing}
    </section>`;
  }
  private renderOverview() {
    const due = reachOut(this.people, (p) => this.circlesOf(p), this.now, ymd);
    const often = this.people.filter((p) => (p.contact_days ?? 0) > 0 && !followsOnly(this.circlesOf(p)))
      .sort((a, b) => b.contact_days! - a.contact_days! || (lastContact(b) ?? 0) - (lastContact(a) ?? 0));
    return html`
      ${due.length || often.length ? html`<div class="flex flex-wrap gap-4">
        ${this.overviewCard("due", "Reach out", "Catch-ups you planned, then people it has been too long with. That's a month for family and 3 months for friends, or sooner when the two of you normally talk much more often. Change it on a person's page.",
          due, this.reachRow, "flex-[3] basis-[24rem]")}
        ${this.overviewCard("often", "Last 30 days", "On how many days you talked or met: WhatsApp, your calendar, and your notes here. In a group, a day counts when you both wrote.",
          often, (p) => this.row(p, { sub: lastContact(p) ? lastText(p, this.now) : "", right: `${p.contact_days} day${p.contact_days === 1 ? "" : "s"}` }), "flex-[2] basis-[18rem]")}
      </div>` : nothing}
      ${this.owed.length ? html`<section class=${CARD}>
        ${this.cardTitle("You owe", { count: this.owed.length })}
        <ul class="pb-1">${this.owed.map((a) => {
          const who = this.people.find((p) => p.id === a.person_id);
          return html`<li class="flex items-center gap-1 px-3 py-1.5 text-sm">
            ${this.check(false, `Done: ${a.body}`, () => { this.owed = this.owed.filter((x) => x.id !== a.id); void this.save("PATCH", `action/${a.id}`, { done: true }); })}
            <span class="flex-1 min-w-0 text-ink [overflow-wrap:anywhere]">${a.body}</span>
            ${who ? html`<button type="button" class="shrink-0 max-w-[40%] truncate px-2 py-1 rounded-md text-xs text-muted hover:text-ink hover:bg-hover" @click=${() => void this.show(who.id)}>${who.name}</button>` : nothing}
          </li>`;
        })}</ul>
      </section>` : nothing}`;
  }
  // The same field the Goals page has: a magnifier that opens to a field, which takes the tabs' place when there's no
  // room for both.
  private toggleSearch = (): void => {
    this.searching = !this.searching;
    this.query = "";
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(this.searching ? ".week-search-input" : ".week-search-toggle")?.focus({ preventScroll: true }));
  };
  private renderSearch(first: Person | undefined) {
    return html`<div class="week-search" ?data-open=${this.searching}>
      <div class="week-search-pill" ?hidden=${!this.searching}>
        <input type="search" class="week-search-input" placeholder="Search people" aria-label="Search people" autocomplete="off" spellcheck="false" .value=${this.query}
          @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; }}
          @keydown=${(e: KeyboardEvent) => {
            if (e.isComposing) return;
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.toggleSearch(); }
            else if (e.key === "Enter" && first) void this.show(first.id);
          }} />
      </div>
      <button type="button" class="week-search-toggle" aria-label=${this.searching ? "Close search" : "Search people"} title=${this.searching ? nothing : "Search people"} aria-expanded=${this.searching}
        @click=${this.toggleSearch}>${icon(this.searching ? "lucide-x" : "lucide-search")}</button>
    </div>`;
  }
  private renderNewPerson(circles: string[]) {
    return html`<form class="${CARD} flex flex-wrap items-center gap-2" @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") this.editing = null; }}
      @submit=${async (e: Event) => {
        e.preventDefault();
        const form = e.currentTarget as HTMLFormElement;
        const name = this.value(form, "name");
        if (!name) return;
        const circle = form.querySelector<HTMLSelectElement>("select")?.value || null;
        const made = await this.save("POST", "person", { name, circle });
        if (made?.id) void this.show(made.id);
      }}>
      <input data-focus name="name" autocomplete="off" placeholder="Name" aria-label="Name" class="${EDIT} !w-auto flex-1 basis-40" />
      <select aria-label="Circle" class="${EDIT} !w-auto">${circles.map((c) => html`<option value=${c} ?selected=${c === (this.tab || "New")}>${c}</option>`)}</select>
      <button type="submit" class="h-8 px-3 rounded-md text-xs font-medium bg-accent text-white hover:opacity-90 dark:text-bg">Add</button>
      <button type="button" class="h-8 px-2 rounded-md text-xs font-medium text-muted hover:text-ink hover:bg-hover" @click=${() => { this.editing = null; }}>Cancel</button>
    </form>`;
  }
  private renderList() {
    const names = [...new Set([...this.circles.map((c) => c.name), "New"])];
    const used = names.filter((n) => this.people.some((p) => this.circlesOf(p).includes(n)));
    const tab = used.includes(this.tab) ? this.tab : "";
    const tabs = [{ key: "", label: "Everyone" }, ...used.map((n) => ({ key: n, label: n }))];
    // Among everyone a person shows once, in their first circle.
    const groups = used.map((n) => ({ name: n, people: this.people.filter((p) => this.circlesOf(p)[0] === n) })).filter((g) => g.people.length);
    const adding = this.editing === "new-person";
    const found = this.query.trim() ? findPeople(this.people, this.query, (p) => [p.title, p.company, p.location, p.bio, ...this.circlesOf(p)]) : null;
    return html`
      <header class="${WIDTH} by-lights [--lead:16px] [--cap:35rem] lg:[--lead:28px] lg:[--cap:var(--win-w)] px-4 lg:px-7 pt-2 shrink-0 flex items-center justify-between gap-x-3">
        <div class="flex items-center gap-4 sm:gap-5 min-w-0 overflow-x-auto [scrollbar-width:none] max-lg:pr-6 max-lg:[mask-image:linear-gradient(to_right,#000_calc(100%_-_28px),transparent)] ${this.searching ? "max-lg:invisible" : ""}" role="tablist" aria-label="Circles">
          ${tabs.map((t) => {
            const on = !found && tab === t.key; // a search goes through everybody
            return html`<button type="button" role="tab" aria-selected=${on}
              class="shrink-0 px-0.5 py-3 border-b-2 text-sm transition-colors ${on ? "text-ink font-semibold border-ink" : "text-muted border-transparent hover:text-ink"}"
              @click=${() => { this.tab = t.key; this.searching = false; this.query = ""; }}><span class="tab-label" data-label=${t.label}>${t.label}</span></button>`;
          })}
        </div>
        <div class="flex items-center gap-1 shrink-0">
          ${this.pendingCount ? html`<button type="button" class="h-8 px-2 rounded-md text-xs font-medium text-ink bg-hover hover:bg-active whitespace-nowrap" @click=${() => void this.openReview()}>${this.pendingCount} to confirm</button>` : nothing}
          ${this.people.length ? this.renderSearch(found?.[0]) : nothing}
          <button type="button" class=${BLUE} aria-label="Add person" aria-expanded=${adding} @click=${() => { this.editing = adding ? null : "new-person"; }}>${plus}Add<span class="hidden sm:inline -ml-0.5">person</span></button>
        </div>
      </header>
      <div class="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 lg:px-7 pb-24" style="scrollbar-gutter:stable" aria-busy=${this.loading}>
        <div class="${WIDTH} @container space-y-4">
          ${this.errorLine()}
          ${adding ? this.renderNewPerson(names) : nothing}
          ${this.loading ? html`${[1, 2].map(() => html`<div class="h-44 rounded-xl bg-hover animate-pulse motion-reduce:animate-none"></div>`)}`
            : !this.people.length ? (this.missing ? nothing : html`<p class="px-3 py-4 text-sm text-muted">Nobody here yet. Add somebody, or tell Mana about a person you met.</p>`)
            : found ? (found.length ? html`<section class=${CARD}><ul class=${ROWS}>${found.map(this.personRow)}</ul></section>` : html`<p class="px-3 py-4 text-sm text-muted">Nobody found.</p>`)
            : tab ? html`<section class=${CARD}><ul class=${ROWS}>${this.people.filter((p) => this.circlesOf(p).includes(tab)).map(this.personRow)}</ul></section>`
            : html`${this.renderOverview()}
                ${groups.map((g) => html`<section class=${CARD}>${this.cardTitle(g.name, { count: g.people.length })}<ul class="pb-1 ${ROWS}">${g.people.map(this.personRow)}</ul></section>`)}`}
        </div>
      </div>`;
  }

  // ── One person ──
  private crumb(here: string, right: unknown = nothing) {
    return html`<header class="${WIDTH} by-lights [--lead:16px] [--cap:35rem] lg:[--lead:28px] lg:[--cap:var(--win-w)] px-4 lg:px-7 pt-2 shrink-0 flex items-center justify-between gap-x-3">
      <nav class="flex items-center gap-1.5 min-w-0 py-3 border-b-2 border-transparent text-sm" aria-label="Breadcrumb">
        ${this.from ? html`<div class="flex min-w-0 -my-2 -ml-2">${wayBack(this.from.label, () => this.back())}</div>` : html`
          <button type="button" class="shrink-0 text-muted hover:text-ink rounded" @click=${() => this.back()}>Circles</button>
          <span class="text-muted" aria-hidden="true">›</span>
          <span class="truncate font-medium text-ink" aria-current="page" title=${here}>${here}</span>`}
      </nav>${right}</header>`;
  }
  private menu(e: Event, label: string, entries: MenuEntry[], side: "in" | "out" = "in"): void {
    openMenu({ anchor: e.currentTarget as HTMLElement, label, entries, side });
  }
  private photoMenu(e: Event, p: Person): void {
    this.menu(e, "Photo", [
      { label: "Upload a photo", icon: "lucide-upload", run: () => this.photoInput?.click() },
      { label: "Paste a photo or its link", icon: "lucide-image", run: () => void this.pastePhoto() },
      ...(p.photo_own ? [{ label: p.photo_whatsapp ? "Use their WhatsApp photo" : "Remove photo", icon: p.photo_whatsapp ? "lucide-check" : "lucide-trash-2", run: () => void this.patchPerson({ photo: null }) }] : []),
    ]);
  }
  private async setPhoto(file: Blob): Promise<void> {
    if (!file.type.startsWith("image/")) { this.error = "That's not a picture."; return; }
    try { await this.patchPerson({ photo: await compressImage(file as File, 400, 0.85) }); }
    catch { this.error = "That picture can't be used. Try another one."; }
  }
  private async setPhotoLink(url: string): Promise<void> {
    if (!(await this.save("POST", `person/${this.selectedId}/photo-url`, { url }))) this.error = "That link didn't give a picture. Copy the picture itself and paste it.";
  }
  private async pastePhoto(): Promise<void> {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) return await this.setPhoto(await item.getType(type));
      }
      const text = (await navigator.clipboard.readText()).trim();
      if (/^https?:\/\/\S+$/i.test(text)) return await this.setPhotoLink(text);
      this.error = "Copy a picture or its link first.";
    } catch { this.error = "The browser didn't let Mana read what you copied. Press ⌘V on this page instead."; }
  }
  // ⌘V anywhere on a person's page, except in a field: there it's just text.
  private onPaste = (ev: Event): void => {
    const e = ev as ClipboardEvent;
    if (this.view !== "person" || this.selectedId == null || !e.clipboardData || !hearsKeys(this)) return;
    if (document.activeElement?.closest("input, textarea, [contenteditable]")) return;
    const file = [...e.clipboardData.items].find((i) => i.type.startsWith("image/"))?.getAsFile();
    const text = e.clipboardData.getData("text").trim();
    if (file) { e.preventDefault(); void this.setPhoto(file); }
    else if (/^https?:\/\/\S+$/i.test(text)) { e.preventDefault(); void this.setPhotoLink(text); }
  };
  private circleMenu(e: Event, p: Person): void {
    const mine = p.circle_ids?.length ? p.circle_ids : p.circle_id != null ? [p.circle_id] : [];
    this.menu(e, "Circles", [
      ...this.circles.map((c) => ({ label: c.name, icon: mine.includes(c.id) ? "lucide-check" : "", run: () => void (mine.includes(c.id)
        ? this.save("DELETE", `person/${p.id}/circle/${c.id}`) : this.save("POST", `person/${p.id}/circle`, { circle_id: c.id })) })),
      { label: "New circle", icon: "lucide-plus", run: () => { this.editing = "new-circle"; } },
    ]);
  }
  private async newCircle(name: string): Promise<void> {
    if (!name) return;
    const made = await this.save("POST", "circle", { name });
    if (made?.id) await this.save("POST", `person/${this.selectedId}/circle`, { circle_id: made.id });
  }
  private removePerson(p: Person): void {
    if (!confirm(`Remove ${p.name} and everything Mana remembers about them? This can't be undone.`)) return;
    void this.save("DELETE", `person/${p.id}`).then((ok) => { if (ok) this.back(); });
  }

  /** On how many days of each month they were in touch. The fullest month and this one say their number, the rest when
   *  pointed at, and all of them on a touch screen. Holds its place while the person is still loading. */
  private renderMonths(p: Person) {
    if (followsOnly(this.circlesOf(p))) return nothing;
    const d = this.detail?.id === p.id ? this.detail : null;
    const months = d ? d.months ?? [] : lastContact(p) ? Array.from({ length: 12 }, () => ({ month: "", days: 0 })) : [];
    const most = Math.max(0, ...months.map((m) => m.days));
    if (d ? !most : !months.length) return nothing;
    const name = (m: string, month: "short" | "long") => (m ? new Date(`${m}-15T12:00:00`).toLocaleDateString("en-GB", { month }) : "");
    const full = months.findIndex((m) => m.days === most);
    const quiet = this.overdue(p) > 0 && dueAfter(p, this.circlesOf(p))?.why === "usual";
    return html`<div class="mt-5 @min-[48rem]:mt-0 @min-[48rem]:col-start-2 @min-[48rem]:row-start-1 min-w-0">
      <div class="flex items-baseline justify-between gap-3 text-xs text-muted"><span>Days in touch</span>${p.usual_days ? html`<span class=${quiet ? "text-[color:var(--warn)] font-medium" : ""}>Usually ${every(p.usual_days)}</span>` : nothing}</div>
      <div role="img" aria-label=${d ? `Days in touch: ${months.map((m) => `${name(m.month, "long")} ${m.days}`).join(", ")}` : "Days in touch"} class="mt-1 flex">
        ${months.map((m, i) => html`<div class="group flex-1 min-w-0 text-center text-[11px] leading-4 tabular-nums" title=${d ? `${name(m.month, "long")}: ${m.days} day${m.days === 1 ? "" : "s"}` : nothing}>
          <div class="flex flex-col items-center justify-end border-b border-line" style="height:${BAR_PX + 18}px">
            ${m.days ? html`<span class="text-ink ${i === full || i === months.length - 1 ? "" : "opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100"}">${m.days}</span>
              <span class="w-3.5 rounded-t bg-accent group-hover:opacity-80" style="height:${Math.max(2, Math.round((m.days / most) * BAR_PX))}px"></span>` : nothing}
          </div>
          <div class="pt-1 h-5 ${i === months.length - 1 ? "text-ink" : "text-muted"}">${name(m.month, "short").slice(0, 3)}</div>
        </div>`)}
      </div>
    </div>`;
  }

  private pickDate(e: Event, field: string): void {
    void this.querySelector<ManaDatePicker>(`mana-date-picker[data-field="${field}"]`)?.show(e.currentTarget as Element);
  }
  private renderTouch(p: Person) {
    const circles = this.circlesOf(p);
    if (followsOnly(circles)) return nothing;
    const today = ymd(this.now);
    const late = this.overdue(p) > 0;
    const rhythm = rhythmOf(p, circles);
    const talkedLast = (p.last_talked_at ?? 0) >= (p.last_met_at ?? 0);
    const noon = (iso: string) => (iso ? Math.min(Math.floor(this.now), Math.floor(new Date(`${iso}T12:00:00`).getTime() / 1000)) : null);
    const cell = (label: string, value: string, warn: boolean, title: string, run?: (e: Event) => void) => html`<div class="min-w-0">
      <div class="text-xs text-muted">${label}</div>
      ${run ? html`<button type="button" class="block mt-0.5 -mx-1 px-1 max-w-full truncate rounded text-sm hover:bg-hover ${warn ? "text-[color:var(--warn)] font-medium" : value ? "text-ink" : "text-muted"}" title=${title} aria-label="${label}: ${value || "not set"}" @click=${run}>${value || "Set"}</button>`
        : html`<div class="mt-0.5 -mx-1 px-1 text-sm text-ink tabular-nums">${value}</div>`}
    </div>`;
    const date = (sec: number | null) => (sec ? dayText(ymd(sec), this.now) : "");
    const picker = (field: string, label: string, value: string, save: (iso: string) => void) => html`<mana-date-picker headless clearable data-field=${field} label=${label} .value=${value}
      @change=${(e: Event) => save((e.target as ManaDatePicker).value)}></mana-date-picker>`;
    return html`<div class="mt-5 @min-[48rem]:col-span-2 grid grid-cols-2 @min-[40rem]:grid-cols-3 @min-[56rem]:grid-cols-5 gap-x-6 gap-y-4">
      ${cell("Last talked", p.last_talked_at ? Ago(p.last_talked_at, this.now) : "", late && talkedLast, date(p.last_talked_at) || "Set when you last talked", (e) => this.pickDate(e, "talked"))}
      ${cell("Last met", p.last_met_at ? Ago(p.last_met_at, this.now) : "", late && !talkedLast, date(p.last_met_at) || "Set when you last met", (e) => this.pickDate(e, "met"))}
      ${p.contact_days ? cell("Last 30 days", `${p.contact_days} day${p.contact_days === 1 ? "" : "s"}`, false, "") : nothing}
      ${cell("Keep in touch", rhythm ? rhythmLabel(rhythm) : "", false, "How often you want to talk or meet", (e) => this.menu(e, "Keep in touch", RHYTHMS.map((r) => ({
        label: r.label, icon: r.days === rhythm ? "lucide-check" : "", run: () => void this.patchPerson({ rhythm_days: r.days }) }))))}
      ${cell("Next catch-up", p.next_meet_date ? dayText(p.next_meet_date, this.now, true) : "", !!p.next_meet_date && p.next_meet_date < today, p.next_meet_date && p.next_meet_date < today ? "This day has passed" : "When you'll meet next", (e) => this.pickDate(e, "next"))}
      </div>
      ${picker("talked", "Last talked", p.last_talked_at ? ymd(p.last_talked_at) : "", (iso) => void this.patchPerson({ last_talked_at: noon(iso) }))}
      ${picker("met", "Last met", p.last_met_at ? ymd(p.last_met_at) : "", (iso) => void this.patchPerson({ last_met_at: noon(iso) }))}
      ${picker("next", "Next catch-up", p.next_meet_date ?? "", (iso) => void this.patchPerson({ next_meet_date: iso || null }))}`;
  }
  private renderHead(p: Person) {
    const line = ([["title", "Role"], ["company", "Company"], ["location", "Location"], ["heard_as", "Heard as"]] as const)
      .filter(([k]) => p[k] && !(k === "company" && this.editing !== "company" && p.title?.toLowerCase().includes(p.company!.toLowerCase())))
      .map(([k, label]) => this.editable(k, p[k]!, label, "text-sm", (v) => void this.patchPerson({ [k]: v || null }), k === "heard_as" ? `heard as ${p[k]}` : p[k]!));
    const clients = this.detail?.id === p.id ? this.detail.clients ?? [] : [];
    return html`<section class="${CARD} !p-4 sm:!p-5 grid grid-cols-1 @min-[48rem]:grid-cols-[minmax(0,1fr)_20rem] gap-x-8">
      <div class="flex items-start gap-4 min-w-0">
        <button type="button" class="group relative w-16 h-16 sm:w-20 sm:h-20 rounded-full overflow-hidden shrink-0" aria-label="Change photo" title="Change photo" @click=${(e: Event) => this.photoMenu(e, p)}>
          ${this.avatar(p, "w-full h-full text-xl")}
          <span class="absolute inset-0 grid place-items-center bg-black/50 text-white text-xs opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true">Change</span>
        </button>
        <input id="circle-photo" type="file" accept="image/*" class="hidden" @change=${(e: Event) => { const i = e.target as HTMLInputElement; const f = i.files?.[0]; i.value = ""; if (f) void this.setPhoto(f); }} />
        <div class="flex-1 min-w-0">
          <h2 class="text-xl font-semibold text-ink leading-tight">${this.editable("name", p.name, "Name", "text-xl font-semibold", (v) => v && void this.patchPerson({ name: v }))}</h2>
          ${line.length ? html`<div class="mt-1 flex flex-wrap items-center gap-x-1.5 text-sm text-muted">${line.map((x, i) => html`${i ? html`<span aria-hidden="true">·</span>` : nothing}${x}`)}</div>` : nothing}
          ${clients.map((c) => html`<div class="mt-1 flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
            <span>Client: <a class="text-link hover:underline underline-offset-2" href=${clientHref(c.id)}>${c.name}</a></span><span aria-hidden="true">·</span>
            ${this.editable(`handles:${c.id}`, c.handles ?? "", "What goes to them", `text-sm ${c.handles ? "text-ink" : ""}`,
              (v) => void this.save("PUT", `/api/clients/${c.id}/people/${p.id}`, { handles: v || null }), c.handles || "What goes to them")}</div>`)}
          <div class="mt-2 flex flex-wrap items-center gap-1.5">
            ${this.editing === "new-circle"
              ? html`<input data-focus class="${EDIT} !w-40" placeholder="Name of the circle" aria-label="Name of the circle" @keydown=${this.keys}
                  @blur=${(e: Event) => { if (this.editing !== "new-circle") return; this.editing = null; void this.newCircle((e.target as HTMLInputElement).value.trim()); }} />`
              : html`<button type="button" class="inline-flex flex-wrap items-center gap-1.5 rounded-full" title="Change circles" aria-label="Circles: ${this.circlesOf(p).join(", ")}" aria-haspopup="menu" @click=${(e: Event) => this.circleMenu(e, p)}>
                  ${this.circlesOf(p).map((c) => html`<span class="h-6 px-2.5 inline-flex items-center rounded-full bg-hover text-xs text-ink">${c}</span>`)}
                  <span class="w-6 h-6 grid place-items-center rounded-full text-muted hover:text-ink hover:bg-hover">${plus}</span></button>`}
          </div>
        </div>
      </div>
      ${this.renderTouch(p)}
      ${this.renderMonths(p)}
    </section>`;
  }

  private renderToDo(d: Detail) {
    const open = d.actions.filter((a) => !a.done), done = d.actions.filter((a) => a.done);
    const shown = this.open.has("done") ? [...open, ...done] : open;
    const tick = (a: Action) => {
      this.detail = { ...d, actions: d.actions.map((x) => (x.id === a.id ? { ...x, done: a.done ? 0 : 1 } : x)) };
      void this.save("PATCH", `action/${a.id}`, { done: !a.done });
    };
    return html`<section class=${CARD}>
      ${this.cardTitle("To do", { count: open.length, action: html`<button type="button" class=${BLUE} aria-label="Add a to-do" @click=${() => { this.editing = "new-action"; }}>${plus}Add</button>` })}
      ${this.editing === "new-action" ? html`<div class="px-3 pb-2"><input data-focus class=${EDIT} placeholder="Something you owe them" aria-label="Something you owe them" @keydown=${this.keys}
        @blur=${(e: Event) => { if (this.editing !== "new-action") return; this.editing = null; const v = (e.target as HTMLInputElement).value.trim(); if (v) void this.save("POST", `person/${d.id}/action`, { body: v }); }} /></div>` : nothing}
      ${shown.length ? html`<ul class="pb-1">${shown.map((a) => html`<li class="group flex items-start gap-1 px-3 py-1.5 text-sm">
        ${this.check(!!a.done, `${a.done ? "Not done" : "Done"}: ${a.body}`, () => tick(a))}
        <span class="flex-1 min-w-0 ${a.done ? "line-through text-muted" : "text-ink"}">${this.editable(`action:${a.id}`, a.body, "To-do", "text-sm", (v) => void (v ? this.save("PATCH", `action/${a.id}`, { body: v }) : this.save("DELETE", `action/${a.id}`)))}</span>
        <button type="button" class="${ICON} !w-7 !h-7 -my-1 ${QUIET}" aria-label="Delete to-do" title="Delete" @click=${() => void this.save("DELETE", `action/${a.id}`)}>${icon("lucide-x")}</button>
      </li>`)}</ul>` : nothing}
      ${done.length ? html`<button type="button" class="h-8 px-3 rounded-md text-xs text-muted hover:text-ink hover:bg-hover" aria-expanded=${this.open.has("done")} @click=${() => this.toggleOpen("done")}>${this.open.has("done") ? "Hide done" : `${done.length} done`}</button>` : nothing}
    </section>`;
  }
  private noteForm(key: string, n: Note | null) {
    const save = (form: HTMLElement) => {
      const title = this.value(form, "title") || null, body = this.value(form, "body");
      if (n) { if (!body) return; if (title !== n.title || body !== n.body) void this.save("PATCH", `note/${n.id}`, { title, body }); }
      else if (body) void this.save("POST", `person/${this.selectedId}/note`, { title, body, kind: "talk", date: ymd(this.now) });
    };
    return html`<div class="px-3 py-3 space-y-2" @focusout=${this.leave(key, save)}>
      <input name="title" class=${EDIT} placeholder="Title (optional)" aria-label="Title" .value=${n?.title ?? ""} @keydown=${this.keys} />
      <textarea data-focus name="body" rows="4" class="${EDIT} leading-relaxed resize-none overflow-hidden" placeholder="What you talked about" aria-label="Note" @input=${(e: Event) => this.grow(e.target as HTMLTextAreaElement)}
        @keydown=${this.keys} .value=${n?.body ?? ""}></textarea>
    </div>`;
  }
  private renderNotes(d: Detail) {
    return html`<section class=${CARD}>
      ${this.cardTitle("Notes", { count: d.notes.length, action: html`<button type="button" class=${BLUE} aria-label="Add a note" @click=${() => { this.editing = "new-note"; }}>${plus}Add</button>` })}
      ${this.editing === "new-note" ? this.noteForm("new-note", null) : nothing}
      ${d.notes.length ? html`<ul class="divide-y divide-line">${d.notes.map((n) => {
        if (this.editing === `note:${n.id}`) return html`<li>${this.noteForm(`note:${n.id}`, n)}</li>`;
        const long = n.body.length > 280 || n.body.split("\n").length > 6;
        const all = !long || this.open.has(`note:${n.id}`);
        const when = dayText(n.occurred_on ?? ymd(n.created_at), this.now);
        return html`<li class="group flex items-start gap-2 px-3 py-3">
          <div class="flex-1 min-w-0">
            <div class="flex items-baseline gap-2 text-sm">${n.title ? html`<span class="font-medium text-ink [overflow-wrap:anywhere]">${n.title}</span>` : nothing}<span class="text-xs text-muted whitespace-nowrap">${when}</span></div>
            <button type="button" class="mt-1 -mx-1 px-1 w-full text-left text-sm text-ink leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] rounded cursor-text hover:bg-hover ${all ? "" : "line-clamp-5"}" title="Edit note" @click=${() => { this.editing = `note:${n.id}`; }}>${n.body}</button>
            ${long ? html`<button type="button" class="mt-1 -mx-1 px-1 h-6 rounded text-xs font-medium text-accent hover:bg-accent/10" aria-expanded=${all} @click=${() => this.toggleOpen(`note:${n.id}`)}>${all ? "Show less" : "Show more"}</button>` : nothing}
          </div>
          <button type="button" class="${ICON} !w-7 !h-7 ${QUIET}" aria-label="Delete note" title="Delete" @click=${() => { if (confirm("Delete this note? This can't be undone.")) void this.save("DELETE", `note/${n.id}`); }}>${icon("lucide-x")}</button>
        </li>`;
      })}</ul>` : nothing}
    </section>`;
  }
  private renderAbout(d: Detail) {
    const save = (form: HTMLElement) => { const v = this.value(form, "bio"); if (v !== (d.bio ?? "")) void this.patchPerson({ bio: v || null }); };
    return html`<section class=${CARD}>
      ${this.cardTitle("About")}
      <div class="px-3 pb-2">${this.editing === "bio"
        ? html`<div @focusout=${this.leave("bio", save)}><textarea data-focus name="bio" rows="3" class="${EDIT} leading-relaxed resize-none overflow-hidden" aria-label="About" @input=${(e: Event) => this.grow(e.target as HTMLTextAreaElement)} @keydown=${this.keys} .value=${d.bio ?? ""}></textarea></div>`
        : html`<button type="button" class="-mx-1 px-1 w-full text-left text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] rounded cursor-text hover:bg-hover ${d.bio ? "text-ink" : "text-muted"}" @click=${() => { this.editing = "bio"; }}>${d.bio || "Who they are to you"}</button>`}</div>
    </section>`;
  }
  private linkMenu(e: Event, p: Person): void {
    const taken = new Set(this.people.filter((x) => x.id !== p.id && x.wa_link).map((x) => x.wa_link!));
    this.menu(e, "WhatsApp name", [
      ...offered(p.name, (this.waNames ?? []).map((n) => n.name), taken).map((n) => ({ label: n, icon: n === p.wa_link ? "lucide-check" : "", run: () => void this.patchPerson({ wa_name: n }) })),
      ...(p.wa_link ? [{ label: "Not them", icon: "lucide-x", run: () => void this.patchPerson({ wa_name: "" }) }] : []),
    ]);
  }
  private renderDetails(d: Detail) {
    const open = this.open.has("details");
    const add = (form: HTMLElement) => {
      const label = this.value(form, "label"), value = this.value(form, "value");
      if (!value) return;
      const field = FIELDS[label.toLowerCase()];
      void (field ? this.patchPerson({ [field]: value }) : this.save("POST", `person/${d.id}/fact`, { label: label || null, value }));
    };
    const row = (label: unknown, value: unknown, remove?: () => void) => html`<li class="group flex items-start gap-3 px-3 py-1.5 text-sm">
      <span class="w-24 shrink-0 min-w-0 text-muted">${label}</span><span class="flex-1 min-w-0 text-ink">${value}</span>
      ${remove ? html`<button type="button" class="${ICON} !w-7 !h-7 -my-1 ${QUIET}" aria-label="Delete detail" title="Delete" @click=${remove}>${icon("lucide-x")}</button>` : html`<span class="w-7 shrink-0"></span>`}
    </li>`;
    const label = (f: Fact) => { const l = f.label ?? ""; const s = l === l.toUpperCase() ? l.toLowerCase() : l; return s.charAt(0).toUpperCase() + s.slice(1); };
    return html`<section class=${CARD}>
      ${this.cardTitle("Details", { action: html`<div class="flex items-center gap-1">
        <button type="button" class=${BLUE} aria-label="Add a detail" @click=${() => { this.editing = "new-fact"; if (!open) this.toggleOpen("details"); }}>${plus}Add</button>
        <button type="button" class="${ICON} @min-[56rem]:hidden" aria-label="Details" aria-expanded=${open} @click=${() => this.toggleOpen("details")}><sc-icon name="lucide-chevron-down" class=${open ? "rotate-180" : ""} aria-hidden="true"></sc-icon></button>
      </div>` })}
      <div class="${open ? "" : "hidden @min-[56rem]:block"} pb-1">
        ${this.editing === "new-fact" ? html`<div class="flex gap-2 px-3 pb-2" @focusout=${this.leave("new-fact", add)}>
          <input data-focus name="label" list="circle-labels" class="${EDIT} !w-28 shrink-0" placeholder="Label" aria-label="Label" @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); ((e.target as HTMLElement).nextElementSibling as HTMLElement).focus(); } else this.keys(e); }} />
          <input name="value" class=${EDIT} placeholder="Detail" aria-label="Detail" @keydown=${this.keys} />
          <datalist id="circle-labels">${["Role", "Company", "Location", "Heard as", "Email", "Phone", "Birthday"].map((x) => html`<option value=${x}></option>`)}</datalist>
        </div>` : nothing}
        <ul>
          ${!followsOnly(this.circlesOf(d)) && (this.waNames?.length || d.wa_link) ? row("WhatsApp", html`<button type="button" class="max-w-full text-left rounded px-1 -mx-1 [overflow-wrap:anywhere] ${d.wa_link ? "hover:bg-hover" : "text-accent hover:bg-accent/10"}" aria-haspopup="menu" @click=${(e: Event) => this.linkMenu(e, d)}>${d.wa_link || "Link their chat"}</button>`) : nothing}
          ${(["email", "phone"] as const).map((k) => (d[k] ? row(k === "email" ? "Email" : "Phone", this.editable(k, d[k]!, k === "email" ? "Email" : "Phone", "text-sm", (v) => void this.patchPerson({ [k]: v || null })), () => void this.patchPerson({ [k]: null })) : nothing))}
          ${d.facts.map((f) => row(
            f.label ? this.editable(`label:${f.id}`, label(f), "Label", "text-sm", (v) => void this.save("PATCH", `fact/${f.id}`, { label: v || null })) : "",
            this.editable(`fact:${f.id}`, f.value, "Detail", "text-sm", (v) => void (v ? this.save("PATCH", `fact/${f.id}`, { value: v }) : this.save("DELETE", `fact/${f.id}`))),
            () => void this.save("DELETE", `fact/${f.id}`)))}
        </ul>
      </div>
    </section>`;
  }
  private renderPerson() {
    const p = this.detail ?? this.people.find((x) => x.id === this.selectedId) ?? null;
    const d = this.detail;
    return html`
      ${this.crumb(p?.name ?? "", html`<div class="flex items-center gap-1 shrink-0">
        ${p && !followsOnly(this.circlesOf(p)) ? html`<button type="button" class=${BLUE} @click=${() => void this.write(p)}>Write</button>` : nothing}
        <button type="button" class=${ICON} aria-label="More" title="More" aria-haspopup="menu" ?disabled=${!p}
          @click=${(e: Event) => p && this.menu(e, "More", [...this.talkedToday(p), { label: "Remove person", icon: "lucide-trash-2", run: () => this.removePerson(p) }], "out")}>${icon("lucide-ellipsis")}</button>
      </div>`)}
      <div class="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 lg:px-7 pb-24" style="scrollbar-gutter:stable" aria-busy=${!d}>
        <div class="${WIDTH} @container space-y-4">
          ${this.errorLine()}
          ${p ? this.renderHead(p) : this.missing ? nothing : html`<div class="h-48 rounded-xl bg-hover animate-pulse motion-reduce:animate-none"></div>`}
          ${d ? html`<div class="grid grid-cols-1 @min-[56rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4 items-start">
            <div class="min-w-0 space-y-4">${this.renderToDo(d)}${this.renderNotes(d)}</div>
            <div class="min-w-0 space-y-4">${this.renderAbout(d)}${this.renderDetails(d)}</div>
          </div>` : this.missing ? nothing : html`<div class="h-56 rounded-xl bg-hover animate-pulse motion-reduce:animate-none"></div>`}
        </div>
      </div>`;
  }

  // ── To confirm ──
  private async openReview(): Promise<void> {
    this.endVisit();
    this.view = "review"; this.selectedId = null; this.detail = null;
    try { const r = await fetch("/api/circle/pending"); if (r.ok) this.pending = ((await r.json()) as { pending: Pending[] }).pending; } catch { this.error = "This didn't load. Check your connection and try again."; }
  }
  private async answer(q: Pending, yes: boolean, person: number | null): Promise<void> {
    if (!(yes ? await this.save("POST", `pending/${q.id}/confirm`, { person_id: person }) : await this.save("DELETE", `pending/${q.id}`))) return;
    this.pending = this.pending.filter((x) => x.id !== q.id);
    if (!this.pending.length) this.back();
  }
  private renderReview() {
    return html`${this.crumb("To confirm")}
      <div class="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 lg:px-7 pb-24" style="scrollbar-gutter:stable">
        <div class="${WIDTH} space-y-4">
          ${this.errorLine()}
          ${!this.pending.length ? html`<p class="px-3 py-4 text-sm text-muted">Nothing to confirm.</p>` : html`<section class=${CARD}><ul class="divide-y divide-line">${this.pending.map((q) => {
            const isNew = q.target_kind === "person";
            const who = q.person_id == null && !isNew;
            return html`<li class="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3">
              <div class="flex-1 basis-64 min-w-0">
                ${isNew ? html`<p class="text-sm font-medium text-ink">Add ${q.person_hint ?? "this person"}?</p>` : nothing}
                <p class="text-sm ${isNew ? "text-muted" : "text-ink"} [overflow-wrap:anywhere]">${q.suggestion}</p>
              </div>
              ${who ? html`<select aria-label="Who is this about?" class="${EDIT} !w-44">${PICKED_TEXT}<option value="">Who is this about?</option>${this.people.map((p) => html`<option value=${p.id}>${p.name}</option>`)}</select>` : nothing}
              <div class="flex items-center gap-1 ml-auto">
                <button type="button" class="h-8 px-2 rounded-md text-xs font-medium text-muted hover:text-ink hover:bg-hover" @click=${() => void this.answer(q, false, null)}>${isNew ? "Not now" : "No"}</button>
                <button type="button" class=${BLUE} @click=${(e: Event) => {
                  const pick = (e.currentTarget as HTMLElement).closest("li")?.querySelector("select");
                  if (pick && !pick.value) { pick.focus(); return; }
                  void this.answer(q, true, q.person_id ?? (pick ? Number(pick.value) : null));
                }}>${isNew ? "Add" : "Yes"}</button>
              </div>
            </li>`;
          })}</ul></section>`}
        </div>
      </div>`;
  }

  override render() {
    return html`<div class="flex flex-col h-full min-h-0">${this.view === "person" ? this.renderPerson() : this.view === "review" ? this.renderReview() : this.renderList()}</div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { "circle-section": CircleSection }
}
