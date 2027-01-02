// When his prizes are due, in words: on top of his bag, under each prize, and in the list of his paths. Pure, so it has a
// test (due.test.ts), which is also why the shared code comes in by a relative path and not by @shared.
import { overdue, type NextPrize, type Pace } from "../../../../src/learn-path";

/** Today on this device, written the way a path writes its days. */
export function today(at = new Date()): string { const two = (n: number) => String(n).padStart(2, "0"); return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`; }

/** "31 Jan", with the year when it isn't this one. */
const on = (by: string, now: string): string => new Date(`${by}T12:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(by.slice(0, 4) === now.slice(0, 4) ? {} : { year: "numeric" }) }).replaceAll(" ", "\u00a0");
/** "by 31 Jan", and once that day is over "was due on 31 Jan". */
const due = (by: string, now: string): string => `${by < now ? "was due on" : "by"}\u00a0${on(by, now)}`;

/** Under a prize he doesn't have yet, in his bag. One further on whose day is over isn't "later". */
export const waits = (next: boolean, by: string, now: string): string => next ? `Next, ${due(by, now)}` : by < now ? `Was due on\u00a0${on(by, now)}` : `Later, ${due(by, now)}`;
/** And in its chapter. */
export const takes = (by: string | undefined, now: string): string => !by ? "You take this with you" : by < now ? `It ${due(by, now)}` : `You take this with you, ${due(by, now)}`;

/** A prize's name can hold a comma or be a plural, so it stands in quotes. */
const late = (n: number, name: string, by: string, now: string): [string, string] => n === 1 ? ["1 outcome is overdue.", `“${name}” ${due(by, now)}.`] : [`${n} outcomes are overdue.`, `The first, “${name}”, ${due(by, now)}.`];

/** Where he stands on a path with days: the verdict, and what it is about. of: how many prizes the path has. */
export function stands(p: Pace, of: number, now: string): [string, string] {
  if (!p.next) return [of === 1 ? "The outcome is in your bag." : `All ${of} outcomes are in your bag.`, ""];
  const { name } = p.next.prize;
  if (p.behind) return late(p.behind, name, p.next.by!, now);
  return ["On pace.", `Next: “${name}”, ${p.days === 0 ? "due today" : p.days === 1 ? "due tomorrow" : `${p.days}\u00a0days left`}.`];
}

/** What a path wants from him now, for the list of his paths. */
export function wants({ name, by }: NextPrize, now: string): string {
  const n = overdue(by, now);
  return n ? late(n, name, by[0]!, now).join(" ") : `Next: “${name}”, ${due(by[0]!, now)}`;
}
