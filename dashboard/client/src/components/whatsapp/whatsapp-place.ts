// An issue Mana wasn't sure where to file, on the chat it came from: what it is, a button that opens the places it can go
// (his projects, and the sheets no project has) with a field to find one by typing, and File it, a tick named on hover (Try again when the list didn't load). The watcher files it (POST /place) and then does what it would have done.
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { DEMO_TOAST, loadPlaces, placeIssue, type Places } from "./whatsapp-api";
import { BTN_SECONDARY } from "./whatsapp-ui";
import { openPicker, type PickOption, type Picker } from "@/components/office/search-picker";
import "@/components/ui/sc-icon";
import "@/components/ui/sc-tooltip";
import { placeOf } from "./whatsapp-view";

@customElement("wa-place")
export class WaPlace extends TailwindElement {
  @property() chat = "";
  /** The batch the issue is in, and which of its issues it is. */
  @property() batch = "";
  @property({ type: Number }) i = 0;
  @property() problem = "";

  @state() private places: Places | null = null;
  @state() private picked = "";
  @state() private busy = false;
  @state() private error = "";
  /** The list of places didn't load: the button asks for it again. */
  @state() private failed = false;
  private picker: Picker | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.picker?.close();
  }

  private async load(): Promise<void> {
    this.failed = false;
    const a = await loadPlaces();
    if (a.data) this.places = a.data;
    // Why the list didn't come is the watcher's wording, not something he can act on: say what he sees and offer a retry.
    this.failed = !a.data && !a.demo;
    this.error = this.failed ? "The list of places didn't load." : "";
  }

  private tell(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  /** Every place there is, with the value File it sends (placeOf). */
  private spots(): Array<{ value: string; label: string; group?: string }> {
    const p = this.places;
    if (!p) return [];
    return [
      { value: "none", label: "Nowhere, leave it out" },
      ...p.projects.map((x) => ({ value: `app:${x.id}`, label: x.name, group: "Projects" })),
      ...p.sheets.map((x) => ({ value: `sheet:${x.id}`, label: x.name, group: "Sheets" })),
    ];
  }

  private choose(e: Event): void {
    const spots = this.spots();
    this.picker = openPicker({
      anchor: e.currentTarget as HTMLElement, label: "Where to file this?", placeholder: "Find a project or sheet",
      options: () => spots.map((x, id): PickOption => ({ id, label: x.label, group: x.group, on: x.value === this.picked })),
      pick: (o) => { this.picked = spots[o.id]!.value; },
    });
  }

  private async file(): Promise<void> {
    if (this.busy || !this.picked) return;
    this.busy = true;
    this.error = "";
    const to = placeOf(this.picked);
    const a = await placeIssue(this.chat, this.batch, this.i, to);
    this.busy = false;
    if (a.demo || a.dev) return this.tell("wa-toast", { text: a.dev ? "Dev copy: nothing was filed." : DEMO_TOAST, tone: "info" });
    if (!a.ok) {
      this.error = a.error;
      // The last message's sits right over the composer, so the line it adds would be out of sight.
      await this.updateComplete;
      this.querySelector("[role=alert]")?.scrollIntoView({ block: "nearest" });
      return;
    }
    this.tell("wa-toast", { text: to ? `Filed${a.data?.no != null ? ` as ${a.data.no}` : ""}.` : "Left out.", tone: "info" });
    this.tell("wa-placed");
  }

  override render() {
    const p = this.places;
    const id = `wa-place-${this.batch}-${this.i}`;
    const picked = this.spots().find((x) => x.value === this.picked);
    const go = this.busy ? "Filing…" : this.picked === "none" ? "Leave it out" : "File it";
    return html`<p id=${id}>Where to file this?</p>
      <p class="wa-did-look">${this.problem}</p>
      <div class="wa-place">
        <button type="button" id=${`${id}-to`} class="wa-place-to" aria-haspopup="dialog" aria-labelledby=${`${id} ${id}-to`}
          ?disabled=${this.busy || !p} @click=${(e: Event) => this.choose(e)}><span>${picked?.label ?? (p ? "Choose where" : this.failed ? "No list" : "Loading…")}</span><sc-icon name="lucide-chevron-down" aria-hidden="true"></sc-icon></button>
        ${this.failed
          ? html`<button type="button" class=${BTN_SECONDARY} @click=${() => void this.load()}>Try again</button>`
          : html`<sc-tooltip content=${go}><button type="button" class="wa-icon" aria-label=${go} ?disabled=${this.busy || !this.picked} @click=${() => void this.file()}><sc-icon name="lucide-check" aria-hidden="true"></sc-icon></button></sc-tooltip>`}
      </div>
      ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}`;
  }
}

declare global { interface HTMLElementTagNameMap { "wa-place": WaPlace } }
