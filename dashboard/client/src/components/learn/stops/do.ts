// A task in his own work. It counts when it is done, and says what it changed for whom: minutes a week, and proof.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { Parts } from "@shared/learn-path";
import { hours, StopScreen, stepTo } from "../kit";
import "../who";

const MINUTES = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 420, 600, 900, 1200];
/** A photo small enough to send from far away. */
async function shrink(file: File, most = 1400): Promise<string> {
  const img = await createImageBitmap(file), k = Math.min(1, most / Math.max(img.width, img.height)), c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height); img.close(); return c.toDataURL("image/jpeg", .82);
}

@customElement("learn-do")
export class LearnDo extends StopScreen<"do"> {
  @state() private done = new Set<number>();
  @state() private who = "";
  /** Places in MINUTES. They start at nothing: a number he didn't give would count as proof. */
  @state() private was = 0;
  @state() private now = 0;
  @state() private link = "";
  @state() private busy = false;
  @state() private note = "";
  protected override updated(): void { stepTo(this, this.done.size, this.stop.steps.length); }
  private tick(i: number): void { const s = new Set(this.done); if (!s.delete(i)) s.add(i); this.done = s; }
  private get good(): boolean { return /^https:\/\/[^\s"<>]+$/.test(this.link) || this.link.startsWith("/api/uploads/"); }

  private async paste(): Promise<void> { try { this.link = (await navigator.clipboard.readText()).trim(); this.note = this.good ? "" : "What you copied isn't a link that starts with https://."; } catch { this.note = "The browser didn't let Mana read what you copied. Paste it into the field."; } }
  private async photo(e: Event): Promise<void> {
    const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
    this.busy = true; this.note = "";
    try {
      const r = await fetch("/api/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dataUrl: await shrink(file), name: file.name }) });
      if (!r.ok) throw new Error(String(r.status)); this.link = (await r.json() as { url: string }).url;
    } catch { this.note = "The photo didn't go through. Try it again."; } finally { this.busy = false; }
  }
  private end(): void {
    const parts: Parts = { done: 1 }, before = MINUTES[this.was]!, after = MINUTES[this.now]!;
    if (this.stop.saves) Object.assign(parts, { before, after, saved: Math.max(0, before - after) });
    this.finish({ parts, ...(this.who ? { who: this.who } : {}), ...(this.good ? { link: this.link } : {}) });
  }

  protected override render() {
    const { ask, steps, proof, saves } = this.stop, all = this.done.size === steps.length, saved = MINUTES[this.was]! - MINUTES[this.now]!;
    return html`<p class="ln-text big">${ask}</p>
      <ol class="ln-steps">${steps.map((s, i) => html`<li class=${this.done.has(i) ? "done" : ""}><button aria-pressed=${this.done.has(i)} @click=${() => this.tick(i)}><i>${this.done.has(i) ? html`<sc-icon name="lucide-check" aria-hidden="true"></sc-icon>` : i + 1}</i><span>${s}</span></button></li>`)}</ol>
      ${saves ? html`<h4 class="ln-sub">What did it change?</h4>
        <div class="ln-slides">${([["Before", "was"], ["Now", "now"]] as const).map(([name, k]) => html`<label><span>${name}</span><input type="range" min="0" max=${MINUTES.length - 1} .value=${String(this[k])} @input=${(e: InputEvent) => { this[k] = Number((e.target as HTMLInputElement).value); }} aria-valuetext=${`${hours(MINUTES[this[k]]!)} a week`} /><b>${hours(MINUTES[this[k]]!)}</b></label>`)}</div>
        <p class="ln-saved ${saved > 0 ? "yes" : ""}">${saved > 0 ? html`<b>${hours(saved)}</b> saved every week` : this.was ? "Nothing saved yet" : "How long did it take every week, and how long now?"}</p>
        <h4 class="ln-sub">For whom?</h4><learn-who .people=${this.people} .value=${this.who} @who=${(e: CustomEvent<string>) => { this.who = e.detail; }}></learn-who>` : nothing}
      ${proof === "link" ? html`<h4 class="ln-sub">Something others can open</h4><div class="ln-link"><input class="ln-in" type="url" inputmode="url" placeholder="https://" aria-label="Link" .value=${this.link} @input=${(e: InputEvent) => { this.link = (e.target as HTMLInputElement).value.trim(); this.note = ""; }} /><button class="ln-btn small" @click=${() => this.paste()}>Paste</button></div>` : nothing}
      ${proof === "photo" ? html`<h4 class="ln-sub">A photo of it</h4>${this.link ? html`<img class="ln-photo" src=${this.link} alt="Your photo" />` : nothing}<label class="ln-btn wide ${this.busy ? "busy" : ""}"><sc-icon name="lucide-image" aria-hidden="true"></sc-icon>${this.busy ? "Sending" : this.link ? "Another photo" : "Add a photo"}<input type="file" accept="image/*" hidden ?disabled=${this.busy} @change=${this.photo} /></label>` : nothing}
      ${this.note ? html`<p class="ln-why bad" role="alert">${this.note}</p>` : nothing}
      <div class="ln-foot"><span class="ln-count">${this.done.size} of ${steps.length} done</span><button class="ln-btn main" ?disabled=${!all || this.busy} @click=${() => this.end()}>${!all || proof === "none" || this.good ? "It's done" : "Done, without proof"}</button></div>`;
  }
}
