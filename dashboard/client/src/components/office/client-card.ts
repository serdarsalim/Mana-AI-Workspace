// Who a project is for, on its page: <client-card> when that's one client (who's who, the deal, what's still to check),
// and <client-links>, the Client row in Project details that links and unlinks them. A project two clients use gets no
// card: it isn't about either one, and each has a page of its own (client-detail.ts).

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { post, put, del } from "@/api/client";
import { openMenu } from "@/components/ui/open-menu";
import { StoreController } from "@/store/lit-binding";
import type { Client } from "@shared/lib/projects-types";
import { clientsOf, DEAL_ROWS, sameName } from "./client-model";
import { ClientParts, clientLink } from "./client-parts";
import { clientsStore, loadClients, saveClients } from "./clients-store";
import { CARD, CARD_TITLE, errorLine, ICON, META } from "./page-parts";
import { openPicker, type Picker } from "./search-picker";

@customElement("client-card")
export class ClientCard extends ClientParts {
  /** The project's name: what somebody's profile leads back to. */
  @property() page = "";

  override render() {
    const c = this.client;
    const deal = DEAL_ROWS.filter(([key]) => c[key] || this.edit.field === key);
    return html`
      <section class=${CARD}>
        <h2 class="${CARD_TITLE} truncate" title=${c.name}>${c.name}</h2>
        ${errorLine(this.error)}
        ${c.people.length ? this.renderPeople(this.page) : nothing}
        ${deal.length ? html`<dl class="${META} px-4 py-3">${this.renderRows(deal)}</dl>` : nothing}
        <div class="pt-1 pb-2">
          ${c.to_check.length ? html`<h3 class="px-4 py-1.5 text-xs font-semibold text-ink">To check</h3>` : nothing}
          ${this.renderChecks()}
        </div>
      </section>`;
  }
}

@customElement("client-links")
export class ClientLinks extends TailwindElement {
  /** The project's id in the directory. */
  @property({ type: Number }) app!: number;
  @state() private error = "";
  @state() private adding = ""; // a new client on its way to the server
  private picker: Picker | null = null;

  constructor() {
    super();
    new StoreController(this, clientsStore);
  }

  override disconnectedCallback(): void {
    this.picker?.close();
    super.disconnectedCallback();
  }

  // The clients can come in while he's looking for one.
  override updated(): void { this.picker?.draw(); }

  private link(id: number): void {
    void this.save(() => put(`/api/clients/${id}/apps/${this.app}`),
      (all) => all.map((c) => (c.id === id ? { ...c, app_ids: [...c.app_ids, this.app] } : c)));
  }

  private unlink(id: number): void {
    void this.save(() => del(`/api/clients/${id}/apps/${this.app}`),
      (all) => all.map((c) => (c.id === id ? { ...c, app_ids: c.app_ids.filter((a) => a !== this.app) } : c)));
  }

  private async create(name: string): Promise<void> {
    this.adding = name;
    await this.save(async () => {
      const { id } = await post<{ id: number }>("/api/clients", { name });
      await put(`/api/clients/${id}/apps/${this.app}`);
    });
    this.adding = "";
  }

  private async save(run: () => Promise<unknown>, change?: (all: Client[]) => Client[]): Promise<void> {
    this.error = "";
    this.error = await saveClients(run, change);
  }

  private pick(anchor: HTMLElement): void {
    const all = () => clientsStore.getState().clients;
    this.picker = openPicker({
      anchor, label: "Add client", placeholder: "Find a client or type a new name",
      options: () => all().filter((c) => !c.app_ids.includes(this.app)).map((c) => ({ id: c.id, label: c.name, sub: c.about })),
      pick: (c) => this.link(c.id),
      add: { row: (name) => `Add "${name}"`, free: (name) => !all().some((c) => sameName(c.name, name)), run: (name) => void this.create(name) },
    });
  }

  private menu(e: Event, c: Client): void {
    const anchor = e.currentTarget as HTMLElement;
    openMenu({ anchor, label: c.name, side: "in", entries: [
      { label: "Add another client", icon: "lucide-plus", run: () => this.pick(anchor) },
      { label: "Unlink from this project", icon: "lucide-x", run: () => this.unlink(c.id) },
    ] });
  }

  override render() {
    const { clients, loaded, failed } = clientsStore.getState();
    const quiet = "rounded px-1 py-0.5 text-left text-sm text-muted hover:bg-hover";
    if (failed) return html`<button type="button" class=${quiet} @click=${() => void loadClients(true)}>Couldn't load clients. Try again</button>`;
    if (!loaded) return nothing;
    const linked = clientsOf(clients, this.app);
    return html`
      ${linked.map((c) => html`
        <div class="flex min-w-0 items-center gap-1">
          ${clientLink(c, "min-w-0 truncate rounded px-1 py-0.5 text-sm text-link hover:underline underline-offset-2")}
          <button type="button" class="${ICON} !w-7 !h-7 -my-1" aria-label="More for ${c.name}" title="More" aria-haspopup="menu" @click=${(e: Event) => this.menu(e, c)}><sc-icon name="lucide-ellipsis" aria-hidden="true"></sc-icon></button>
        </div>`)}
      ${this.adding ? html`<span class="block px-1 py-0.5 text-sm text-muted">Adding ${this.adding}…</span>`
        : linked.length ? nothing : html`<button type="button" class="w-full ${quiet}" aria-haspopup="listbox" @click=${(e: Event) => this.pick(e.currentTarget as HTMLElement)}>Add client</button>`}
      ${this.error ? html`<p role="alert" class="px-1 text-sm text-nsc-red">${this.error}</p>` : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "client-card": ClientCard;
    "client-links": ClientLinks;
  }
}
