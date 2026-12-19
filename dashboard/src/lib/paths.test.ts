// Run: pnpm test (from dashboard/)
// Where code and data live (paths.ts): with MANA_DATA_ROOT every data path is inside the owner data
// folder and none inside the code; without it the paths are exactly the one-folder layout's, and
// mcp/src/paths.js answers the same as paths.ts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_DATA, LEGACY_APP_DATA, CODE_FOLDERS, appDataPath, currentAppDataPath, isReadOnlyCode, isTrackedAppData, manaPaths, sharesCodeFolder, type AppDataKey, type ManaPaths } from "./paths";
import * as mcpPaths from "../../../mcp/src/paths.js";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mana-paths-")));
const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
const keys = Object.keys(APP_DATA) as AppDataKey[];
const dataPaths = (p: ManaPaths) => ({ vault: p.vault, db: p.db, uploads: p.uploads, privateBooks: p.privateBooks, openaiAuth: p.openaiAuth, proposals: p.proposals,
  ...Object.fromEntries(keys.map((k) => [`app:${k}`, appDataPath(p.vault, k)])) });

try {
  // A checkout: the dashboard package (its package.json marks it) inside the code root.
  const repo = path.join(tmp, "code");
  for (const dir of ["dashboard/src/lib", "dashboard/dist/scripts", "mcp/src", "tools"]) mkdirSync(path.join(repo, dir), { recursive: true });
  writeFileSync(path.join(repo, "dashboard/package.json"), "{}");
  writeFileSync(path.join(repo, "mcp/package.json"), "{}");

  // The code root, from source and from a bundle alike.
  for (const from of ["dashboard/src/lib", "dashboard/dist", "dashboard/dist/scripts"]) {
    assert.equal(manaPaths({}, path.join(repo, from)).code, repo, from);
  }
  assert.equal(mcpPaths.manaPaths({}, path.join(repo, "mcp/src")).code, repo, "mcp/src");
  assert.equal(manaPaths({ MANA_DASHBOARD_ROOT: "/srv/mana/dashboard" }).code, "/srv/mana", "MANA_DASHBOARD_ROOT's parent");
  assert.equal(manaPaths({ MANA_CODE_ROOT: "/opt/mana", MANA_DASHBOARD_ROOT: "/srv/mana/dashboard" }).code, "/opt/mana", "MANA_CODE_ROOT wins");
  const fromSource = path.join(repo, "dashboard/src/lib");

  // MANA_DATA_ROOT set: every data path in the owner data folder, none in the code.
  const data = path.join(tmp, "data");
  const split = manaPaths({ MANA_DATA_ROOT: data }, fromSource);
  assert.equal(split.data, data);
  assert.deepEqual([split.vault, split.db, split.uploads, split.privateBooks, split.openaiAuth],
    [path.join(data, "vault"), path.join(data, "db/mana.db"), path.join(data, "uploads"), path.join(data, "books"), path.join(data, "openai-auth.json")]);
  for (const [name, p] of Object.entries(dataPaths(split))) {
    assert.ok(inside(p, data), `${name} (${p}) is in the data folder`);
    assert.ok(!inside(p, repo), `${name} (${p}) is not in the code`);
  }
  assert.equal(split.tools, path.join(repo, "tools"), "tools load from the code");
  assert.equal(sharesCodeFolder(split), false);

  // Unset: the one-folder layout, exactly as the cockpit computed it before this module (server.ts,
  // db.ts, openai-auth.ts: the dashboard package from the module's folder, the vault its parent).
  const dashboard = path.join(repo, "dashboard");
  const one = manaPaths({}, fromSource);
  assert.equal(one.data, null);
  assert.equal(one.vault, repo, "the vault is the code root");
  assert.equal(one.db, path.join(dashboard, "db", "mana.db"));
  assert.equal(one.uploads, path.join(dashboard, "db", "uploads"));
  assert.equal(one.privateBooks, path.join(dashboard, "db", "books"));
  assert.equal(one.openaiAuth, path.join(dashboard, ".openai-auth.json"));
  assert.equal(one.dashboard, dashboard);
  assert.equal(sharesCodeFolder(one), true);
  // The same answers from the bundle's folders.
  for (const from of ["dashboard/dist", "dashboard/dist/scripts"]) assert.deepEqual(manaPaths({}, path.join(repo, from)), one, from);

  // One var overrides one path, over either layout.
  const over = { MANA_VAULT_ROOT: "/v", MANA_DB_PATH: ":memory:", MANA_UPLOAD_DIR: "/u", MANA_PRIVATE_BOOKS_DIR: "/b", MANA_OPENAI_AUTH_PATH: "/o.json", MANA_PROPOSAL_DIR: "/p" };
  for (const base of [{}, { MANA_DATA_ROOT: data }]) {
    const p = manaPaths({ ...base, ...over }, fromSource);
    assert.deepEqual([p.vault, p.db, p.uploads, p.privateBooks, p.openaiAuth, p.proposals], ["/v", ":memory:", "/u", "/b", "/o.json", "/p"]);
  }
  assert.equal(manaPaths({ MANA_VAULT_ROOT: "/v" }, fromSource).proposals, "/v/.mana/memory/proposals", "proposals follow the vault");
  assert.equal(manaPaths({ MANA_DATA_ROOT: data, MANA_DB_PATH: "/elsewhere.db" }, fromSource).uploads, path.join(data, "uploads"), "the others stay in the data folder");

  // No app data in a code folder, and every old place was in one.
  for (const k of keys) {
    assert.ok(!CODE_FOLDERS.some((f) => APP_DATA[k].startsWith(`${f}/`)), `${k} is out of the code folders`);
    assert.ok(CODE_FOLDERS.some((f) => LEGACY_APP_DATA[k].startsWith(`${f}/`)), `${k} moved from a code folder`);
    assert.equal(isTrackedAppData(k), !APP_DATA[k].startsWith(".mana/"), `${k}: tracked under apps/, private under .mana/`);
  }

  // Before the cockpit has moved it, code without the cockpit reads the old place; after, the new.
  const vault = path.join(tmp, "vault");
  mkdirSync(path.join(vault, "tools/newsroom"), { recursive: true });
  assert.equal(currentAppDataPath(vault, "floorPlan"), path.join(vault, APP_DATA.floorPlan), "neither: the new place");
  writeFileSync(path.join(vault, LEGACY_APP_DATA.floorPlan), "{}");
  assert.equal(currentAppDataPath(vault, "floorPlan"), path.join(vault, LEGACY_APP_DATA.floorPlan), "only the old one");
  mkdirSync(path.join(vault, "apps/office"), { recursive: true });
  writeFileSync(path.join(vault, APP_DATA.floorPlan), "{}");
  assert.equal(currentAppDataPath(vault, "floorPlan"), path.join(vault, APP_DATA.floorPlan), "both: the new one");
  assert.equal(mcpPaths.currentAppDataPath(vault, "floorPlan"), path.join(vault, APP_DATA.floorPlan));

  // Writes into the code: refused only when the data lives elsewhere.
  assert.equal(isReadOnlyCode(path.join(repo, "tools/newsroom/bible.md"), one), false, "one folder: the code is the vault");
  assert.equal(isReadOnlyCode(path.join(repo, "tools/newsroom/bible.md"), split), true);
  assert.equal(isReadOnlyCode(path.join(repo, "dashboard/companion/canvas/a.html"), split), true);
  assert.equal(isReadOnlyCode(path.join(split.vault, "60_Agent-System/house.md"), split), false);

  // The memory server's paths module gives the same answers (each from its own folder).
  const here = path.dirname(fileURLToPath(import.meta.url));
  const code = path.resolve(here, "../../..");
  for (const env of [{}, { MANA_DATA_ROOT: data }, { MANA_DATA_ROOT: data, MANA_DB_PATH: "/x.db" }, { MANA_DASHBOARD_ROOT: dashboard }, { MANA_CODE_ROOT: repo }, over]) {
    assert.deepEqual(mcpPaths.manaPaths(env), manaPaths(env), JSON.stringify(env));
  }
  assert.equal(manaPaths({}).code, code, "this checkout");
  assert.deepEqual({ ...mcpPaths.APP_DATA }, { ...APP_DATA });
  assert.deepEqual({ ...mcpPaths.LEGACY_APP_DATA }, { ...LEGACY_APP_DATA });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log("paths: the data folder holds every data path, the one-folder layout is unchanged, and both paths modules agree.");
