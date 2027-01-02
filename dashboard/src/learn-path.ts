// A learning path, as the server and the page both see it: what a stop may be, when it counts as done, and how the tries
// add up to proof. The rules a path has to follow are in lib/learn-path-check.ts, which is also where the types come from.
import type { Chapter, LearnPath, Stop } from "./lib/learn-path-check";

export type { Ask, Chapter, LearnPath, PlannedStop, Question, Show, Stop, StopOf, WrittenStop } from "./lib/learn-path-check";

/** One screen each (client/src/components/learn/stops). A new path picks from these, so it never needs a new screen. */
export const KINDS = ["watch", "cards", "pick", "sort", "order", "spot", "talk", "speak", "teach", "do"] as const;
export type Kind = (typeof KINDS)[number];

/** Who can appear in a path. The page picks the face. */
export const LOOKS = {
  shopkeeper: "man with a moustache and an apron", manager: "woman with glasses and a pink jacket", professor: "man with a grey beard and a bow tie",
  director: "older man with a grey moustache and a waistcoat", engineer: "man with white glasses and a blue jumper", designer: "woman with an orange headscarf",
  student: "young man with red hair", founder: "man with a beard and a checked shirt", doctor: "woman with a blue headscarf", hotelier: "older man with a flat cap",
  colleague: "young man with curly hair", elder: "old man with a white beard", mother: "woman with a pink headscarf and glasses", neighbour: "woman with a green headscarf",
  guest: "man with a black beard and a white hat", girl: "girl with plaits",
} as const;
export type Look = keyof typeof LOOKS;

/** Pictures a card, a diagram or a prize can use. */
export const THINGS = ["book", "tools", "letter", "gift", "cup", "photo", "lamp", "boat", "bridge", "mic", "film", "chart", "laptop", "medal", "key", "plan", "people", "clock", "coins", "question"] as const;
export type Thing = (typeof THINGS)[number];

/** What grows on a chapter's island. */
export const LANDS = ["meadow", "pines", "blossom", "autumn", "orchard", "harbour"] as const;
export type Land = (typeof LANDS)[number];

/** How many paths somebody has going at once. With more than that, none of them gets done (docs/decisions/0111). */
export const PATHS_MAX = 3;
export const PATHS_FULL = "Three paths at a time. Finish one or put one away, then start the next.";
type Place = { status: string; stops: number; done: number };
/** Does this path take one of the places? One that is finished, or that couldn't be written, doesn't. */
export const takesPlace = (p: Place): boolean => p.status !== "failed" && !(p.stops > 0 && p.done >= p.stops);
export const pathsFull = (paths: readonly Place[]): boolean => paths.filter(takesPlace).length >= PATHS_MAX;

/** What was counted in one try. Which numbers there are depends on the kind (see score). */
export type Parts = Record<string, number>;
export interface Try { id: number; stop: string; score: number; parts: Parts; at: number; who?: string; link?: string; take?: true }

/** What a try has to reach before the lamps at a stop come on. A chapter's test asks for more. Of the four things measured in a talk, one may be off, not two. */
export const passMark = (stop: Pick<Stop, "kind" | "test">): number => stop.kind === "do" ? 1 : stop.kind === "speak" ? stop.test ? .85 : .7 : stop.test ? .75 : .6;

/** The ranges speaking coaches work with, not laws of nature. The voice limits follow smart-speaking (MIT). edge: where a value stops counting at all. */
export const VOICE = {
  wpm: { name: "Pace", unit: "words a minute", good: [125, 170], edge: [80, 220] },
  pauses: { name: "Pauses", unit: "a minute", good: [5, 18], edge: [0, 32] },
  melody: { name: "Melody", unit: "semitones", good: [2.5, 7], edge: [1, 11] },
} as const;
export type VoicePart = keyof typeof VOICE;

