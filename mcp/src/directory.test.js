// node --test mcp/src/directory.test.js
// The office directory as one identity per app: every name an app goes by
// finds it, its inbox covers all of them, and a folder maps back to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDirectory, resolve, appForDir, inboxKeysFor, inboxAddress, displayName, namesOf, norm, sharedAreas } from "./directory.js";

// Shaped like the owner's extensions/directory/aliases.json.
const aliases = {
  Mana: { former: ["oldmana"], names: ["newsroom", "office"], paths: ["/Volumes/server/OldMana", "/Users/alex/server/OldMana"] },
  Globex: { former: ["initech"] },
};

// Shaped like GET /api/office?lean=1, with the cases that broke lookups before.
const apps = [
  { id: 19, name: "Pulse", status: "active", path: "my-portfolio/pulse", repo: "https://github.com/example/pulse.git" },
  { id: 50, name: "pulse-lisa", status: "active", path: "my-portfolio/pulse-lisa", repo: "https://github.com/example/pulse.git" },
  { id: 38, name: "Bookly", status: "idea", path: "my-portfolio/randevu", repo: "https://github.com/example/randevu.git" },
  { id: 46, name: "sketchbook (formerly characters)", status: "active", path: "my-portfolio/principles", repo: "https://github.com/example/characters (private)" },
  { id: 21, name: "principles", status: "archived", path: "my-portfolio/principles" },
  { id: 40, name: "Mana", status: "active", path: "my-portfolio/Mana" },
  { id: 32, name: "Globex", status: "active", path: "my-portfolio/automation-business", repo: "https://github.com/example/globex.git" },
  { id: 39, name: "DocuSeal", status: "active", path: "server/docuseal (on the Pro, not in my-portfolio)" },
  { id: 47, name: "language-schools", status: "idea", path: "my-portfolio/language-schools" },
  { id: 48, name: "language-schools", status: "idea", path: "my-portfolio/language-schools" },
  { id: 60, name: "Contact Point Cloud Platform", status: "active", path: "my-portfolio/contact-point-cloud-platform" },
  { id: 61, name: "Acme Search", status: "active", path: "my-portfolio/acme-search" },
  { id: 62, name: "Acme Site", status: "active", path: "my-portfolio/acme-site" },
];
// newsroom.md would attach to Mana by nickname; OldMana.md (former name) must stay its note.
const notes = ["pulse", "OldMana", "Bookly", "Globex", "automation-business", "OpenClaw", "office-desks", "newsroom"]
  .map((name) => ({ name, path: `20_Projects/${name}.md` }));
const dir = buildDirectory(apps, { aliases, notes, home: "/Users/slm" });
const app = (q) => resolve(dir, q).app?.name ?? null;

test("names: display name, former names, inbox address", () => {
  assert.deepEqual(namesOf({ name: "sketchbook (formerly characters)" }), ["sketchbook", "characters"]);
  assert.equal(displayName({ name: "sketchbook (formerly characters)" }), "sketchbook");
  assert.equal(inboxAddress({ name: "Contact Point Cloud Platform" }), "contact-point-cloud-platform");
  assert.equal(norm("Contact_Point "), "contactpoint");
});

test("every name an app goes by finds it", () => {
  assert.equal(app("randevu"), "Bookly"); // its folder and repo (27 failed lookups before)
  assert.equal(app("Bookly"), "Bookly");
  assert.equal(app("characters"), "sketchbook (formerly characters)");
  assert.equal(app("principles"), "sketchbook (formerly characters)"); // live folder beats the archived app's name
  assert.equal(app("newsroom"), "Mana");
  assert.equal(app("OldMana"), "Mana");
  assert.equal(app("initech"), "Globex");
  assert.equal(app("automation-business"), "Globex");
  assert.equal(app("docuseal"), "DocuSeal");
  assert.equal(app("pulse"), "Pulse");
  assert.equal(app("pulse-lisa"), "pulse-lisa");
});

test("a shared repo name never claims either app", () => {
  // pulse-lisa shares Pulse's repo: "pulse" is Pulse's own name, not the repo's.
  assert.equal(dir.keys.get("pulse").how, "name");
});

