// The drawing on a card: steps in a row, weak next to strong, somebody saying something, bars, or one big thing.
import { html, nothing, type TemplateResult } from "lit";
import type { Show } from "@shared/learn-path";
import "./pictures";

export function showOf(show: Show | undefined): TemplateResult | typeof nothing {
  if (!show) return nothing;
  switch (show.as) {
    case "thing": return html`<div class="ln-show"><learn-thing name=${show.thing} .size=${132}></learn-thing></div>`;
    case "flow": return html`<ol class="ln-show ln-flow" style="--n:${show.steps.length}">${show.steps.map((s, i) => html`<li style="--i:${i}"><learn-thing name=${s.thing} .size=${58}></learn-thing><span>${s.text}</span></li>`)}</ol>`;
    case "say": return html`<div class="ln-show ln-says"><learn-face who=${show.look} .size=${96}></learn-face><p class="ln-bubble">${show.text}</p></div>`;
    case "versus": return html`<div class="ln-show ln-versus"><p class="no"><b><sc-icon name="lucide-x" aria-hidden="true"></sc-icon>Weak</b>${show.no}</p><p class="yes"><b><sc-icon name="lucide-check" aria-hidden="true"></sc-icon>Strong</b>${show.yes}</p></div>`;
    case "bars": {
      // a short unit stands behind each number, a long one once above them all
      const { rows, unit } = show, most = Math.max(1, ...rows.map((r) => r.value)), short = unit.length < 4;
      return html`<div class="ln-show ln-bars">${short ? nothing : html`<p>${unit[0]!.toUpperCase()}${unit.slice(1)}</p>`}<ul>${rows.map((r, i) => html`<li style="--i:${i};--w:${Math.max(3, r.value / most * 100)}%"><span>${r.text}</span><div><i></i><b>${r.value.toLocaleString("en")}${unit === "%" ? "%" : short ? ` ${unit}` : ""}</b></div></li>`)}</ul></div>`;
    }
  }
}
