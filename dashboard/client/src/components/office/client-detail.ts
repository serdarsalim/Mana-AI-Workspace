// A client's own page in the Projects pane, at #/app/office?client=<id>: who they are, who's who there, what's still to
// check, and every project of theirs with its blockers added up. What's known about the client is edited here where it
// stands; a person opens on their profile in Circles, a project on its own page.

import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { post, put, del } from "@/api/client";
import { openMenu } from "@/components/ui/open-menu";
import { wayBack } from "@/components/ui/way-back";
import { StoreController } from "@/store/lit-binding";
import type { Client, ClientPerson, ProjectSummary } from "@shared/lib/projects-types";
import { roleLine } from "../circle/circle-format";
import { blockedCount, CARD_ROWS, projectsOf } from "./client-model";
import { ClientParts } from "./client-parts";
import { clientsStore } from "./clients-store";
import { ADD, CARD, CARD_TITLE, errorLine, ICON, META } from "./page-parts";
import { projectRow, STATUS_TAG } from "./project-row";
import { openPicker, type Picker, type PickOption } from "./search-picker";

/** Somebody in Circles, as /api/circle lists them. */
interface Someone { id: number; name: string; title: string | null; company: string | null; heard_as: string | null }

const plus = html`<sc-icon name="lucide-plus" aria-hidden="true"></sc-icon>`;
const more = html`<sc-icon name="lucide-ellipsis" aria-hidden="true"></sc-icon>`;

@customElement("client-detail")
export class ClientDetailView extends ClientParts {
  /** Every project, from the list: undefined until it's in, null when it couldn't be read. */
  @property({ attribute: false }) projects?: ProjectSummary[] | null;
  @property({ type: Number }) staleDays = 14;
  /** The list isn't beside it, so the page has a way back to it. */
  @property({ type: Boolean, reflect: true }) alone = false;
  private picker: Picker | null = null;

  constructor() {
    super();
    new StoreController(this, clientsStore);
  }

  override disconnectedCallback(): void {
    this.picker?.close();
    super.disconnectedCallback();
  }

  // An open picker ticks what was just picked.
  override updated(): void { this.picker?.draw(); }

  // To office-section.ts, which has every page and the list.
  private send(what: "close-client" | "open-project" | "reload", detail?: ProjectSummary): void {
    this.dispatchEvent(new CustomEvent(what, { detail, bubbles: true, composed: true }));
  }

  // ── What the page does ───────────────────────────────────────────────────

  private menu(e: Event, label: string, entries: Parameters<typeof openMenu>[0]["entries"]): void {
    openMenu({ anchor: e.currentTarget as HTMLElement, label, entries, side: "out" });
  }

  private pageMenu(e: Event): void {
    this.menu(e, "More", [
      ...(this.client.to_check.length ? [] : [{ label: "Add something to check", icon: "lucide-plus", run: () => this.edit.open("check") }]),
      { label: "Remove client", icon: "lucide-trash-2", run: () => this.removeClient() },
    ]);
  }

  // Not shown before it's done: the page goes with the client, and a removal that fails is said on it.
  private removeClient(): void {
    const { id, name } = this.client;
    if (!confirm(`Remove ${name} and what's written here about them? Their projects and people stay. This can't be undone.`)) return;
    void this.save(() => del(`/api/clients/${id}`));
  }

  private personMenu = (e: Event, p: ClientPerson): void => {
    this.menu(e, p.name, [{ label: "Remove from this client", icon: "lucide-x", run: () => this.removePerson(p.id) }]);
  };

  private change(run: () => Promise<unknown>, next: (c: Client) => Client): void {
    const { id } = this.client;
    void this.save(run, (all) => all.map((c) => (c.id === id ? next(c) : c)));
  }

  private removePerson(person: number): void {
    this.change(() => del(`/api/clients/${this.client.id}/people/${person}`), (c) => ({ ...c, people: c.people.filter((p) => p.id !== person) }));
  }

