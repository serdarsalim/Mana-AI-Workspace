// What the Projects pane works out about clients. Pure, so it has a test (client-model.test.ts).

import type { Client, ProjectSummary } from "@shared/lib/projects-types";
import { fold } from "../../lib/chat-mentions";

/** The rows of the business card: the field, its label, and what an empty one says. The deal's rows are also on the
 *  client's card on a project. */
export const DEAL_ROWS = [
  ["deal", "Deal", "What they pay"],
  ["signed", "Signed", "When it was signed"],
  ["invoiced_by", "Invoiced by", "Who sends the invoice"],
  ["paid", "Paid", "Paid so far"],
] as const;
export const CARD_ROWS = [
  ["legal_name", "Legal name", "The name on the contract"],
  ["address", "Address", "Where they are"],
  ["contact", "Contact", "Website, email or phone"],
  ...DEAL_ROWS,
] as const;

/** The longest a thing to check can be: the server refuses more (dashboard/src/lib/clients.ts). */
export const CHECK_MAX = 200;

export function clientsOf(clients: readonly Client[], app: number | null): Client[] {
  return app == null ? [] : clients.filter((c) => c.app_ids.includes(app));
}

/** How many blockers a project's row shows. An archived one shows none, whatever its last State said. */
export function blockedCount(p: ProjectSummary): number {
  return p.status === "archived" ? 0 : p.state?.blockers.length ?? 0;
}

/** A client's projects as the list orders them, the last updated first, with the archived ones at the end. */
export function projectsOf(client: Client, projects: readonly ProjectSummary[]): ProjectSummary[] {
  const archived = (p: ProjectSummary) => (p.status === "archived" ? 1 : 0);
  return projects
    .filter((p) => p.id != null && client.app_ids.includes(p.id))
    .sort((a, b) => archived(a) - archived(b) || (b.state?.updated ?? "").localeCompare(a.state?.updated ?? "") || a.name.localeCompare(b.name));
}

export const sameName = (a: string, b: string): boolean => fold(a.trim()) === fold(b.trim());

/** What he typed, found in a list whatever the accents: names that start with it, then names that hold it, then the
 *  line under a name. */
export function matching<T extends { label: string; sub?: string | null }>(all: readonly T[], typed: string): T[] {
  const q = fold(typed.trim());
  if (!q) return [...all];
  const rank = (x: T): number => {
    const name = fold(x.label);
    return name.startsWith(q) ? 0 : name.includes(q) ? 1 : fold(x.sub ?? "").includes(q) ? 2 : 3;
  };
  return [0, 1, 2].flatMap((r) => all.filter((x) => rank(x) === r));
}
