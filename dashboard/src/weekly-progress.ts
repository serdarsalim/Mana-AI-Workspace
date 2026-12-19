import type { WeeklyCommitmentRow } from "./types";

// A saved target wins over a quantity in the task name. Keep unrelated numbers
// (years, product names, etc.) out of the counter.
export function taskTarget(task: { title: string; recurring: number; weekly_target?: number | null }): number {
  if (task.weekly_target) return task.weekly_target;
  if (!task.recurring) return 1;
  const match = task.title.match(/\b(\d{1,3})\s*(?:[×x](?![a-z0-9])|times\b)/i)
    ?? task.title.match(/^(\d{1,3})\s+.+\b(?:this week|per week|a week|weekly)\b/i);
  return Number(match?.[1]) || 1;
}

export function taskProgress(row: WeeklyCommitmentRow, delta: number, target?: number) {
  const before = taskTarget(row);
  const limit = target === undefined ? before : target;
  if (!Number.isInteger(limit) || limit < 1 || limit > 999 || ![-1, 0, 1].includes(delta)) return null;
  const count = Math.max(0, Math.min(limit, (row.done ? before : row.weekly_count ?? 0) + delta));
  return { weekly_target: limit, weekly_count: count, done: count === limit ? 1 : 0 } as const;
}

// Only match distinctive overlap within the selected goal. Ambiguity is fine:
// the task stays in the group without a KR.
function words(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  return new Set(tokens.map(w => w.replace(/s$/, "")).filter(w =>
    w.length >= 3 && !/^(the|and|for|from|with|thi|that|week|weekly|every|per|time|one|new|our|your|into|out|update|finish|work|start)$/.test(w)));
}

export function matchingKR(title: string, results: readonly { id: number; title: string; done: number }[]): number | null {
  const task = words(title);
  const candidates = results.filter(k => {
    if (k.done) return false;
    const kr = words(k.title);
    const hits = [...kr].filter(word => task.has(word)).length;
    return k.title.trim().toLowerCase() === title.trim().toLowerCase()
      || (hits >= 2 && hits >= Math.min(task.size, kr.size) * 0.6);
  });
  return candidates.length === 1 ? candidates[0]!.id : null;
}