/** 1 inside the good range, less the farther out, 0 at the edge. */
export function closeness(value: number, [low, high]: readonly [number, number], [from, to]: readonly [number, number]): number {
  if (value >= low && value <= high) return 1;
  return Math.max(0, Math.min(1, value < low ? (value - from) / (low - from) : (to - value) / (to - high)));
}

const share = (n = 0, of = 0): number => of > 0 ? Math.max(0, Math.min(1, n / of)) : 0;

/** How a try went, 0 to 1, from what was counted. Nobody's opinion goes in. */
export function score(stop: Stop, p: Parts): number {
  switch (stop.kind) {
    case "watch": case "cards": case "pick": case "sort": case "order": return share(p["right"], p["of"]);
    case "spot": return share((p["right"] ?? 0) - (p["wrong"] ?? 0) * .5, p["of"]);
    case "talk": return share(p["right"], p["of"]) * .7 + (p["fit"] ? .3 : 0);
    case "teach": return share(p["right"], p["of"]);
    case "do": return p["done"] ? 1 : 0;
    case "speak": {
      const s = p["seconds"] ?? 0, [low, high] = "seconds" in stop ? stop.seconds : [20, 120];
      const voice = (Object.keys(VOICE) as VoicePart[]).map((k) => closeness(p[k] ?? 0, VOICE[k].good, VOICE[k].edge));
      return (voice.reduce((a, b) => a + b, 0) + closeness(s, [low, high], [low * .3, high * 1.8])) / 4;
    }
  }
}

export const stopsOf = (path: LearnPath): Stop[] => path.chapters.flatMap((c) => c.stops as Stop[]);
export const chapterOf = (path: LearnPath, stop: string): Chapter | undefined => path.chapters.find((c) => c.stops.some((s) => s.id === stop));

/** The best try at each stop, and the newest one of those that are equally good. */
export function best(tries: readonly Try[]): Map<string, Try> {
  const out = new Map<string, Try>();
  for (const t of tries) { const was = out.get(t.stop); if (!was || t.score >= was.score) out.set(t.stop, t); }
  return out;
}

export interface Standing { lit: Record<string, number>; done: Set<string>; next: Stop | null; prizes: Set<string>; share: number }
/** Where he is on the path. lit: how bright each stop's lamps are. prizes: the chapters whose last stop is done. */
export function standing(path: LearnPath, tries: readonly Try[]): Standing {
  const top = best(tries), all = stopsOf(path), lit: Record<string, number> = {}, done = new Set<string>();
  for (const s of all) {
    const t = top.get(s.id);
    if (!t || t.score < passMark(s)) { lit[s.id] = t ? .25 : 0; continue; }
    done.add(s.id);
    lit[s.id] = .7 + .3 * t.score;
  }
  return {
    lit, done, share: all.length ? done.size / all.length : 0,
    next: all.find((s) => !done.has(s.id)) ?? null,
    prizes: new Set(path.chapters.filter((c) => { const last = c.stops.at(-1); return !!last && done.has(last.id); }).map((c) => c.id)),
  };
}

/** The chapters whose prize he doesn't have yet, in path order. */
const ahead = (path: LearnPath, tries: readonly Try[]): Chapter[] => { const { prizes } = standing(path, tries); return path.chapters.filter((c) => !prizes.has(c.id)); };
/** How many of these days are over. What is due today isn't late yet. */
export const overdue = (by: readonly string[], today: string): number => by.filter((d) => d < today).length;

/** Where he stands against the days on a path. next: the first chapter whose prize he doesn't have yet, null when he has them all. days: from today until that prize is due, negative once its day is over. behind: how many of the prizes he doesn't have were due before today. */
export type Pace = { next: Chapter; days: number; behind: number } | { next: null; days: null; behind: 0 };
/** null: the path has no days. today is "YYYY-MM-DD" and comes from the caller, because the page and the chat read it from different clocks. */
export function pace(path: LearnPath, tries: readonly Try[], today: string): Pace | null {
  if (!path.chapters.some((c) => c.by)) return null;
  const left = ahead(path, tries), next = left[0];
  return next ? { next, days: (Date.parse(next.by!) - Date.parse(today)) / 864e5, behind: overdue(left.map((c) => c.by!), today) } : { next: null, days: null, behind: 0 };
}

