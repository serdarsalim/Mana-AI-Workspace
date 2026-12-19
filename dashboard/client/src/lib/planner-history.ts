import { post } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { showPlannerNote } from "./planner-moves";

let pending = Promise.resolve();

export function onPlannerHistoryKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.altKey || !(e.metaKey || e.ctrlKey)) return;
  const key = e.key.toLowerCase();
  const direction = key === "y" || (key === "z" && e.shiftKey) ? "redo" : key === "z" ? "undo" : null;
  if (!direction) return;
  // Text fields retain their normal text undo/redo, including the chat editor.
  if (e.composedPath().some(t => t instanceof HTMLElement && (t.matches("input, textarea") || t.isContentEditable))) return;
  if (document.querySelector('[role="dialog"], [role="menu"]')) return;
  e.preventDefault();
  pending = pending.then(async () => {
    try {
      const { changed } = await post<{ changed: boolean }>(`/api/planner/${direction}`);
      if (!changed) { showPlannerNote(`Nothing to ${direction}`, "user"); return; }
      const store = manaStore.getState();
      await Promise.all([store.loadGoals(), store.loadCommitments()]);
      document.dispatchEvent(new CustomEvent("mana-ideas-changed"));
      document.dispatchEvent(new CustomEvent("ops-event", { detail: { action: "refresh", week: store.currentWeek ?? undefined } }));
      showPlannerNote(direction === "undo" ? "Undone" : "Redone", "user");
    } catch (error) {
      showPlannerNote(error instanceof Error ? error.message : `Couldn't ${direction}`, "error");
    }
  });
}
