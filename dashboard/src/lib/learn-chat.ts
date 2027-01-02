// Learn in a chat: what the chat reads about somebody's learning paths, and what it can do with them. Everything goes
// through learn-paths.ts, which only knows the paths of the person who is asking.
import { best, change, pace, PATHS_MAX, pathsFull, proofs, standing, stopsOf, type Kind, type Pace, type Stop } from "../learn-path";
import type { LearnPathView } from "../types";
import { archivePath, askForChapter, askForPath, bringBack, didIt, LearnPathError, learnPaths, openPath, startReadyMade } from "./learn-paths";
import { OWNER } from "./owner";
import { localYmd } from "./zone";

/** The kinds in the words of the page. */
const KIND: Record<Kind, string> = {
  watch: "video", cards: "cards", pick: "what do you say", sort: "sorting", order: "putting in order", spot: "finding the weak spots",
  talk: "client meeting", speak: "on stage", teach: "teaching somebody", do: "in real life",
};
const percent = (n: number): string => `${Math.round(n * 100)}%`;

/** What a stop asks for, as the page shows it before an answer. The answers stay out: a chat that has them gives them away. */
function task(s: Stop): string {
  if ("planned" in s) return "";
  switch (s.kind) {
    case "watch": return `${s.by}, https://www.youtube.com/watch?v=${s.video}${s.from ? `&t=${s.from}s` : ""}. Look out for: ${s.asks.map((a) => a.ask).join(" ")}`;
    case "cards": return s.cards.map((c) => c.title).join(". ");
    case "pick": case "talk": return `${s.who.name} ${s.who.about}`;
    case "sort": case "order": case "spot": return s.ask;
    case "teach": return `${s.ask} Plan: ${s.plan.join("; ")}`;
    case "speak": return `${s.ask} Points: ${s.points.join("; ")}. ${s.seconds[0]} to ${s.seconds[1]} seconds`;
    case "do": return `${s.ask} Steps: ${s.steps.join("; ")}`;
  }
}

