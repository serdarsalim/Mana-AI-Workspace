// Which goal a weekly task belongs to. A task links to a goal directly or through one of its key results.

/** The parts of a goal and a task this needs (kept structural so tests run without the store). */
export interface GoalLike { id: number; keyResults?: readonly { id: number }[] }
export interface CommitLike { goal_id: number | null; key_result_id: number | null }

export function goalOfCommit<G extends GoalLike>(c: CommitLike, goals: readonly G[]): G | null {
  if (c.goal_id != null) return goals.find((g) => g.id === c.goal_id) ?? null;
  if (c.key_result_id != null) return goals.find((g) => (g.keyResults ?? []).some((k) => k.id === c.key_result_id)) ?? null;
  return null;
}
