// A new path: say what you want to be able to do, and Claude writes it. Or take one that is ready.
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { PATHS_FULL } from "@shared/learn-path";
import type { LearnPathView, LearnStarter } from "@shared/types";
import { TailwindElement } from "@/base/tailwind-element";
import { ask } from "./kit";
import "./pictures";

const MINUTES = [10, 20, 40];
const long = (minutes: number): string => { const h = Math.round(minutes / 30) / 2; return h < 1 ? `${minutes} minutes` : `about ${h} hour${h === 1 ? "" : "s"}`; };

@customElement("learn-new-path")
export class LearnNewPath extends TailwindElement {
  @property({ attribute: false }) starters: LearnStarter[] = [];
  /** Titles of the paths he has already. */
  @property({ attribute: false }) have: string[] = [];
  /** His three places are taken, so there is nothing to start here. */
  @property({ type: Boolean }) full = false;
  @state() private goal = "";
  @state() private now = "";
  @state() private minutes = 20;
  @state() private busy = "";
  @state() private problem = "";
  private async start(what: string, body: unknown): Promise<void> {
    this.busy = what; this.problem = "";
    try { this.dispatchEvent(new CustomEvent("started", { detail: await ask<LearnPathView>("/api/learn/paths", "POST", body) })); }
    catch (e) { this.problem = (e as Error).message; } finally { this.busy = ""; }
  }
  protected override render() {
    const left = this.starters.filter((s) => !this.have.includes(s.title)), goal = this.goal.trim();
    if (this.full) return html`<p class="ln-full">${PATHS_FULL}</p>`;
    return html`
      <label class="ln-field"><b>What do you want to be able to do?</b><textarea class="ln-in" rows="2" maxlength="2000" placeholder="Hold a room of 50 people without notes" .value=${this.goal} @input=${(e: InputEvent) => { this.goal = (e.target as HTMLTextAreaElement).value; }}></textarea></label>
      ${goal ? html`<label class="ln-field"><b>What can you do already?</b><textarea class="ln-in" rows="2" maxlength="2000" placeholder="May stay empty" .value=${this.now} @input=${(e: InputEvent) => { this.now = (e.target as HTMLTextAreaElement).value; }}></textarea></label>
        <div class="ln-field"><b>Time for one stop</b><div class="ln-people" role="group">${MINUTES.map((m) => html`<button class="ln-pill ${m === this.minutes ? "on" : ""}" aria-pressed=${m === this.minutes} @click=${() => { this.minutes = m; }}>${m} minutes</button>`)}</div></div>` : nothing}
      ${this.problem ? html`<p class="ln-why bad" role="alert">${this.problem}</p>` : nothing}
      ${left.length ? html`<h4 class="ln-sub">Or start one that's ready</h4><div class="ln-opts">${left.map((s) => html`<button class="ln-opt ready" ?disabled=${!!this.busy} @click=${() => this.start(s.name, { starter: s.name })}><div><b>${s.title}</b><span>${s.goal}</span><div>${s.things.map((t) => html`<learn-thing .name=${t} .size=${40}></learn-thing>`)}<span>${s.stops} stops, ${long(s.minutes)}</span></div></div></button>`)}</div>` : nothing}
      <div class="ln-foot"><button class="ln-btn main" ?disabled=${!goal || !!this.busy} @click=${() => this.start("goal", { goal, ...(this.now.trim() ? { now: this.now.trim() } : {}), minutes: this.minutes })}>${this.busy === "goal" ? "One moment" : "Draw my path"}</button></div>`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-new-path": LearnNewPath } }
