// How Circles writes people and dates, and finds somebody by a few letters. Pure, so it has a test (circle-format.test.ts).

import type { Contact, Reason } from "@shared/lib/circle-model";
import { fold } from "../../lib/chat-mentions";

/** What they do, on one line. A role that already names the company doesn't repeat it: "Product Leader, Nartio". */
export function roleLine(p: { title: string | null; company: string | null }): string {
  const title = p.title?.trim() ?? "", company = p.company?.trim() ?? "";
  if (!title || !company || title.toLowerCase().includes(company.toLowerCase())) return title || company;
  return `${title}, ${company}`;
}

const day = (d: Date): number => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;

/** yyyy-mm-dd on this device's clock. */
export function ymd(sec: number): string {
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "today", "yesterday", "5 days ago", "3 weeks ago", "6 months ago". Counted in calendar days, not 24 hours. */
export function ago(sec: number, nowSec: number): string {
  const days = day(new Date(nowSec * 1000)) - day(new Date(sec * 1000));
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  const [n, unit] = days < 14 ? [days, "day"] : days < 60 ? [Math.floor(days / 7), "week"] : days < 365 ? [Math.floor(days / 30.4), "month"] : [Math.floor(days / 365), "year"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/** The same where it stands on its own: "Yesterday". */
export function Ago(sec: number, nowSec: number): string {
  const s = ago(sec, nowSec);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "every few days", "every 3 weeks", "every month": how often, as he'd say it. */
export function every(days: number): string {
  if (days < 6) return "every few days";
  const [n, unit] = days < 25 ? [Math.round(days / 7), "week"] : days < 320 ? [Math.round(days / 30.4), "month"] : [1, "year"];
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
}

/** "Talked 3 weeks ago", or "Met" when that was the last time. For somebody whose last time is known. */
export function lastText(p: Pick<Contact, "last_talked_at" | "last_met_at">, nowSec: number): string {
  const talked = p.last_talked_at ?? 0, met = p.last_met_at ?? 0;
  return `${met > talked ? "Met" : "Talked"} ${ago(Math.max(talked, met), nowSec)}`;
}

/** Why he'd reach out to somebody now, on one line. wants: the rhythm he wants with them, as its label says it. */
export function reasonText(p: Contact, reason: Reason, wants: string, nowSec: number): string {
  if (reason.why === "planned") return `You planned to catch up ${reason.day === ymd(nowSec) ? "today" : `on ${dayText(reason.day, nowSec)}`}`;
  return `${lastText(p, nowSec)}, ${reason.why === "usual" ? `usually ${every(p.usual_days!)}` : `you want ${wants.toLowerCase()}`}`;
}

/** "30 June", with the year when it isn't this one. iso: yyyy-mm-dd. */
export function dayText(iso: string, nowSec: number, weekday = false): string {
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString("en-GB", {
    day: "numeric", month: weekday ? "short" : "long", ...(weekday ? { weekday: "short" as const } : {}),
    ...(d.getFullYear() !== new Date(nowSec * 1000).getFullYear() ? { year: "numeric" as const } : {}),
  });
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts.length === 1 ? (parts[0] ?? "").slice(0, 2) : `${parts[0]?.[0] ?? ""}${parts.at(-1)?.[0] ?? ""}`).toUpperCase();
}

/** The colour behind somebody's initials: always the same for a name, and dark enough for white letters. */
export function nameColor(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 42% 34%)`;
}

/** The WhatsApp names to offer for somebody: the ones with their first name first, and never one that's taken. */
export function offered(name: string, names: string[], taken: ReadonlySet<string>): string[] {
  const first = fold(name).split(/\s+/)[0] ?? "";
  const like = (n: string) => (first && fold(n).split(/\s+/).includes(first) ? 0 : 1);
  return names.filter((n) => !taken.has(n)).sort((a, b) => like(a) - like(b) || a.localeCompare(b));
}

/** Who he means by a few letters, typed on any keyboard: everybody with each of the words in their name or in what's
 *  known about them (about), the names first. */
export function findPeople<P extends { name: string }>(people: readonly P[], query: string, about: (p: P) => ReadonlyArray<string | null>): P[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((w) => text.includes(w));
  const found = people.map((p) => ({ p, name: has(fold(p.name)), any: has(fold([p.name, ...about(p)].join(" "))) })).filter((x) => x.any);
  return [...found.filter((x) => x.name), ...found.filter((x) => !x.name)].map((x) => x.p);
}