/** Where they stand against the days on the path. Not called pace here: that is a line about their voice. */
function schedule({ next, days, behind }: Pace): string {
  if (!next) return "Schedule: they have every outcome of this path.";
  const n = `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
  return `Schedule: ${behind ? `${behind} ${behind === 1 ? "outcome" : "outcomes"} overdue` : "on pace"}. Next outcome: ${next.prize.name}, due ${next.by}, ${days < 0 ? `${n} ago` : days ? `in ${n}` : "today"}.`;
}

/** One path: every chapter and stop with where it stands. The tasks are written out only for the chapter on screen, or the one that is next. */
function lines({ id, path, tries, writing, error }: LearnPathView, onScreen: string, today: string): string[] {
  if (!path) return [`path=${id}: ${error ?? "Claude is writing it now, which takes a few minutes."}`];
  const w = standing(path, tries), top = best(tries), at = pace(path, tries, today);
  const near = path.chapters.find((c) => onScreen.includes(`“${c.title}”`)) ?? path.chapters.find((c) => c.stops.some((s) => s.id === w.next?.id));
  return [
    `path=${id} ${path.title}: ${path.goal}`,
    `${w.done.size} of ${stopsOf(path).length} stops done. ${w.next ? `Next: ${w.next.title} (stop=${w.next.id})` : "Everything on it is done."}`,
    ...(at ? [schedule(at)] : []),
    ...path.chapters.flatMap((c, i) => [
      `${i + 1}. ${c.title} (chapter=${c.id}): ${c.skill} Leaves them with: ${c.prize.name}${c.by ? `, due ${c.by}` : ""}${w.prizes.has(c.id) ? " (they have it)" : ""}${writing === c.id ? " · being written now" : ""}`,
      ...c.stops.map((s) => {
        const t = top.get(s.id), n = tries.filter((x) => x.stop === s.id).length;
        return `   [${w.done.has(s.id) ? "x" : " "}] ${s.title} (stop=${s.id}, ${KIND[s.kind]}, ${s.minutes} min${s.test ? ", the test" : ""}${"planned" in s ? ", only planned" : ""})${t ? ` best ${percent(t.score)} in ${n} ${n === 1 ? "try" : "tries"}` : ""}${c === near && !("planned" in s) ? ` | ${task(s)}` : ""}`;
      }),
    ]),
  ];
}

/** What was counted, first and now. */
const measured = ({ path, tries }: LearnPathView): string[] => path ? proofs(path, tries).map((p) => {
  const first = p.points[0]!.value, by = change(p);
  return `- ${p.name}: ${p.sum || p.points.length < 2 ? "" : `first ${Math.round(first * 10) / 10}, now `}${Math.round(p.now * 10) / 10} ${p.unit}${p.good ? ` (good: ${p.good[0]} to ${p.good[1]})` : ""}${p.sum || p.points.length < 2 ? "" : by > 0 ? ", better than the first time" : by < 0 ? ", not as good as the first time" : ", about the same"}`;
}) : [];

/** onScreen: what the page says is open (on-screen.ts), when Learn is the page in front. today: the day where the owner is, as everywhere in a chat. */
export function learnState(onScreen = "", today = localYmd(Date.now() / 1000, OWNER.timeZone)): string {
  const { paths, open, starters } = learnPaths(), others = paths.filter((p) => p.id !== open?.id), numbers = open ? measured(open) : [];
  // With every place taken there is nothing to offer: a new path would be refused.
  const full = pathsFull(paths), ready = full ? [] : starters.filter((s) => !paths.some((p) => p.title === s.title));
  return [
    "## Learn: the path they have open",
    ...(open ? lines(open, onScreen, today) : ["None."]),
    ...(numbers.length ? ["", "## Measured on this path", ...numbers] : []),
    ...(others.length ? ["", "## Their other paths", ...others.map((p) => `- path=${p.id} ${p.title}: ${p.status === "ready" ? `${p.done} of ${p.stops} stops done` : p.status === "writing" ? "being written" : "couldn't be written"}`)] : []),
    ...(full ? ["", `They have ${PATHS_MAX} paths going, and that is the most: with more, none gets done. A new path, or one brought back, is refused until one is finished or put away. Don't offer one. If they ask for one, ask which path they put away first.`] : []),
    ...(ready.length ? ["", "## Ready to start", ...ready.map((s) => `- starter=${s.name} ${s.title}: ${s.goal} ${s.stops} stops, ${s.minutes} minutes.`)] : []),
    "",
    "To act, write a marker inline. The cockpit runs it and the page follows:",
    '  [[ops: write-path now="what they can do already" minutes=15 | what they want to be able to do]]   Claude writes a path, a few minutes. minutes: the time they have for one sitting',
    "  [[ops: start-path starter=NAME]]                                a ready-made one, at once",
    "  [[ops: write-chapter path=ID chapter=ID]]                       writes a chapter that is only planned, from how they did so far",
    '  [[ops: did-it path=ID stop=ID who="Ayşe" link="https://..." before=240 after=15]]   an "in real life" stop they did. who, link, before and after (minutes a week) only if they told you',
    "  [[ops: open-path path=ID]] / [[ops: put-path-away path=ID]] / [[ops: bring-path-back path=ID]]",
    "Every other kind of stop counts only on the page, where it is measured. The answers to its questions aren't in here, and you don't guess them for them.",
  ].join("\n");
}

const number = (v: string | undefined, name: string): number => { const n = Number(v); if (!v || !Number.isInteger(n) || n < 1) throw new LearnPathError(400, `Say which one: ${name}=ID.`); return n; };
const DO: Record<string, (a: Record<string, string>) => void> = {
  "write-path": (a) => { askForPath({ goal: a["text"] || a["goal"] || a["value"], now: a["now"], ...(a["minutes"] ? { minutes: Number(a["minutes"]) } : {}) }); },
  "start-path": (a) => { startReadyMade(a["starter"] ?? a["value"]); },
  "write-chapter": (a) => { askForChapter(number(a["path"], "path"), a["chapter"] ?? ""); },
  "did-it": (a) => { didIt(number(a["path"], "path"), a["stop"] ?? "", { who: a["who"], link: a["link"], before: a["before"], after: a["after"] }); },
  "open-path": (a) => { openPath(number(a["path"] ?? a["value"], "path")); },
  "put-path-away": (a) => { archivePath(number(a["path"] ?? a["value"], "path")); },
  "bring-path-back": (a) => { bringBack(number(a["path"] ?? a["value"], "path")); },
};

/** Runs a marker about Learn. null: the verb isn't one of Learn's. */
export function learnOp(verb: string, args: Record<string, string>): { action: "refresh"; learn: true } | { action: "error"; error: string } | null {
  const run = Object.hasOwn(DO, verb) ? DO[verb] : undefined; if (!run) return null;
  try { run(args); return { action: "refresh", learn: true }; } catch (e) { if (e instanceof LearnPathError) return { action: "error", error: e.message }; throw e; }
}
