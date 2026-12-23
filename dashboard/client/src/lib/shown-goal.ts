// Which goal the Goals page shows beside the lists, and whose tasks are lit.
// The goal's card, the symbols that switch it and the task rows all read this.

import { createStore } from "zustand/vanilla";

const KEY = "mana.goals.shown";

interface ShownGoal {
  /** The goal on the card; null until one is picked, then the first goal shows. */
  shown: number | null;
  /** While he points at a goal, or after he clicks it: every other goal's tasks fade. */
  lit: number | null;
}

function saved(): number | null {
  try { return Number(localStorage.getItem(KEY)) || null; } catch { return null; }
}

export const shownGoalStore = createStore<ShownGoal>(() => ({ shown: saved(), lit: null }));

/** Sent when a click elsewhere (the symbol beside a task) asks for a goal: the card slides to it. */
export const SHOW_GOAL_EVENT = "mana-show-goal";

export function rememberGoal(id: number): void {
  if (shownGoalStore.getState().shown === id) return;
  shownGoalStore.setState({ shown: id });
  try { localStorage.setItem(KEY, String(id)); } catch { /* storage off */ }
}

export function showGoal(id: number): void {
  document.dispatchEvent(new CustomEvent<number>(SHOW_GOAL_EVENT, { detail: id }));
}

export function lightGoal(id: number | null): void {
  if (shownGoalStore.getState().lit !== id) shownGoalStore.setState({ lit: id });
}
