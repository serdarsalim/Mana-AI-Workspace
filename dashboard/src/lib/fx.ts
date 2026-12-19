// FX — the finance tool's only external dependency, deliberately isolated here.
//
// Currency model: we never store converted amounts. Each monetary row keeps its
// original amount + currency + date; the base-currency value is derived on read
// using the historical rate on that row's date. Historical rates never change,
// so each (date, base, quote) is fetched once from frankfurter.app (ECB daily
// rates, free, no key) and cached forever in finance_fx_rates.
//
// Two layers so derive-on-read stays cheap:
//   - rateOnCached() / toBaseCached(): synchronous, cache-only. Used while
//     mapping rows. Returns null on a miss (caller degrades to showing original).
//   - ensureRates(): async, fills the cache for any missing pairs. A route awaits
//     this once for the set of rows it's about to return, then maps synchronously.

import { db } from "./db";

const FRANKFURTER = "https://api.frankfurter.app";

// The currencies frankfurter (ECB reference rates) can convert. Anything outside
// this set has no FX rate, so the UI must only offer these — otherwise a
// transaction in an unsupported currency can't be converted to base.
export const SUPPORTED_CURRENCIES = [
  "AUD", "BGN", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EUR", "GBP",
  "HKD", "HUF", "IDR", "ILS", "INR", "ISK", "JPY", "KRW", "MXN", "MYR",
  "NOK", "NZD", "PHP", "PLN", "RON", "SEK", "SGD", "THB", "TRY", "USD", "ZAR",
];

export interface FxNeed {
  date: string; // YYYY-MM-DD
  from: string; // currency code
  to: string;   // base currency code
}

function selRate(date: string, from: string, to: string): number | null {
  const row = db
    .prepare<[string, string, string], { rate: number }>(
      `SELECT rate FROM finance_fx_rates WHERE date = ? AND base = ? AND quote = ?`
    )
    .get(date, from, to);
  return row ? row.rate : null;
}

function putRate(date: string, from: string, to: string, rate: number): void {
  db.prepare(
    `INSERT OR REPLACE INTO finance_fx_rates (date, base, quote, rate) VALUES (?, ?, ?, ?)`
  ).run(date, from, to, rate);
}

/** Synchronous, cache-only. 1 when from === to. null on cache miss. */
export function rateOnCached(date: string, from: string, to: string): number | null {
  if (!from || !to) return null;
  if (from === to) return 1;
  return selRate(date, from, to);
}

/** Convert an original amount to base using the cached rate on `date`. null on miss. */
export function toBaseCached(
  amount: number,
  fromCurrency: string,
  date: string,
  baseCurrency: string
): number | null {
  const r = rateOnCached(date, fromCurrency, baseCurrency);
  if (r == null) return null;
  return amount * r;
}

/**
 * Fetch + cache any missing (date, from, to) rates. Dedups, skips same-currency
 * and already-cached pairs. One HTTP call per distinct (date, from) since
 * frankfurter returns all quotes for a date at once. Failures are swallowed
 * (offline → cache stays empty → caller degrades gracefully).
 */
export async function ensureRates(needs: FxNeed[]): Promise<void> {
  // Group missing pairs by (date, from) so we batch quotes per call.
  const byDateFrom = new Map<string, Set<string>>();
  for (const n of needs) {
    if (!n.from || !n.to || n.from === n.to) continue;
    if (selRate(n.date, n.from, n.to) != null) continue;
    const key = `${n.date}|${n.from}`;
    let set = byDateFrom.get(key);
    if (!set) {
      set = new Set();
      byDateFrom.set(key, set);
    }
    set.add(n.to);
  }

  for (const [key, quotes] of byDateFrom) {
    const [date, from] = key.split("|");
    const to = [...quotes].join(",");
    try {
      const url = `${FRANKFURTER}/${date}?from=${encodeURIComponent(from!)}&to=${encodeURIComponent(to)}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const json = (await res.json()) as { rates?: Record<string, number> };
      if (!json.rates) continue;
      // Cache under the REQUESTED date (frankfurter may have resolved a weekend
      // to the prior business day; we still key by what we asked for so the next
      // lookup for that date is a hit).
      for (const [quote, rate] of Object.entries(json.rates)) {
        if (typeof rate === "number") putRate(date!, from!, quote, rate);
      }
    } catch {
      // offline / network error — leave uncached, caller degrades to original
    }
  }
}
