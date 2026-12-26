// What a try came to, right after it: what was counted, whether the lamps come on, how far the chapter is, and what is next.
import { html, nothing, type TemplateResult } from "lit";
import { closeness, passMark, score, VOICE, type Chapter, type Parts, type Standing, type Stop, type Try, type VoicePart } from "@shared/learn-path";
import { hours, type Outcome } from "./kit";
import { KIND } from "./pictures";

/** The count in words he can check himself. */
export function counted(s: Stop, p: Parts): string {
  const right = p["right"] ?? 0, of = p["of"] ?? 0;
  switch (s.kind) {
    case "watch": case "cards": case "sort": return `${right} of ${of} right the first time`;
    case "order": return `${right} of ${of} in the right place`;
    case "pick": return `${right} of ${of} points`;
    case "spot": return `${right} of ${of} weak spots found${p["wrong"] ? `, ${p["wrong"]} marked that ${p["wrong"] === 1 ? "was" : "were"} fine` : ""}`;
    case "talk": return `${right} of ${of} needs found, ${p["fit"] ? "and your offer fitted" : "but your offer didn't fit"}`;
    case "teach": return `${right} of ${of} answered right by the person you taught`;
    case "do": return p["saved"] ? `${hours(p["saved"])} saved every week` : "Done in real life";
    case "speak": { if ("planned" in s) return ""; const [low, high] = s.seconds, t = p["seconds"] ?? 0, n = (Object.keys(VOICE) as VoicePart[]).filter((k) => closeness(p[k] ?? 0, VOICE[k].good, VOICE[k].edge) === 1).length + (t >= low && t <= high ? 1 : 0); return `${n} of 4 in range`; }
  }
}

export interface Result { stop: Stop; chapter: Chapter; where: Standing; outcome: Outcome; tried: Try | null; failed?: string; tries: Try[]; busy: boolean; next: Stop | null; retry(): void; again(): void; onward(): void; back(): void }
export function resultOf(r: Result): TemplateResult {
  const { stop: s, chapter: c, where: w, next, outcome: { parts } } = r, value = score(s, parts), need = passMark(s), on = value >= need, before = r.tries.filter((t) => t.stop === s.id && t !== r.tried && t.id !== r.tried?.id), top = before.length ? Math.max(...before.map((t) => t.score)) : null, lit = on || top !== null && top >= need;
  // the first time he speaks there is nothing to compare with yet, and that is worth saying
  const first = s.kind === "speak" && !r.tries.some((t) => t.id !== r.tried?.id && "wpm" in t.parts);
  const best = s.kind === "do" ? nothing : top === null ? first ? html`<p class="ln-best">This is your starting point. Later takes are compared with it.</p>` : nothing : value > top + .005 ? html`<p class="ln-best"><sc-icon name="lucide-trending-up" aria-hidden="true"></sc-icon>Your best one here so far</p>` : html`<p class="ln-best">Your best here: ${Math.round(top * 100)}%</p>`;
  return html`<div class="ln-result ${on ? "on" : ""}">
    <div class="ln-ring" style="--v:${value * 360}deg;--need:${need * 360}deg" role="img" aria-label=${`${Math.round(value * 100)} percent, ${Math.round(need * 100)} needed`}><i></i>${s.kind === "do" ? html`<sc-icon name="lucide-check" aria-hidden="true"></sc-icon>` : html`<b>${Math.round(value * 100)}<small>%</small></b>`}</div>
    <h3>${on ? "The lamps are on" : lit ? "The lamps stay on" : "Not lit yet"}</h3>
    <p class="ln-text center">${counted(s, parts)}${on || s.kind === "do" ? "" : lit ? " this time" : `. The lamps come on at ${Math.round(need * 100)}%.`}</p>
    ${best}
    <div class="ln-row" role="img" aria-label=${`${c.stops.filter((x) => w.done.has(x.id)).length} of ${c.stops.length} stops in this chapter are done`}>${c.stops.map((x) => html`<i class="${w.done.has(x.id) ? "on" : ""} ${x.id === s.id ? "me" : ""}" title=${x.title}></i>`)}<learn-thing name=${c.prize.thing} .size=${38} title=${c.prize.name} class=${w.prizes.has(c.id) ? "" : "dim"}></learn-thing></div>
    ${lit && next && !r.failed ? html`<div class="ln-after"><i class="ln-kind"><sc-icon name=${KIND[next.kind].icon} aria-hidden="true"></sc-icon></i><div><b>${next.title}</b><span>Next: ${KIND[next.kind].name.toLowerCase()}, ${next.minutes} min</span></div></div>` : nothing}
    ${r.failed ? html`<p class="ln-why bad" role="alert"><b>This isn't saved yet.</b> ${r.failed}</p>` : nothing}
    <div class="ln-foot">${r.failed ? html`<button class="ln-btn main" ?disabled=${r.busy} @click=${r.retry}>Save it again</button>`
      : lit ? html`<button class="ln-btn" @click=${r.again}>Again</button><button class="ln-btn main" ?disabled=${r.busy} @click=${next ? r.onward : r.back}>${next ? "Go on" : "Back to the island"}</button>`
      : html`<button class="ln-btn" ?disabled=${r.busy} @click=${r.back}>Leave it for now</button><button class="ln-btn main" @click=${r.again}>Try again</button>`}</div></div>`;
}
