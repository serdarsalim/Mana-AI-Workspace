// Deleting a task or a parked idea hides it first (2026-12-07: no
// confirmation dialog, and nothing is gone for good at once). The row leaves
// the list with an Undo pop-up and waits in the "N hidden" fold, where its ×
// deletes it for real, again with Undo. Every delete path (the × on a row,
// a left swipe, the phone panel) goes through here so they all behave the same.

import { del, patch } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { deleteWithUndo, showUndo } from "@/lib/touch-rows";
import type { WeeklyCommitmentRow } from "@shared/types";

export function hideTaskWithUndo(id: number): void {
  const s = manaStore.getState();
  void s.updateCommitment(id, { hidden: true });
  showUndo("Task hidden", { onUndo: () => void manaStore.getState().updateCommitment(id, { hidden: false }) });
}

/** The row's ×: a visible task hides; a hidden one is deleted for good. Both offer Undo. */
export function removeTask(c: Pick<WeeklyCommitmentRow, "id" | "hidden">): void {
  if (c.hidden) deleteWithUndo(`commit:${c.id}`, "Task deleted", () => manaStore.getState().deleteCommitment(c.id));
  else hideTaskWithUndo(c.id);
}

function ideasChanged(): void {
  document.dispatchEvent(new CustomEvent("mana-ideas-changed"));
}

export async function setIdeaHidden(id: number, hidden: boolean): Promise<void> {
  await patch(`/api/ideas/${id}`, { hidden });
  ideasChanged();
}

export function hideIdeaWithUndo(id: number): void {
  void setIdeaHidden(id, true).catch(() => {});
  showUndo("Idea hidden", { onUndo: () => void setIdeaHidden(id, false).catch(() => {}) });
}

/** The row's ×: a visible idea hides; a hidden one is deleted for good. Both offer Undo. */
export function removeIdea(idea: { id: number; hidden: boolean }): void {
  if (idea.hidden) deleteWithUndo(`idea:${idea.id}`, "Idea deleted", async () => {
    await del(`/api/ideas/${idea.id}`);
    ideasChanged();
  });
  else hideIdeaWithUndo(idea.id);
}
