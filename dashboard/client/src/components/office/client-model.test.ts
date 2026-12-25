import assert from "node:assert/strict";
import type { Client, ProjectSummary } from "@shared/lib/projects-types";
import { blockedCount, clientsOf, matching, projectsOf, sameName } from "./client-model";

const client = (id: number, name: string, app_ids: number[]): Client => ({
  id, name, legal_name: null, about: null, address: null, contact: null, deal: null, signed: null, invoiced_by: null, paid: null,
  to_check: [], app_ids, people: [],
});
const project = (id: number | null, name: string, updated: string | null, blockers = 0, status: ProjectSummary["status"] = "active"): ProjectSummary => ({
  key: id == null ? `note:${name}` : `app:${id}`, id, name, status, purpose: null, icon: null, note: null, unread: 0,
  state: updated == null ? null : { updated, by: null, goal: null, next: [], blockers: Array.from({ length: blockers }, (_, i) => ({ text: `Stuck ${i}`, status: null })) },
});

const inn = client(1, "Harbour Inn", [1, 2, 3, 4]);
const print = client(2, "Northside Print", [2]);
assert.deepEqual(clientsOf([inn, print], 2).map((c) => c.name), ["Harbour Inn", "Northside Print"], "a project two clients use has both");
assert.deepEqual(clientsOf([inn, print], 1), [inn]);
assert.deepEqual(clientsOf([inn, print], null), [], "a project note with no app has no client");

const projects = [
  project(3, "Old site", "2026-12-20", 2, "archived"), project(1, "Booking desk", "2026-12-01", 1), project(9, "Nobody's", "2026-12-24", 3),
  project(4, "Menus", null), project(2, "Front desk", "2026-12-22", 2), project(null, "A note", "2026-12-24", 1),
];
assert.deepEqual(projectsOf(inn, projects).map((p) => p.name), ["Front desk", "Booking desk", "Menus", "Old site"], "last updated first, archived at the end");
assert.equal(projectsOf(inn, projects).reduce((n, p) => n + blockedCount(p), 0), 3, "an archived project's blockers don't count");

const people = [
  { label: "Anna Lenz" }, { label: "Lena Brandt", sub: "Owner, Harbour Inn" }, { label: "Işıl Öztürk", sub: "Reception" }, { label: "Tom", sub: "Knows Lena" },
];
assert.deepEqual(matching(people, " len").map((p) => p.label), ["Lena Brandt", "Anna Lenz", "Tom"], "names that start with it, names that hold it, then the line under");
assert.deepEqual(matching(people, "isil ozt").map((p) => p.label), ["Işıl Öztürk"], "typed on any keyboard");
assert.deepEqual(matching(people, "").length, people.length);
assert.deepEqual(matching(people, "zz"), []);
assert.equal(sameName("Harbour Inn ", "harbour inn"), true);
assert.equal(sameName("Harbour Inn", "Harbour Inns"), false);
console.log("client-model.test.ts passed");
