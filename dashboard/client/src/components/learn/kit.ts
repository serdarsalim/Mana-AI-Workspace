// What every stop's screen shares: how it says it is done, how far along it is, and a few small helpers.
import { property } from "lit/decorators.js";
import type { Kind, Parts, StopOf, Try } from "@shared/learn-path";
import { TailwindElement } from "@/base/tailwind-element";

/** What was counted at a stop. The server works out the score from it. */
export interface Outcome { parts: Parts; who?: string; link?: string; take?: Uint8Array<ArrayBuffer> }

export abstract class StopScreen<K extends Kind> extends TailwindElement {
  @property({ attribute: false }) stop!: StopOf<K>;
  /** Earlier tries at this stop, oldest first. */
  @property({ attribute: false }) tries: Try[] = [];
  /** People he has done things with before. */
  @property({ attribute: false }) people: string[] = [];
  protected finish(outcome: Outcome): void { this.dispatchEvent(new CustomEvent<Outcome>("stop-done", { detail: outcome, bubbles: true })); }
}

/** Moves the bar at the top of the panel. */
export const stepTo = (el: Element, at: number, of: number): void => { el.dispatchEvent(new CustomEvent("stop-step", { detail: { at, of }, bubbles: true })); };

export function shuffled(n: number): number[] { const a = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; }
/** A shuffle that never comes out in the right order by luck. */
export function mixed(n: number): number[] { for (;;) { const a = shuffled(n); if (n < 2 || a.some((v, i) => v !== i)) return a; } }
export const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** Minutes as he would say them: "3 h 45 min". */
export const hours = (m: number): string => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
export const calm = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Mana's answer as JSON, or an Error with words he can read. A Uint8Array goes up as it is. */
export async function ask<T = unknown>(url: string, method = "GET", body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch(url, { method, ...(body === undefined ? {} : body instanceof Uint8Array ? { headers: { "content-type": "audio/wav" }, body: body as Uint8Array<ArrayBuffer> } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }); }
  catch { throw new Error("Mana can't be reached right now."); }
  const got = await r.json().catch(() => null) as (T & { error?: string }) | null;
  if (!r.ok || got === null) throw new Error(got?.error ?? "Something went wrong on Mana's side.");
  return got;
}
/** "3 Dec", with the year when it was another one. */
export function day(at: number): string { const d = new Date(at * 1000); return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }).replaceAll(" ", "\u00a0"); }