/** The prize he works towards now, small enough for the list of his paths. by: the day of every prize he doesn't have yet, this one's first. Days and no count of what is overdue: that depends on the day where he looks. */
export interface NextPrize { name: string; by: string[] }
/** Nothing for a path without days, or when he has every prize. */
export function nextPrize(path: LearnPath, tries: readonly Try[]): NextPrize | undefined {
  const left = ahead(path, tries), next = left[0];
  return next?.by ? { name: next.prize.name, by: left.map((c) => c.by!) } : undefined;
}

export interface Proof {
  id: VoicePart | "found" | "taught" | "saved" | "right";
  name: string; unit: string;
  /** Every measurement in order, oldest first. */
  points: { at: number; value: number; stop: string; who?: string; take?: number }[];
  good?: readonly [number, number];
  /** What the line says now: the latest value, or all of them added up. */
  now: number;
  sum?: true;
}

/** What shows whether he is getting better: only things that were counted, and only lines with something on them. */
export function proofs(path: LearnPath, tries: readonly Try[]): Proof[] {
  const kind = new Map(stopsOf(path).map((s) => [s.id, s.kind])), sorted = [...tries].sort((a, b) => a.at - b.at || a.id - b.id), of = (...k: Kind[]) => sorted.filter((t) => k.includes(kind.get(t.stop)!));
  const point = (t: Try, value: number) => ({ at: t.at, value, stop: t.stop, ...(t.who ? { who: t.who } : {}), ...(t.take ? { take: t.id } : {}) });
  const line = (id: Proof["id"], name: string, unit: string, points: Proof["points"], good?: Proof["good"]): Proof => ({ id, name, unit, points, now: points.at(-1)?.value ?? 0, ...(good ? { good } : {}) });
  const percent = (t: Try) => Math.round(share(t.parts["right"], t.parts["of"]) * 100), spoken = of("speak");
  const out = [
    ...(Object.keys(VOICE) as VoicePart[]).map((k) => line(k, VOICE[k].name, VOICE[k].unit, spoken.filter((t) => k in t.parts).map((t) => point(t, t.parts[k]!)), VOICE[k].good)),
    line("found", "Needs uncovered", "% of what the client held back", of("talk").map((t) => point(t, percent(t)))),
    line("taught", "What people learned from you", "% right, answered by them", of("teach").map((t) => point(t, percent(t)))),
    line("right", "Right first time", "%", of("watch", "cards", "pick", "sort", "order", "spot").map((t) => point(t, percent(t)))),
  ];
  // Minutes saved count once per task: the latest numbers he gave for it.
  const saved = new Map(of("do").filter((t) => (t.parts["saved"] ?? 0) > 0).map((t) => [t.stop, point(t, t.parts["saved"]!)]));
  if (saved.size) out.push({ ...line("saved", "Time saved for real people", "minutes a week", [...saved.values()]), now: [...saved.values()].reduce((n, p) => n + p.value, 0), sum: true });
  return out.filter((l) => l.points.length > 0);
}

/** Is he better at it than the first time? 1 yes, -1 no, 0 the same, or measured once. A voice line gets better by moving towards its good range. */
export function change(p: Proof): -1 | 0 | 1 {
  if (p.sum) return p.now > 0 ? 1 : 0;
  const worth = (v: number) => p.good ? closeness(v, p.good, VOICE[p.id as VoicePart].edge) : v, by = worth(p.points.at(-1)!.value) - worth(p.points[0]!.value);
  return p.points.length < 2 || Math.abs(by) < .02 ? 0 : by > 0 ? 1 : -1;
}
