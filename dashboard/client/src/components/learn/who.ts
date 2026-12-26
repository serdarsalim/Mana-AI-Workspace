// Who it was with: a tap on somebody he has done it with before, or on what they are to him. A name can be typed, never has to be.
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

const ANYBODY = ["Family", "A friend", "A client", "A colleague"];
/** The same inside a sentence. */
export const named = (who: string): string => who === "Family" ? "your family" : ANYBODY.includes(who) ? who[0]!.toLowerCase() + who.slice(1) : who;

@customElement("learn-who")
export class LearnWho extends TailwindElement {
  @property({ attribute: false }) people: string[] = [];
  @property() value = "";
  @state() private typing = false;
  private say(who: string): void { this.value = who; this.dispatchEvent(new CustomEvent("who", { detail: who })); }
  protected override render() {
    const all = [...new Set([...this.people, ...ANYBODY])], typed = this.value && !all.includes(this.value) ? this.value : "";
    return html`<div class="ln-people" role="group">${all.map((p) => html`<button class="ln-pill ${p === this.value ? "on" : ""}" aria-pressed=${p === this.value} @click=${() => { this.typing = false; this.say(p); }}>${p}</button>`)}
      ${this.typing || typed ? html`<input class="ln-in" maxlength="60" placeholder="Their name" aria-label="Their name" .value=${typed} @input=${(e: InputEvent) => this.say((e.target as HTMLInputElement).value.trim())} />` : html`<button class="ln-pill" @click=${() => { this.typing = true; this.say(""); void this.updateComplete.then(() => this.querySelector("input")?.focus()); }}><sc-icon name="lucide-plus" aria-hidden="true"></sc-icon>A name</button>`}${nothing}</div>`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-who": LearnWho } }
