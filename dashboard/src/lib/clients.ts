// Clients: who the owner's projects are for (/api/clients, tables in tools/office/schema.sql). A client is one
// record that projects in the directory and people in Circles link to, so what's known about a client with twelve
// projects is written down once. A person's name and role are read from Circles, never copied: fixed once, right
// everywhere.
//
// Statements are prepared inside the functions, like office and circle: the tools framework creates the tables
// after this module loads.

// @ts-ignore: plain JS shared with the MCP (no types); the signature is pinned just below
import { norm as normJs } from "../../../mcp/src/directory.js";
import { ensureCircleSchema } from "./circle";
import { currentUser, db } from "./db";
import type { Client, ClientPerson, PersonClient } from "./projects-types";

const norm: (s: unknown) => string = normJs;

/** A request that can't be carried out: the answer's status, and a line the owner can read. */
export class ClientError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) { super(message); }
}

/** A client's plain text, besides its name. */
const FIELDS = ["legal_name", "about", "address", "contact", "deal", "signed", "invoiced_by", "paid"] as const;
const MAX_CHECKS = 20;
const MAX_CHECK_LENGTH = 200;

type ClientRow = Omit<Client, "to_check" | "app_ids" | "people"> & { to_check: string | null };

const text = (v: unknown): string | null => (v == null ? null : String(v).trim() || null);

function clientRows(): ClientRow[] {
  return db.prepare<[string], ClientRow>(
    `SELECT id, name, ${FIELDS.join(", ")}, to_check FROM office_clients WHERE user_login = ? ORDER BY name COLLATE NOCASE`,
  ).all(currentUser());
}

function mustHave(table: "office_clients" | "office_apps" | "circle_people", id: number): void {
  if (db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND user_login = ?`).get(id, currentUser())) return;
  throw new ClientError(404, { office_clients: "No such client.", office_apps: "No such project.", circle_people: "No such person." }[table]);
}

/** The name, if nobody else has it. Agents look a client up by the same rule (norm), so two that differ only in case
 *  or accents would be one client to them. */
function freeName(value: unknown, id: number | null): string {
  const name = text(value);
  if (!name) throw new ClientError(400, "A client needs a name.");
  const key = (s: string) => norm(s) || s;
  const taken = clientRows().find((c) => c.id !== id && key(c.name) === key(name));
  if (taken) throw new ClientError(409, `There's already a client called ${taken.name}.`);
  return name;
}

function checksIn(value: unknown): string | null {
  if (value == null) return null;
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) throw new ClientError(400, "to_check is a list of short lines.");
  const items = (value as string[]).map((v) => v.trim()).filter(Boolean);
  if (items.length > MAX_CHECKS) throw new ClientError(400, `Keep it to ${MAX_CHECKS} things to check.`);
  if (items.some((v) => v.length > MAX_CHECK_LENGTH)) throw new ClientError(400, `Keep each thing to check under ${MAX_CHECK_LENGTH} characters.`);
  return items.length ? JSON.stringify(items) : null;
}

export function listClients(): Client[] {
  ensureCircleSchema(); // heard_as, in a database from before it
  const user = currentUser();
  const apps = db.prepare<[string], { client_id: number; app_id: number }>(
    `SELECT l.client_id, l.app_id FROM office_client_apps l JOIN office_apps a ON a.id = l.app_id
     WHERE l.user_login = ? ORDER BY l.rowid`,
  ).all(user);
  const people = db.prepare<[string], ClientPerson & { client_id: number }>(
    `SELECT l.client_id, p.id, p.name, p.title AS role, l.handles, p.heard_as
     FROM office_client_people l JOIN circle_people p ON p.id = l.person_id
     WHERE l.user_login = ? ORDER BY l.sort_order, p.name COLLATE NOCASE`,
  ).all(user);
  return clientRows().map((c) => ({
    ...c,
    to_check: c.to_check ? (JSON.parse(c.to_check) as string[]) : [],
    app_ids: apps.filter((a) => a.client_id === c.id).map((a) => a.app_id),
    people: people.filter((p) => p.client_id === c.id).map(({ client_id, ...person }) => person),
  }));
}

