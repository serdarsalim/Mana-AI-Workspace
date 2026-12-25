// What a client's card on a project (client-card.ts) and the client's own page (client-detail.ts) share: who's who, the
// rows of the business card and what's still to check. The client's own facts are edited where they stand and saved as
// he leaves them. People are only listed, a name and a role each: everything about them is kept and edited on their
// profile in Circles, one click away.

import { html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { patch } from "@/api/client";
import { openFromHere } from "@/components/ui/way-back";
import { clientHref, personHref } from "@/lib/tool-routes";
import type { Client, ClientPerson } from "@shared/lib/projects-types";
import { CARD_ROWS, CHECK_MAX } from "./client-model";
import { saveClients } from "./clients-store";
import { EditInPlace, ICON, metaRow } from "./page-parts";

/** A plain click does `run`; one that asks for a new tab is the browser's. */
const plainClick = (run: (e: MouseEvent) => void) => (e: MouseEvent): void => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  run(e);
};

/** A client's name as a link to their page. Inside Projects it opens in place of what's open, and the browser's history
 *  stays as it was. `current`: that page is open. */
export const clientLink = (c: Pick<Client, "id" | "name">, cls: string, content: unknown = c.name, current = false) => html`
  <a href=${clientHref(c.id)} class=${cls} aria-current=${current ? "true" : nothing}
    @click=${plainClick((e) => e.currentTarget!.dispatchEvent(new CustomEvent("open-client", { detail: c.id, bubbles: true, composed: true })))}>${content}</a>`;

/** Under a project's goal: who it's for, where they are and what they pay. `brief`: their card is right beside it, so
 *  only who. */
export const clientLine = (c: Client, brief = false) => clientLink(c, "group/client line-clamp-2 text-sm leading-relaxed text-ink-2", html`
  <span class="text-muted">Client:</span> <span class="font-medium text-link group-hover/client:underline underline-offset-2">${c.name}</span>
  ${c.address && !brief ? html`<span> · </span><span class="inline-block max-w-[45%] truncate align-bottom" title=${c.address}>${c.address}</span>` : nothing}
  ${c.deal && !brief ? html`<span> · </span>${c.deal}` : nothing}`);

export abstract class ClientParts extends TailwindElement {
  @property({ attribute: false }) client!: Client;
  @state() protected error = "";
  protected edit = new EditInPlace(this);

  protected async save(run: () => Promise<unknown>, change?: (all: Client[]) => Client[]): Promise<void> {
    this.error = "";
    this.error = await saveClients(run, change);
  }

  protected saveClient(fields: Partial<Client>): void {
    const { id } = this.client;
    void this.save(() => patch(`/api/clients/${id}`, fields), (all) => all.map((c) => (c.id === id ? { ...c, ...fields } : c)));
  }

  /** Who works there. Each opens their profile in Circles, which leads back here under this page's name, `page`. */
  protected renderPeople(page: string, menu?: (e: Event, p: ClientPerson) => void) {
    return html`<ul class="divide-y divide-line/70">${this.client.people.map((p) => html`
      <li class="flex items-center">
        <a href=${personHref(p.id)} class="group/person grid min-w-0 flex-1 grid-cols-1 gap-x-4 px-4 py-2.5 text-sm hover:bg-hover @lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]"
          @click=${plainClick(() => openFromHere(personHref(p.id), page))}>
          <span class="truncate font-medium text-link group-hover/person:underline underline-offset-2" title=${p.name}>${p.name}</span>
          ${p.role ? html`<span class="truncate text-ink-2" title=${p.role}>${p.role}</span>` : nothing}
        </a>
        ${menu ? html`<button type="button" class="${ICON} mx-2" aria-label="More for ${p.name}" title="More" aria-haspopup="menu" @click=${(e: Event) => menu(e, p)}><sc-icon name="lucide-ellipsis" aria-hidden="true"></sc-icon></button>` : nothing}
      </li>`)}</ul>`;
  }

  /** Rows of the business card, as metaRow()s. */
  protected renderRows(rows: ReadonlyArray<(typeof CARD_ROWS)[number]>) {
    return rows.map(([key, label, placeholder]) => metaRow(label, this.edit.text(key, this.client[key], { display: "text-sm text-ink", label, placeholder, truncate: false },
      (v) => this.saveClient({ [key]: v || null }))));
  }

  /** Open doubts, each gone once it's settled, and the field that adds one. */
  protected renderChecks() {
    const items = this.client.to_check;
    return html`
      ${items.length ? html`<ul>${items.map((item, at) => html`
        <li class="group flex items-start gap-2.5 px-4 py-1.5">
          <span class="mt-[9px] mx-1.5 size-1.5 shrink-0 rounded-full bg-ink/35" aria-hidden="true"></span>
          <span class="min-w-0 flex-1 text-sm leading-relaxed text-ink wrap-break-word">${item}</span>
          <button type="button" class="${ICON} !w-7 !h-7 -my-0.5 -mr-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
            aria-label="Remove: ${item}" title="Remove" @click=${() => this.saveClient({ to_check: items.filter((_, i) => i !== at) })}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>
        </li>`)}</ul>` : nothing}
      <div class="px-3 py-1.5">${this.edit.text("check", null, { display: "text-sm", label: "Something to check", placeholder: "Add something to check", max: CHECK_MAX },
        (v) => this.saveClient({ to_check: [...items, v] }))}</div>`;
  }
}
