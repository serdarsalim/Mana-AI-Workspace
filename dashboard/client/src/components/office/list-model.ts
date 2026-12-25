// The Projects list's order and its search. Pure, so it has a test (list-model.test.ts).

import type { Client, ProjectSummary } from "@shared/lib/projects-types";
import { fold } from "../../lib/chat-mentions";
import { blockedCount, clientsOf } from "./client-model";
import { ageInDays } from "./project-age";

export interface ProjectGroups {
  /** Something is blocked. */
  attention: ProjectSummary[];
  /** Updated in the last seven days, today included. */
  week: ProjectSummary[];
  earlier: ProjectSummary[];
  /** No State block yet. */
  quiet: ProjectSummary[];
}

const isArchived = (p: ProjectSummary): boolean => p.status === "archived";
const byName = (a: ProjectSummary, b: ProjectSummary): number => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
const newestFirst = (a: ProjectSummary, b: ProjectSummary): number =>
  (b.state?.updated ?? "").localeCompare(a.state?.updated ?? "") || b.unread - a.unread || byName(a, b);

/** The list without a search. Archived projects aren't in it: only a search finds them. */
export function groupProjects(projects: readonly ProjectSummary[], age = ageInDays): ProjectGroups {
  const groups: ProjectGroups = { attention: [], week: [], earlier: [], quiet: [] };
  for (const p of [...projects].sort(newestFirst)) {
    if (isArchived(p)) continue;
    if (!p.state) groups.quiet.push(p);
    else if (blockedCount(p)) groups.attention.push(p);
    else if ((age(p.state.updated) ?? Infinity) < 7) groups.week.push(p);
    else groups.earlier.push(p);
  }
  return groups;
}

/** The project the list starts with. */
export function firstProject(projects: readonly ProjectSummary[]): ProjectSummary | null {
  const g = groupProjects(projects);
  return [...g.attention, ...g.week, ...g.earlier, ...g.quiet][0] ?? null;
}

/** What he typed, whatever the accents: names that start with it, names that hold it, a client's projects, then goals and
 *  purposes that mention it. Archived ones come last. */
export function findProjects(projects: readonly ProjectSummary[], clients: readonly Client[], typed: string): ProjectSummary[] {
  const q = fold(typed.trim());
  if (!q) return [];
  const has = (s: string | null | undefined): boolean => fold(s ?? "").includes(q);
  const rank = (p: ProjectSummary): number => {
    if (fold(p.name).startsWith(q)) return 0;
    if (has(p.name)) return 1;
    if (clientsOf(clients, p.id).some((c) => has(c.name))) return 2;
    return has(p.state?.goal) || has(p.purpose) ? 3 : 4;
  };
  return projects
    .map((p) => ({ p, rank: rank(p) }))
    .filter((x) => x.rank < 4)
    .sort((a, b) => Number(isArchived(a.p)) - Number(isArchived(b.p)) || a.rank - b.rank || newestFirst(a.p, b.p))
    .map((x) => x.p);
}

export const findClients = (clients: readonly Client[], typed: string): Client[] => {
  const q = fold(typed.trim());
  return clients.filter((c) => fold(c.name).includes(q));
};
