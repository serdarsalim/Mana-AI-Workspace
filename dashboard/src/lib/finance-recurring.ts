// Recurring auto-log. A recurring item is a template; on its due dates it fires
// a real, editable transaction into the ledger. Two properties from the spec:
//   - Idempotent: each (recurring_id, period) fires at most once. The DB has a
//     unique index, and we also skip already-fired periods here.
//   - Catch-up: if the cockpit wasn't running for a while, opening the budget
//     fires every period that came due since the last run. fireRecurringDue()
//     is called lazily at the top of the budget view (per current user) and is
//     cheap when nothing is due.

import {
  listFinanceRecurring,
  createFinanceTransaction,
  firedPeriodsForRecurring,
  patchFinanceRecurring,
  isoWeek,
} from "./db";
import type { FinanceFrequency, FinanceRecurringRow } from "../types";

const pad = (n: number) => String(n).padStart(2, "0");

interface Due {
  date: string; // YYYY-MM-DD the transaction is dated
  period: string; // idempotency key: YYYY-MM (monthly), YYYY-Www (weekly), YYYY (yearly)
}

// Yield every due (date, period) from start_date up to today (inclusive),
// respecting an optional end_date. Pure date math, no DB.
function* dueOccurrences(startDate: string, frequency: FinanceFrequency, today: string, endDate: string | null): Generator<Due> {
  const cap = endDate && endDate < today ? endDate : today;
  const [sy, sm, sd] = startDate.split("-").map(Number);
  if (!sy || !sm || !sd) return;

  if (frequency === "weekly") {
    // step 7 days from the start date.
    let cur = new Date(`${startDate}T00:00:00Z`);
    const capD = new Date(`${cap}T00:00:00Z`);
    while (cur.getTime() <= capD.getTime()) {
      const date = cur.toISOString().slice(0, 10);
      yield { date, period: isoWeek(cur) };
      cur = new Date(cur.getTime() + 7 * 86400000);
    }
    return;
  }
  // month-stepping: monthly=1, quarterly=3, yearly=12.
  const step = frequency === "yearly" ? 12 : frequency === "quarterly" ? 3 : 1;
  let y = sy;
  let m = sm; // 1-based
  while (true) {
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const day = Math.min(sd, lastDay);
    const date = `${y}-${pad(m)}-${pad(day)}`;
    if (date > cap) break;
    // period is unique per occurrence: YYYY for yearly, else YYYY-MM.
    if (date >= startDate) yield { date, period: frequency === "yearly" ? `${y}` : `${y}-${pad(m)}` };
    m += step;
    while (m > 12) { m -= 12; y += 1; }
  }
}

/**
 * Fire all due-but-unfired recurring transactions for the CURRENT user.
 * Returns how many were created. Safe to call repeatedly (idempotent).
 */
export function fireRecurringDue(): number {
  const today = new Date().toISOString().slice(0, 10);
  let fired = 0;
  for (const r of listFinanceRecurring()) {
    const already = firedPeriodsForRecurring(r.id);
    let lastPeriod = r.last_fired_period;
    for (const occ of dueOccurrences(r.start_date, r.frequency, today, r.end_date)) {
      lastPeriod = occ.period;
      // Floor: never fire at/before last_fired_period. Imported items are set to
      // the current period so they only auto-log going forward (their past is
      // already covered by imported transactions); a hand-added item with no
      // floor still back-fills from its start (catch-up).
      if (r.last_fired_period && occ.period <= r.last_fired_period) continue;
      if (already.has(occ.period)) continue;
      try {
        createFinanceTransaction({
          type: r.type,
          date: occ.date,
          originalAmount: r.original_amount,
          originalCurrency: r.original_currency,
          categoryId: r.category_id,
          accountId: r.account_id,
          name: r.name,
          recurringId: r.id,
          period: occ.period,
        });
        already.add(occ.period);
        fired += 1;
      } catch {
        // unique index caught a race / dupe — already covered, ignore
        already.add(occ.period);
      }
    }
    if (lastPeriod && lastPeriod !== r.last_fired_period) {
      patchFinanceRecurring(r.id, { last_fired_period: lastPeriod });
    }
  }
  return fired;
}

/**
 * Recurring occurrences due IN a given month that haven't been logged yet —
 * the "committed" (expected) amounts. Powers the committed-vs-spent budget and
 * the Fixed Payments card. Ignores the auto-log floor: an imported item floored
 * to fire only forward still shows as expected for the current month.
 */
export function committedForMonth(month: string): Array<{ rec: FinanceRecurringRow; date: string; period: string }> {
  const endOfMonth = `${month}-31`;
  const out: Array<{ rec: FinanceRecurringRow; date: string; period: string }> = [];
  for (const r of listFinanceRecurring()) {
    const fired = firedPeriodsForRecurring(r.id);
    for (const occ of dueOccurrences(r.start_date, r.frequency, endOfMonth, r.end_date)) {
      if (occ.date.slice(0, 7) === month && !fired.has(occ.period)) {
        out.push({ rec: r, date: occ.date, period: occ.period });
      }
    }
  }
  return out;
}

/**
 * ALL recurring occurrences scheduled in a given month (fired or not), both
 * types. Powers the Fixed Payments card and any "what's scheduled this month"
 * surface. Unlike committedForMonth this does not filter out already-logged
 * periods — it's the full schedule, not just the outstanding amount.
 */
export function occurrencesForMonth(month: string): Array<{ rec: FinanceRecurringRow; date: string; period: string }> {
  const endOfMonth = `${month}-31`;
  const out: Array<{ rec: FinanceRecurringRow; date: string; period: string }> = [];
  for (const r of listFinanceRecurring()) {
    for (const occ of dueOccurrences(r.start_date, r.frequency, endOfMonth, r.end_date)) {
      if (occ.date.slice(0, 7) === month) out.push({ rec: r, date: occ.date, period: occ.period });
    }
  }
  return out;
}

/** Recurring items due within the next `days` (for the day-before notification). */
export function recurringDueSoon(days = 1): Array<{ id: number; name: string; type: string; amount: number; currency: string; date: string }> {
  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const horizon = new Date(today.getTime() + days * 86400000).toISOString().slice(0, 10);
  const out: Array<{ id: number; name: string; type: string; amount: number; currency: string; date: string }> = [];
  for (const r of listFinanceRecurring()) {
    // Look a little past today to find the next occurrence on/after today.
    for (const occ of dueOccurrences(r.start_date, r.frequency, horizon, r.end_date)) {
      if (occ.date >= todayStr && occ.date <= horizon) {
        out.push({ id: r.id, name: r.name, type: r.type, amount: r.original_amount, currency: r.original_currency, date: occ.date });
        break;
      }
    }
  }
  return out;
}