test("near misses suggest, partial names match when only one app fits", () => {
  assert.equal(app("contact point cloud"), "Contact Point Cloud Platform");
  assert.equal(app("randevu app"), "Bookly"); // one app's name inside the query
  assert.equal(resolve(dir, "bookla").app, undefined); // a typo is a question, not a guess
  assert.deepEqual(resolve(dir, "bookla").suggestions, ["Bookly"]);
  const both = resolve(dir, "acme");
  assert.equal(both.app, undefined);
  assert.deepEqual(both.suggestions.sort(), ["Acme Search", "Acme Site"]);
  assert.deepEqual(resolve(dir, "zzzz-nothing").suggestions, []);
});

test("project notes attach to their app; a note with no app still resolves", () => {
  const globex = resolve(dir, "Globex");
  assert.equal(globex.note.path, "20_Projects/Globex.md"); // its name beats the folder-named note
  assert.equal(resolve(dir, "Mana").note.path, "20_Projects/OldMana.md");
  assert.equal(resolve(dir, "Bookly").note.path, "20_Projects/Bookly.md");
  const loose = resolve(dir, "openclaw");
  assert.equal(loose.app, null);
  assert.equal(loose.note.path, "20_Projects/OpenClaw.md");
});

test("an inbox covers the app's own names, never its nicknames", () => {
  assert.deepEqual([...inboxKeysFor(dir, resolve(dir, "Bookly").app)].sort(), ["bookly", "randevu"]);
  assert.deepEqual([...inboxKeysFor(dir, resolve(dir, "Globex").app)].sort(), ["automationbusiness", "globex", "initech"]);
  const mana = [...inboxKeysFor(dir, resolve(dir, "Mana").app)];
  assert.ok(mana.includes("mana") && mana.includes("oldmana"));
  assert.ok(!mana.includes("newsroom"), "newsroom mail belongs to the newsroom runtime");
  const steak = [...inboxKeysFor(dir, resolve(dir, "sketchbook").app)].sort();
  assert.deepEqual(steak, ["characters", "principles", "sketchbook"]);
});

test("a folder maps to its app, including subfolders, worktrees and Mana's checkouts", () => {
  const at = (f) => appForDir(dir, f)?.name ?? null;
  assert.equal(at("/Users/slm/my-portfolio/randevu"), "Bookly");
  assert.equal(at("file:///Users/slm/my-portfolio/pulse/"), "Pulse");
  assert.equal(at("/Users/slm/my-portfolio/pulse-lisa/src"), "pulse-lisa"); // longest folder wins
  assert.equal(at("/Users/slm/my-portfolio/Mana/dev"), "Mana");
  assert.equal(at("/Volumes/server/OldMana"), "Mana");
  assert.equal(at("/Users/alex/server/OldMana/mcp"), "Mana");
  assert.equal(at("/Users/slm/server/docuseal"), "DocuSeal");
  assert.equal(at("/Users/slm/.claude-worktrees/randevu/brave-otter"), "Bookly");
  assert.equal(at("/Users/slm/.claude-worktrees/contact-point-cloud-platform/brave-otter"), "Contact Point Cloud Platform");
  assert.equal(at("/Users/slm/.claude-worktrees/mana-self-companion/brave-otter"), null, "not Mana");
  assert.equal(at("/Users/slm/my-portfolio/pulseX"), null);
  assert.equal(at("/Users/slm"), null);
});

test("sharedAreas: own lines and other apps' lines merge by area; archived apps and aliases don't count", () => {
  const list = [
    { id: 1, name: "Pulse", status: "active", path: "my-portfolio/pulse", shares: "contracts: portal; login: language-schools" },
    { id: 2, name: "language-schools", status: "active", path: "my-portfolio/language-schools", shares: "Login: pulse" },
    { id: 3, name: "portal", status: "active", path: "my-portfolio/egitimirlanda-portal" },
    { id: 4, name: "old", status: "archived", path: "my-portfolio/old", shares: "login: pulse" },
  ];
  const dir = buildDirectory(list);
  const pulse = list[0];
  assert.deepEqual(sharedAreas(dir, dir.apps.find((a) => a.id === 1)), [{ area: "contracts", with: ["portal"] }, { area: "login", with: ["language-schools"] }]);
  assert.deepEqual(sharedAreas(dir, dir.apps.find((a) => a.id === 3)), [{ area: "contracts", with: ["Pulse"] }], "named by another app is enough");
  assert.deepEqual(sharedAreas(dir, null), []);
  assert.ok(pulse);
});
