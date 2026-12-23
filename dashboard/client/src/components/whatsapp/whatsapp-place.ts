// An issue Mana wasn't sure where to file, on the chat it came from: what it is, a list of where it can go (his projects,
// and the sheets no project has), and File it. The watcher files it (POST /place) and then does what it would have done.
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { DEMO_TOAST, loadPlaces, placeIssue, type Places } from "./whatsapp-api";
import { BTN_SECONDARY } from "./whatsapp-ui";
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

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    const a = await loadPlaces();
    if (a.data) this.places = a.data;
    this.error = a.data || a.demo ? "" : a.error;
  }

  private tell(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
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
    return html`<p id=${id}>Mana wasn't sure where this goes:</p>
      <p class="wa-did-look">${this.problem}</p>
      <div class="wa-place">
        <select aria-labelledby=${id} ?disabled=${this.busy || !p} @change=${(e: Event) => { this.picked = (e.target as HTMLSelectElement).value; }}>
          <option value="" ?selected=${!this.picked}>${p || this.error ? "Choose where" : "Loading…"}</option>
          ${p?.projects.length ? html`<optgroup label="Projects">${p.projects.map((x) => html`<option value=${`app:${x.id}`}>${x.name}</option>`)}</optgroup>` : nothing}
          ${p?.sheets.length ? html`<optgroup label="Sheets">${p.sheets.map((x) => html`<option value=${`sheet:${x.id}`}>${x.name}</option>`)}</optgroup>` : nothing}
          <option value="none">Nowhere, leave it out</option>
        </select>
        <button type="button" class=${BTN_SECONDARY} ?disabled=${this.busy || !this.picked} @click=${() => void this.file()}>${this.busy ? "Filing…" : this.picked === "none" ? "Leave it out" : "File it"}</button>
      </div>
      ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}`;
  }
}

declare global { interface HTMLElementTagNameMap { "wa-place": WaPlace } }
