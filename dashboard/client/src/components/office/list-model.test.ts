import assert from "node:assert/strict";
import type { Client, ProjectSummary } from "@shared/lib/projects-types";
import { findClients, findProjects, firstProject, groupProjects } from "./list-model";

const client = (id: number, name: string, app_ids: number[]): Client => ({
  id, name, legal_name: null, about: null, address: null, contact: null, deal: null, signed: null, invoiced_by: null, paid: null,
  to_check: [], app_ids, people: [],
});
const project = (id: number, name: string, updated: string | null, o: { blockers?: number; status?: ProjectSummary["status"]; goal?: string } = {}): ProjectSummary => ({
  key: `app:${id}`, id, name, status: o.status ?? "active", purpose: null, icon: null, note: null, unread: 0,
  state: updated == null ? null : { updated, by: null, goal: o.goal ?? null, next: [], blockers: Array.from({ length: o.blockers ?? 0 }, (_, i) => ({ text: `Stuck ${i}`, status: null })) },
});
const names = (all: readonly { name: string }[]) => all.map((x) => x.name);
const age = (updated: string | null) => (updated ? Math.round((Date.parse("2026-12-25") - Date.parse(updated)) / 86_400_000) : null);

const projects = [
  project(1, "Booking desk", "2026-12-01", { blockers: 1 }), project(2, "Front desk", "2026-12-25", { blockers: 2 }),
  project(3, "Old site", "2026-12-20", { status: "archived", blockers: 2 }), project(4, "Menus", null), project(5, "allotment", null, { status: "idea" }),
  project(6, "Shop", "2026-12-19"), project(7, "Newsletter", "2026-12-18"), project(8, "Königsbräu", "2026-12-24", { goal: "Take orders for the inn" }),
  project(9, "Undated", ""),
];
const g = groupProjects(projects, age);
assert.deepEqual(names(g.attention), ["Front desk", "Booking desk"], "what's blocked, the last updated on top, however old");
assert.deepEqual(names(g.week), ["Königsbräu", "Shop"], "seven days, today included");
assert.deepEqual(names(g.earlier), ["Newsletter", "Undated"]);
assert.deepEqual(names(g.quiet), ["allotment", "Menus"], "no State yet, by name");
assert.equal(Object.values(g).flat().some((p) => p.name === "Old site"), false, "an archived project isn't in the list");
assert.equal(firstProject(projects)?.name, "Front desk");
assert.equal(firstProject([]), null);

const clients = [client(1, "Harbour Inn", [2, 3, 6]), client(2, "Northside Print", [7])];
assert.deepEqual(names(findProjects(projects, clients, "konigs")), ["Königsbräu"], "typed on any keyboard");
assert.deepEqual(names(findProjects(projects, clients, " desk")), ["Front desk", "Booking desk"]);
assert.deepEqual(names(findProjects(projects, clients, "inn")), ["Front desk", "Shop", "Königsbräu", "Old site"], "a client's projects, then goals, the archived ones last");
assert.equal(findProjects(projects, clients, "s")[0]?.name, "Shop", "a name that starts with it wins");
assert.deepEqual(findProjects(projects, clients, "zz"), []);
assert.deepEqual(findProjects(projects, clients, " "), []);
assert.deepEqual(names(findClients(clients, "print")), ["Northside Print"]);
assert.equal(findClients(clients, "").length, 2);
console.log("list-model.test.ts passed");
