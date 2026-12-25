// Run with pnpm exec unrun src/lib/clients.test.ts. Clients (/api/clients) in a temporary database: what a client
// holds, the projects and people linked to it, what goes when either end is deleted, and what is refused.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "mana-clients-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
const LOGIN = "clients-test@example.com";
process.env.MANA_OWNER_LOGIN = LOGIN;

const { createOfficeApp, db, deleteOfficeApp, listOfficeApps, runAsUser } = await import("./db");
for (const tool of ["circle", "office"]) db.exec(readFileSync(path.join(process.cwd(), "..", "tools", tool, "schema.sql"), "utf8"));
db.exec("ALTER TABLE circle_people DROP COLUMN heard_as"); // a database from before it, and clients asked for first
const { ClientError, clientsOfPerson, createClient, deleteClient, linkClientApp, linkClientPerson, listClients, patchClient, unlinkClientApp, unlinkClientPerson } = await import("./clients");
const { createPerson, deletePerson, getPerson, patchPerson } = await import("./circle");

const as = <T>(fn: () => T, login = LOGIN): T => runAsUser(login, fn);
const client = (id: number) => as(() => listClients()).find((c) => c.id === id)!;
const refused = (status: number, fn: () => unknown, login?: string) =>
  assert.throws(() => as(fn, login), (e: unknown) => e instanceof ClientError && e.status === status && e.message.length > 0);

try {
  assert.deepEqual(as(() => listClients()), []);

  // ── The client's own fields ──
  const inn = as(() => createClient({ name: "  Harbour Inn ", legal_name: "Harbour Inn Ltd", about: " ", deal: "€100 a month", to_check: [" The postcode ", "", "Who signs"] }));
  assert.deepEqual(client(inn), {
    id: inn, name: "Harbour Inn", legal_name: "Harbour Inn Ltd", about: null, address: null, contact: null,
    deal: "€100 a month", signed: null, invoiced_by: null, paid: null, to_check: ["The postcode", "Who signs"], app_ids: [], people: [],
  }, "trimmed, and an empty field is no field");
  as(() => patchClient(inn, { address: "3 Quay Road", deal: "", to_check: ["Who signs"] }));
  assert.deepEqual([client(inn).address, client(inn).deal, client(inn).legal_name, client(inn).to_check], ["3 Quay Road", null, "Harbour Inn Ltd", ["Who signs"]], "only what was sent changes");
  as(() => patchClient(inn, { to_check: [] }));
  assert.deepEqual(client(inn).to_check, []);

  // ── What's refused ──
  refused(400, () => createClient({ name: "  " }));
  refused(400, () => patchClient(inn, { name: null }));
  refused(409, () => createClient({ name: "Harbour Inn" }));
  refused(409, () => createClient({ name: "HÁRBOUR INN" }));
  const bakery = as(() => createClient({ name: "Bäckerei Nord" }));
  refused(409, () => patchClient(bakery, { name: "harbour inn" }));
  as(() => patchClient(inn, { name: "Harbour Inn" }));
  for (const to_check of ["one line", [1], Array(21).fill("x"), ["x".repeat(201)]]) refused(400, () => patchClient(inn, { to_check }));
  refused(404, () => patchClient(999, { about: "x" }));
  refused(404, () => deleteClient(999));
  assert.deepEqual(as(() => listClients()).map((c) => c.name), ["Bäckerei Nord", "Harbour Inn"], "by name, and nothing half-made");

  // ── Projects ──
  const [site, bot] = as(() => [createOfficeApp({ name: "Inn website" }), createOfficeApp({ name: "Booking bot" })]) as [number, number];
  as(() => { linkClientApp(inn, bot); linkClientApp(inn, site); linkClientApp(inn, bot); linkClientApp(bakery, bot); });
  assert.deepEqual([client(inn).app_ids, client(bakery).app_ids], [[bot, site], [bot]], "a project can have two clients; linking twice is one link");
  refused(404, () => linkClientApp(inn, 999));
  refused(404, () => linkClientApp(999, bot));
  as(() => unlinkClientApp(bakery, bot));
  refused(404, () => unlinkClientApp(bakery, bot));

  // ── People: the name and role are Circles' own ──
  const [lena, omar] = as(() => [createPerson({ name: "Lena", title: "Receptionist" }), createPerson({ name: "Omar Reed" })]) as [number, number];
  as(() => { linkClientPerson(inn, lena, { handles: " Callers who want a person " }); linkClientPerson(inn, omar, {}); });
  assert.deepEqual(client(inn).people, [
    { id: lena, name: "Lena", role: "Receptionist", handles: "Callers who want a person", heard_as: null },
    { id: omar, name: "Omar Reed", role: null, handles: null, heard_as: null },
  ], "in the order they were added");
  as(() => patchPerson(lena, { name: "Lena Voss", title: "Front desk", heard_as: "Elena" }));
  assert.deepEqual(client(inn).people[0], { id: lena, name: "Lena Voss", role: "Front desk", handles: "Callers who want a person", heard_as: "Elena" }, "a name fixed in Circles is fixed here");
  as(() => linkClientPerson(inn, omar, { sort_order: -1 }));
  as(() => linkClientPerson(inn, lena, { sort_order: 4 }));
  assert.deepEqual(client(inn).people.map((p) => [p.name, p.handles]), [["Omar Reed", null], ["Lena Voss", "Callers who want a person"]], "moving somebody keeps what goes to them");
  as(() => linkClientPerson(inn, lena, { handles: "" }));
  assert.equal(client(inn).people[1]!.handles, null);
  refused(400, () => linkClientPerson(inn, lena, { sort_order: "first" }));
  refused(404, () => linkClientPerson(inn, 999, {}));
  as(() => linkClientPerson(bakery, lena, { handles: "Orders" }));
  assert.deepEqual(as(() => clientsOfPerson(lena)), [
    { id: bakery, name: "Bäckerei Nord", handles: "Orders" }, { id: inn, name: "Harbour Inn", handles: null },
  ], "with what goes to them at each");
  as(() => unlinkClientPerson(bakery, lena));
  refused(404, () => unlinkClientPerson(bakery, lena));

  // ── Somebody else sees and changes none of it ──
  const other = "guest@example.com";
  assert.deepEqual([as(() => listClients(), other), as(() => clientsOfPerson(lena), other)], [[], []]);
  refused(404, () => patchClient(inn, { about: "x" }), other);
  refused(404, () => unlinkClientPerson(inn, lena), other);
  const theirs = as(() => createClient({ name: "Harbour Inn" }), other);
  refused(404, () => linkClientPerson(theirs, lena, {}), other);

  // ── Deleting either end takes the link and nothing else ──
  as(() => { deletePerson(omar); deleteOfficeApp(bot); });
  assert.deepEqual([client(inn).people.map((p) => p.id), client(inn).app_ids], [[lena], [site]]);
  as(() => deleteClient(inn));
  assert.deepEqual(as(() => listClients()).map((c) => c.id), [bakery]);
  assert.equal(as(() => getPerson(lena))?.name, "Lena Voss", "the person stays");
  assert.deepEqual(as(() => listOfficeApps()).map((a) => a.id), [site], "and the project");
  const left = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  assert.deepEqual([left("office_client_apps"), left("office_client_people")], [0, 0], "no link is left behind");
  console.log("clients: ok");
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
