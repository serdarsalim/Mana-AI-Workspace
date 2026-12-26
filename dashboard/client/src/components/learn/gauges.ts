// The four things measured in a talk, each on its own line: the good range in green, this take, and the one before it.
import { html, nothing, type TemplateResult } from "lit";
import { closeness, VOICE, type Parts, type StopOf, type VoicePart } from "@shared/learn-path";
import { clock } from "./kit";

const show = (k: VoicePart, v: number): string => k === "melody" ? v.toFixed(1) : String(Math.round(v));
/** What to change, said as something to do on stage. The first is for too little, the second for too much. */
const TIP: Record<VoicePart, [string, string]> = {
  wpm: ["You were slow enough to lose them. Say it as if a friend had just asked.", "You were running. Finish a sentence, breathe in, then start the next one."],
  pauses: ["Hardly a pause. After your main point, stop for one full second.", "Lots of stops. Say one whole thought before you stop."],
  melody: ["Your voice stayed on one note. Go up on the word that matters.", "Your voice jumped around a lot. Save the big swings for one or two words."],
};

interface Line { id: string; name: string; value: number; text: string; unit: string; good: readonly [number, number]; edge: readonly [number, number]; was?: number; tip: [string, string] }
function linesOf(stop: StopOf<"speak">, p: Parts, before?: Parts): Line[] {
  const [low, high] = stop.seconds;
  return [
    ...(Object.keys(VOICE) as VoicePart[]).map((k): Line => ({ id: k, name: VOICE[k].name, value: p[k] ?? 0, text: show(k, p[k] ?? 0), unit: VOICE[k].unit, good: VOICE[k].good, edge: VOICE[k].edge, was: before?.[k], tip: TIP[k] })),
    { id: "seconds", name: "Length", value: p["seconds"] ?? 0, text: clock(p["seconds"] ?? 0), unit: "minutes", good: [low, high], edge: [low * .3, high * 1.8], was: before?.["seconds"], tip: ["You finished early. Add the example you left out.", "It ran long. Cut the point you'd miss least."] },
  ];
}

/** The one thing to work on next: whatever is farthest from its range. */
export function advice(stop: StopOf<"speak">, p: Parts): string | null {
  const worst = linesOf(stop, p).map((l) => ({ l, c: closeness(l.value, l.good, l.edge) })).sort((a, b) => a.c - b.c)[0]!;
  return worst.c === 1 ? null : worst.l.tip[worst.l.value < worst.l.good[0] ? 0 : 1];
}

export function gauges(stop: StopOf<"speak">, p: Parts, before?: Parts): TemplateResult {
  return html`<ul class="ln-gauges">${linesOf(stop, p, before).map((l) => {
    const [from, to] = l.edge, at = (v: number) => Math.max(1.5, Math.min(98.5, (v - from) / (to - from) * 100)), ok = l.value >= l.good[0] && l.value <= l.good[1];
    return html`<li class=${ok ? "ok" : "off"}><b>${l.name}</b><span><strong>${l.text}</strong> ${l.unit}</span>
      <div class="ln-track"><i class="good" style="left:${at(l.good[0])}%;right:${100 - at(l.good[1])}%"></i>${l.was === undefined ? nothing : html`<i class="was" style="left:${at(l.was)}%" title="Your take before"></i>`}<i class="dot" style="left:${at(l.value)}%"></i></div></li>`;
  })}</ul>`;
}
