// Files a new weekly task under its goal. When a task arrives without a goal
// (typed into Weekly, sent from chat or voice, added by an agent), a small
// model reads it against his active goals and their open key results and picks
// one, or none when nothing fits. The task shows at once; the pick lands a
// second or two later and the open Goals tab moves it under its goal.
//
// Why a model and not keywords: his tasks are free text ("DM the Retell
// posters") and only make sense against what each goal means. Haiku costs a
// fraction of a cent per task. Dev mode never calls it.

import { runOneShot, extractJsonObject } from "./ai";
import { DEV } from "./dev-mode";
import { activeGoals, currentUser, getCommitment, keyResults, patchCommitment, runAsUser, runsAsOwner } from "./db";
import { publishLive } from "./live";
import { TITLE_MODEL } from "./chat-title";

export interface FilerGoal {
  id: number;
  title: string;
  definition?: string | null;
  keyResults: { id: number; title: string }[];
}

export interface GoalPick { goalId: number; keyResultId: number | null }

export function filerPrompt(task: string, goals: readonly FilerGoal[]): string {
  const list = goals.map((g) => [
    `Goal ${g.id}: ${g.title}${g.definition ? ` (${g.definition.replace(/\s+/g, " ").slice(0, 240)})` : ""}`,
    ...g.keyResults.map((k) => `  KR ${k.id}: ${k.title}`),
  ].join("\n")).join("\n");
  return [
    "Which of these goals does the task below serve? Pick the goal it moves forward.",
    "Pick a key result too only when the task is plainly work on that one result.",
    "When the task serves none of them (an errand, a chore, something unrelated), answer null.",
    'Reply with JSON only: {"goal": <goal number or null>, "kr": <KR number or null>}',
    "",
    list,
    "",
    "Task:",
    task.slice(0, 1000),
  ].join("\n");
}

/** The model's answer as a pick, or null when it chose nothing or named
 *  something that isn't on the list. A KR from another goal is dropped. */
export function readPick(json: Record<string, unknown> | null, goals: readonly FilerGoal[]): GoalPick | null {
  if (!json) return null;
  const goal = goals.find((g) => g.id === Number(json.goal));
  if (!goal) return null;
  const kr = json.kr == null ? undefined : goal.keyResults.find((k) => k.id === Number(json.kr));
  return { goalId: goal.id, keyResultId: kr?.id ?? null };
}

function openGoals(): FilerGoal[] {
  return activeGoals().map((g) => ({
    id: Number(g.id),
    title: g.title,
    definition: g.definition,
    keyResults: keyResults(g.id).filter((k) => !k.done).map((k) => ({ id: Number(k.id), title: k.title })),
  }));
}

/** Call right after a task is created without a goal. Returns at once; never
 *  throws. A goal he set in the meantime is left alone. othersWords: the title
 *  holds what somebody else said (a WhatsApp chat). Then, and for anybody but
 *  the owner, the model call is sealed: no tool, no file (lib/ai/claude.ts). */
export function fileUnassignedCommitment(id: number | bigint, title: string, othersWords = false): void {
  if (DEV || !title.trim()) return;
  const login = currentUser();
  const owner = !othersWords && runsAsOwner();
  const goals = openGoals();
  if (!goals.length) return;
  void (async () => {
    try {
      const answer = await runOneShot(owner, ["-p", "--model", TITLE_MODEL, "--max-budget-usd", "0.05", filerPrompt(title, goals)], 60_000);
      const pick = readPick(extractJsonObject(answer), goals);
      if (!pick) return;
      const filed = runAsUser(login, () => {
        const row = getCommitment(id);
        if (!row || row.goal_id != null || row.key_result_id != null) return false;
        patchCommitment(id, { goalId: pick.goalId, keyResultId: pick.keyResultId });
        return true;
      });
      if (!filed) return;
      const goal = goals.find((g) => g.id === pick.goalId)!;
      publishLive(login, { type: "change", scope: "week", origin: null });
      publishLive(login, { type: "agent", view: "week", note: `Filed under ${goal.title}`, changed: [{ kind: "commitment", id: Number(id) }], stay: true });
    } catch (e) {
      console.error("[goal-filer] failed:", e instanceof Error ? e.message : e);
    }
  })();
}