  /** Somebody from Circles, or somebody new, added there the way Circles adds one, in the Work circle. */
  private addPerson(e: Event): void {
    const { id } = this.client;
    let people: Someone[] | string | null = null;
    const picker = openPicker({
      anchor: e.currentTarget as HTMLElement, label: "Add a person", placeholder: "Find somebody or type a new name",
      options: () => (Array.isArray(people)
        ? people.filter((p) => !this.client.people.some((x) => x.id === p.id)).map((p) => ({ id: p.id, label: p.name, sub: roleLine(p) }))
        : people),
      pick: ({ id: person }) => {
        const p = (people as Someone[]).find((x) => x.id === person)!;
        this.change(() => put(`/api/clients/${id}/people/${person}`, {}),
          (c) => ({ ...c, people: [...c.people, { id: p.id, name: p.name, role: p.title, handles: null, heard_as: p.heard_as }] }));
      },
      add: {
        row: (name) => `Add "${name}" as a new person`,
        run: (name) => void this.save(async () => {
          const made = await post<{ id: number }>("/api/circle/person", { name, circle: "Work" });
          await put(`/api/clients/${id}/people/${made.id}`, {});
        }),
      },
    });
    this.picker = picker;
    if (!picker) return;
    void fetch("/api/circle").then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      people = ((await r.json()) as { people: Someone[] }).people;
    }).catch(() => { people = "The list didn't load. Close this and try again."; }).then(() => picker.draw());
  }

  /** Every project, the client's own ticked: picking one links it, or unlinks it. */
  private pickProjects(e: Event): void {
    const own = (id: number) => this.client.app_ids.includes(id);
    this.picker = openPicker({
      anchor: e.currentTarget as HTMLElement, label: "Add or remove projects", placeholder: "Find a project", several: true,
      options: () => (this.projects ?? []).flatMap((p): PickOption[] => (p.id == null ? [] : [{ id: p.id, label: p.name, sub: STATUS_TAG[p.status ?? ""], on: own(p.id) }]))
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" })),
      pick: ({ id }) => {
        const path = `/api/clients/${this.client.id}/apps/${id}`;
        if (own(id)) this.change(() => del(path), (c) => ({ ...c, app_ids: c.app_ids.filter((a) => a !== id) }));
        else this.change(() => put(path), (c) => ({ ...c, app_ids: [...c.app_ids, id] }));
      },
    });
  }

  // ── What it shows ────────────────────────────────────────────────────────

  private renderTitle(c: Client, own: ProjectSummary[] | null) {
    const blocked = (own ?? []).reduce((n, p) => n + blockedCount(p), 0);
    return html`
      <header class="rounded-2xl bg-surface px-5 py-5 ring-1 ring-inset ring-line @lg:px-6">
        <div class="flex items-start gap-3">
        <div class="-mx-1 min-w-0 flex-1">
          <h1 class="text-xl font-semibold text-ink">${this.edit.text("name", c.name, { display: "text-xl font-semibold text-ink", label: "Name" }, (v) => { if (v) this.saveClient({ name: v }); })}</h1>
          <p class="min-h-5 px-1 text-sm text-muted">${own?.length ? html`${own.length} ${own.length === 1 ? "project" : "projects"}${blocked
            ? html` · <span class="font-medium text-red-500">${blocked} blocked</span>` : nothing}` : nothing}</p>
          <div class="mt-3 max-w-[65ch]">${this.edit.text("about", c.about, { display: "text-base leading-relaxed text-ink-2", label: "What they do", placeholder: "What they do", truncate: false }, (v) => this.saveClient({ about: v || null }))}</div>
        </div>
        <button type="button" class="${ICON} -mr-2" aria-label="More" title="More" aria-haspopup="menu" @click=${(e: Event) => this.pageMenu(e)}>${more}</button>
        </div>
      </header>`;
  }

  private failed(what: string) {
    return html`Couldn't load ${what}. <button type="button" class="underline hover:text-ink" @click=${() => this.send("reload")}>Try again</button>`;
  }

  /** A card whose top row holds the button that adds to it. */
  private renderList(title: string, button: unknown, content: unknown) {
    return html`
      <section class=${CARD}>
        <div class="flex min-h-11 items-center justify-between gap-3 bg-hover/60 pl-4 pr-2">
          <h2 class="text-sm font-semibold text-ink">${title}</h2>
          ${button}
        </div>
        ${content}
      </section>`;
  }

  private renderCards(c: Client) {
    const own = this.projects ? projectsOf(c, this.projects) : null;
    const empty = (text: unknown) => html`<p class="px-4 py-3.5 text-sm text-muted">${text}</p>`;
    return html`
      ${this.renderTitle(c, own)}
      <div class="space-y-4">
        ${this.error ? html`<div class="sticky top-2 z-10 ${CARD}">${errorLine(this.error)}</div>` : nothing}
        <section class=${CARD}>
          <h2 class=${CARD_TITLE}>Business card</h2>
          <dl class="${META} px-4 py-3">${this.renderRows(CARD_ROWS)}</dl>
        </section>
        ${this.renderList("Who's who",
          html`<button type="button" class=${ADD} aria-label="Add a person" aria-haspopup="dialog" @click=${(e: Event) => this.addPerson(e)}>${plus}Add</button>`,
          c.people.length ? this.renderPeople(c.name, this.personMenu) : empty("Nobody yet."))}
        ${c.to_check.length || this.edit.field === "check" ? html`
          <section class=${CARD}>
            <h2 class=${CARD_TITLE}>To check</h2>
            <div class="py-1.5">${this.renderChecks()}</div>
          </section>` : nothing}
        ${this.renderList("Projects",
          html`<button type="button" class=${ADD} aria-haspopup="dialog" ?disabled=${!own} @click=${(e: Event) => this.pickProjects(e)}>Add or remove</button>`,
          own?.length ? html`<ul class="divide-y divide-line/70">${own.map((p) => projectRow(p, this.staleDays, () => this.send("open-project", p), { pad: "px-4" }))}</ul>`
            : empty(own ? "No projects yet." : this.projects === null ? this.failed("projects") : "Loading…"))}
      </div>`;
  }

  override render() {
    const c = this.client as Client | undefined; // not in yet, when the page is opened by its address
    return html`
      <div class="h-full min-h-0 overflow-y-auto bg-bg @container [scrollbar-gutter:stable]">
        <div class="mx-auto w-full max-w-[50rem] space-y-5 px-4 ${this.alone ? "pt-3" : "pt-5"} pb-10 @lg:px-7">
          ${this.alone ? html`<nav aria-label="Client navigation" class="by-lights">${wayBack("Projects", () => this.send("close-client"))}</nav>` : nothing}
          ${c ? this.renderCards(c) : html`<p class="px-2 text-sm text-muted">${clientsStore.getState().failed ? this.failed("this client") : "Loading…"}</p>`}
        </div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "client-detail": ClientDetailView;
  }
}
