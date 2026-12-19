// The planner's two cross-list moves: a weekly task to Parked, and a parked
// item back into the week. Every drop path (the tab buttons and the drop
// zones inside the lists) goes through here, so they all behave the same.
//
// Create first, delete second. The source is deleted only after the server
// has answered the create with the new row's id, so a failed create leaves
// the item where it was. A failed delete leaves a duplicate, which beats
// losing it. Only failures show in the note beside the planner tabs: a move
// that works shows itself, the row moves and the tab counts change
// (2026-11-29: "Added to Weekly: ..." was noise).

import { del, patch, post } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { markFresh } from "@/lib/fresh-rows";
import { showUndo } from "@/lib/touch-rows";

export type PlannerNoteKind = "agent" | "user" | "error";
export type PlannerNote = { text: string; kind: PlannerNoteKind };

// <planner-tabs> listens and shows the note beside the tabs.
export function showPlannerNote(text: string, kind: PlannerNoteKind): void {
  const detail: PlannerNote = { text, kind };
  document.dispatchEvent(new CustomEvent("mana-planner-note", { detail }));
}

// Weekly task → Parked. Resolves false when the parked item wasn't created.
export async function parkTask(commitId: number, text: string): Promise<boolean> {
  const historyGroup = crypto.randomUUID();
  try {
    const created = await post<{ id?: number } | undefined>("/api/ideas", { text }, historyGroup);
    if (!created?.id) throw new Error("no parked item id");
    // New in Backlog: green there until touched, like an agent's addition.
    markFresh("idea", created.id);
  } catch {
    showPlannerNote(`Couldn't park: ${text}`, "error");
    return false;
  }
  try {
    await del(`/api/commitments/${commitId}`, historyGroup);
  } catch {
    showPlannerNote(`Parked, but the task wasn't removed: ${text}`, "error");
  }
  document.dispatchEvent(new CustomEvent("mana-ideas-changed"));
  void manaStore.getState().loadCommitments().catch(() => {});
  return true;
}

// Parked item ticked (2026-12-07: the circle means "I did this",
// nothing else): it lands in the week being viewed as a done task, and Undo
// parks it again.
export async function finishParked(ideaId: number, text: string): Promise<boolean> {
  const historyGroup = crypto.randomUUID();
  let taskId: number;
  try {
    const week = manaStore.getState().currentWeek ?? undefined;
    const created: { id?: number } | undefined = await post<{ id?: number }>("/api/commitments", { title: text, week }, historyGroup);
    if (!created?.id) throw new Error("no task id");
    taskId = created.id;
    await patch(`/api/commitments/${taskId}`, { done: true }, historyGroup);
  } catch {
    showPlannerNote(`Couldn't mark it done: ${text}`, "error");
    return false;
  }
  try {
    await del(`/api/ideas/${ideaId}`, historyGroup);
  } catch {
    showPlannerNote(`Done this week, but it's still parked: ${text}`, "error");
  }
  document.dispatchEvent(new CustomEvent("mana-ideas-changed"));
  void manaStore.getState().loadCommitments().catch(() => {});
  showUndo("Done this week", { onUndo: () => void parkTask(taskId, text) });
  return true;
}

// Parked item → the week being viewed. Resolves false when no task was created.
export async function unparkToWeek(ideaId: number, text: string, goalId?: number | null): Promise<boolean> {
  const historyGroup = crypto.randomUUID();
  try {
    const week = manaStore.getState().currentWeek ?? undefined;
    const created: { id?: number } | undefined = await post<{ id?: number }>("/api/commitments", { title: text, week, goalId, keepOther: goalId === null }, historyGroup);
    if (!created?.id) throw new Error("no task id");
    // New in Weekly: green there until touched, like an agent's addition.
    markFresh("commitment", created.id);
  } catch {
    showPlannerNote(`Couldn't add to the week: ${text}`, "error");
    return false;
  }
  try {
    await del(`/api/ideas/${ideaId}`, historyGroup);
  } catch {
    showPlannerNote(`Added, but it's still parked: ${text}`, "error");
  }
  document.dispatchEvent(new CustomEvent("mana-ideas-changed"));
  void manaStore.getState().loadCommitments().catch(() => {});
  return true;
}