export function createClient(input: Record<string, unknown>): number {
  const values = [currentUser(), freeName(input.name, null), ...FIELDS.map((f) => text(input[f])), checksIn(input.to_check)];
  const made = db.prepare(
    `INSERT INTO office_clients (user_login, name, ${FIELDS.join(", ")}, to_check) VALUES (${values.map(() => "?").join(", ")})`,
  ).run(...values);
  return Number(made.lastInsertRowid);
}

export function patchClient(id: number, input: Record<string, unknown>): void {
  mustHave("office_clients", id);
  const set: Array<[column: string, value: string | null]> = FIELDS.filter((f) => f in input).map((f) => [f, text(input[f])]);
  if ("name" in input) set.push(["name", freeName(input.name, id)]);
  if ("to_check" in input) set.push(["to_check", checksIn(input.to_check)]);
  if (!set.length) return;
  db.prepare(
    `UPDATE office_clients SET ${set.map(([column]) => `${column} = ?`).join(", ")}, updated_at = strftime('%s','now') WHERE id = ? AND user_login = ?`,
  ).run(...set.map(([, value]) => value), id, currentUser());
}

/** The client and its links go; its projects and people stay. */
export function deleteClient(id: number): void {
  mustHave("office_clients", id);
  db.transaction(() => {
    for (const links of ["office_client_apps", "office_client_people"]) db.prepare(`DELETE FROM ${links} WHERE client_id = ?`).run(id);
    db.prepare(`DELETE FROM office_clients WHERE id = ? AND user_login = ?`).run(id, currentUser());
  })();
}

export function linkClientApp(clientId: number, appId: number): void {
  mustHave("office_clients", clientId);
  mustHave("office_apps", appId);
  db.prepare(`INSERT OR IGNORE INTO office_client_apps (user_login, client_id, app_id) VALUES (?, ?, ?)`).run(currentUser(), clientId, appId);
}

export function unlinkClientApp(clientId: number, appId: number): void {
  const gone = db.prepare(`DELETE FROM office_client_apps WHERE client_id = ? AND app_id = ? AND user_login = ?`).run(clientId, appId, currentUser());
  if (!gone.changes) throw new ClientError(404, "That project isn't linked to this client.");
}

/** Links somebody, or changes what goes to them. Somebody new comes last unless sort_order says otherwise. */
export function linkClientPerson(clientId: number, personId: number, input: Record<string, unknown>): void {
  mustHave("office_clients", clientId);
  mustHave("circle_people", personId);
  if ("sort_order" in input && !Number.isInteger(input.sort_order)) throw new ClientError(400, "sort_order is a whole number.");
  const was = db.prepare<[number, number], { handles: string | null; sort_order: number }>(
    `SELECT handles, sort_order FROM office_client_people WHERE client_id = ? AND person_id = ?`,
  ).get(clientId, personId);
  const next = () => db.prepare<[number], { n: number }>(
    `SELECT COALESCE(MAX(sort_order) + 1, 0) AS n FROM office_client_people WHERE client_id = ?`,
  ).get(clientId)!.n;
  db.prepare(
    `INSERT INTO office_client_people (user_login, client_id, person_id, handles, sort_order) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (client_id, person_id) DO UPDATE SET handles = excluded.handles, sort_order = excluded.sort_order`,
  ).run(
    currentUser(), clientId, personId,
    "handles" in input ? text(input.handles) : was?.handles ?? null,
    "sort_order" in input ? input.sort_order : was?.sort_order ?? next(),
  );
}

export function unlinkClientPerson(clientId: number, personId: number): void {
  const gone = db.prepare(`DELETE FROM office_client_people WHERE client_id = ? AND person_id = ? AND user_login = ?`).run(clientId, personId, currentUser());
  if (!gone.changes) throw new ClientError(404, "That person isn't linked to this client.");
}

/** The clients somebody works for and what goes to them there, for their page in Circles. */
export function clientsOfPerson(personId: number): PersonClient[] {
  return db.prepare<[number, string], PersonClient>(
    `SELECT c.id, c.name, l.handles FROM office_client_people l JOIN office_clients c ON c.id = l.client_id
     WHERE l.person_id = ? AND l.user_login = ? ORDER BY c.name COLLATE NOCASE`,
  ).all(personId, currentUser());
}
