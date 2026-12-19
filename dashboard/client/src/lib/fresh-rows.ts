// Rows that just arrived in a list: added by an agent, or moved in from the
// other list (Backlog → Weekly, Weekly → Backlog). They show green until they
// are touched or the app reloads. Kept here, not in the list components,
// because a tab's list is only mounted while its tab is open: a task moved in
// from Backlog has to still be new when the Weekly tab opens
// (2026-11-29).

export type FreshKind = "commitment" | "idea";
export const FRESH_ROWS_EVENT = "mana-fresh-rows";

const fresh: Record<FreshKind, Set<number>> = { commitment: new Set(), idea: new Set() };

const announce = () => document.dispatchEvent(new CustomEvent(FRESH_ROWS_EVENT));

export function markFresh(kind: FreshKind, id: number): void {
  fresh[kind].add(id);
  announce();
}

export function clearFresh(kind: FreshKind, id: number): void {
  if (fresh[kind].delete(id)) announce();
}

/** A copy, so a component can keep it as reactive state. */
export function freshIds(kind: FreshKind): Set<number> {
  return new Set(fresh[kind]);
}
