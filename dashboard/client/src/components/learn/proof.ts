// "Am I getting better?", answered only with things that were counted: each measurement from the first to the latest, his
// voice then and now, and which take he picked himself when he didn't know which was which.
import { html, nothing, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { change, proofs, standing, stopsOf, VOICE, type LearnPath, type Proof, type Try, type VoicePart } from "@shared/learn-path";
import { TailwindElement } from "@/base/tailwind-element";
import { day, hours } from "./kit";
import "./play";
import { named } from "./who";

const W = 320, H = 92, PAD = 14;
const say = (p: Proof, v: number): string => p.id === "melody" || p.id === "pauses" ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v).toLocaleString("en");

@customElement("learn-proof")
export class LearnProof extends TailwindElement {
  @property({ attribute: false }) path: LearnPath | null = null;
  @property({ attribute: false }) tries: Try[] = [];
  /** The point he looks at: which line, which measurement. */
  @state() private at: { id: string; i: number } | null = null;

  private line(p: Proof) {
    const v = p.points.map((x) => x.value), edge = p.good ? VOICE[p.id as VoicePart].edge : ([0, 100] as const), lo = Math.min(...v, edge[0]), hi = Math.max(...v, edge[1]);
    const x = (i: number) => v.length < 2 ? W / 2 : PAD + i / (v.length - 1) * (W - PAD * 2), y = (n: number) => H - 10 - (n - lo) / (hi - lo || 1) * (H - 20);
    const on = this.at?.id === p.id ? this.at.i : null, look = p.points[on ?? v.length - 1]!, better = change(p), stop = stopsOf(this.path!).find((s) => s.id === look.stop);
    return html`<li class="ln-line-card">
      <div class="ln-stat"><b>${p.name}</b><span class=${better > 0 ? "up" : better < 0 ? "down" : ""}>${v.length < 2 ? "First measurement" : better > 0 ? html`<sc-icon name="lucide-check" aria-hidden="true"></sc-icon>Better than the first time` : better < 0 ? "The first time was better" : p.good && p.now >= p.good[0] && p.now <= p.good[1] ? "In the good range" : "Same as the first time"}</span></div>
      <p class="ln-now">${v.length > 1 ? html`<small>${say(p, v[0]!)}</small><sc-icon name="lucide-arrow-right" aria-label="then, now"></sc-icon>` : nothing}<strong>${say(p, p.now)}</strong> ${p.unit}</p>
      <svg viewBox="0 0 ${W} ${H}" role="group" aria-label=${`${p.name}, ${v.length} measurements`} @pointerleave=${() => { this.at = null; }}>
        ${p.good ? svg`<rect class="good" x="0" width=${W} y=${y(p.good[1])} height=${y(p.good[0]) - y(p.good[1])} rx="4"/>` : svg`<line class="base" x1="0" x2=${W} y1=${H - 10} y2=${H - 10}/>`}
        ${v.length > 1 ? svg`<polyline class="way" points=${v.map((n, i) => `${x(i)},${y(n)}`).join(" ")}/>` : nothing}
        ${v.map((n, i) => svg`<g class="spot ${i === (on ?? v.length - 1) ? "on" : ""}" tabindex="0" role="img" aria-label=${`${say(p, n)} ${p.unit}, ${day(p.points[i]!.at)}`} @pointerenter=${() => { this.at = { id: p.id, i }; }} @focus=${() => { this.at = { id: p.id, i }; }}><circle class="hit" cx=${x(i)} cy=${y(n)} r=${Math.max(12, Math.min(20, W / v.length / 2))}/><circle class="dot" cx=${x(i)} cy=${y(n)} r="4.5"/></g>`)}
      </svg>
      <p class="ln-read"><b>${say(p, look.value)}</b> on ${day(look.at)}${look.who ? `, ${named(look.who)}` : stop ? `, ${stop.title}` : ""}${p.good ? html`<span>Good: ${p.good[0]} to ${p.good[1]}</span>` : nothing}</p></li>`;
  }

  /** The stop he has spoken at most, first take and latest take. */
  private voices() {
    const by = new Map<string, Try[]>(); for (const t of this.tries) if (t.take) by.set(t.stop, [...(by.get(t.stop) ?? []), t]);
    const most = [...by.values()].sort((a, b) => b.length - a.length)[0]; if (!most) return nothing;
    const first = most[0]!, last = most.at(-1)!, blind = this.tries.filter((t) => "better" in t.parts), won = blind.filter((t) => t.parts["better"]).length;
    return html`<section class="ln-then"><h3>Your voice, ${first === last ? "the first take" : "then and now"}</h3>
      <div>${first === last ? nothing : html`<learn-play .src=${`/api/learn/tries/${first.id}/take`} .label=${`Then, ${day(first.at)}`}></learn-play>`}<learn-play .src=${`/api/learn/tries/${last.id}/take`} .label=${first === last ? day(last.at) : `Now, ${day(last.at)}`}></learn-play></div>
      ${blind.length ? html`<p class="ln-text">Without knowing which was which, you picked the newer take ${won} of ${blind.length} times.</p>` : nothing}</section>`;
  }

  protected override render() {
    if (!this.path) return nothing;
    const all = proofs(this.path, this.tries), saved = all.find((p) => p.sum), lines = all.filter((p) => !p.sum), again = lines.filter((p) => p.points.length > 1), better = again.filter((p) => change(p) > 0).length;
    if (!all.length) {
      const first = stopsOf(this.path).find((s) => !("planned" in s) && (s.kind === "speak" || s.kind === "talk")) ?? standing(this.path, this.tries).next;
      return html`<div class="ln-none"><learn-thing name="chart" .size=${96}></learn-thing><h3>Nothing is measured yet</h3><p class="ln-text center">Pace, pauses and melody of your voice. How much a client tells you. What people you teach remember. Every try puts a dot here, from the first one on.</p>${first ? html`<button class="ln-btn main" @click=${() => this.dispatchEvent(new CustomEvent("go-to", { detail: first.id }))}>Get the first one</button>` : nothing}</div>`;
    }
    return html`
      <p class="ln-verdict">${again.length ? html`<strong>${better} of ${again.length}</strong> things you measured more than once got better since the first time.` : "Your first measurements are in. Do a stop again and you'll see which way they move."}</p>
      ${this.voices()}
      <ul class="ln-lines">${lines.map((p) => this.line(p))}</ul>
      ${saved ? html`<section class="ln-then"><h3>Time you saved for real people</h3><p class="ln-now"><strong>${hours(saved.now)}</strong> every week</p><ul class="ln-saves">${saved.points.map((x) => html`<li><b>${hours(x.value)}</b> ${stopsOf(this.path!).find((s) => s.id === x.stop)?.title ?? ""}${x.who ? `, for ${named(x.who)}` : ""}</li>`)}</ul></section>` : nothing}`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-proof": LearnProof } }
