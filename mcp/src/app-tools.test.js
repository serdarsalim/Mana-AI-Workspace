// node --test mcp/src/app-tools.test.js
// The chat drives the whole app: open a screen, list the cockpit's routes from
// its source, call one, with deletes and sends held for his yes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { apiCatalogue, callAppTool, extensionRoutes, needsConfirmation } from "./app-tools.js";

const source = readFileSync(new URL("../../dashboard/src/server.ts", import.meta.url), "utf8");

function fakeCockpit(answers = {}) {
  const calls = [];
  const cockpitFetch = async (method, path, body) => {
    calls.push({ method, path, body });
    return answers[`${method} ${path}`] ?? { ok: true };
  };
  return { calls, cockpitFetch };
}

test("the route list comes from the cockpit's source, without the paths agents never call", () => {
  const keys = new Set(apiCatalogue(source).routes.map((r) => `${r.method} ${r.path}`));
  assert.ok(keys.has("GET /api/grocery"));
  assert.ok(keys.has("POST /api/grocery"));
  assert.ok(keys.has("DELETE /api/been-to/cities/{id}"));
  assert.ok(keys.size > 150, `only ${keys.size} routes`);
  for (const k of keys) assert.doesNotMatch(k, /\/api\/(members|chat|live|voice|mail)(\/|$)/);
});

test("an extension opens its routes to the chat with the line server.ts has, and is found by the name he calls it", () => {
  const dir = mkdtempSync(join(tmpdir(), "app-tools-"));
  const put = (file, text) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };
  try {
    put("garden/server/index.ts", [
      `if (req.method === "POST" && p === "/api/garden/rain") {}   // above the line: the garden's own`,
      "// ── routes", `if (req.method === "POST" && p === "/api/garden/seed") {`, "  // body: { plant }", "}", `if (req.method === "GET" && p === "/api/garden/beds") {}`,
    ].join("\n"));
    put("garden/server/index.test.ts", `// ── routes\nif (req.method === "GET" && p === "/api/garden/test") {}`);
    put("garden/tool/tool.json", JSON.stringify({ name: "garden", label: "Green thumb" }));
    put("shed/server/index.ts", `// ── routes\nif (req.method === "GET" && p === "/api/shed") {}`);
    put("scale/server/index.ts", `if (req.method === "POST" && p === "/api/scale/key") {}`);
    put("README.md", "no extension");
    const found = extensionRoutes(dir);
    assert.deepEqual(found.map((r) => [r.app, r.section, r.method, r.path]), [["Green thumb", "garden", "POST", "/api/garden/seed"], ["Green thumb", "garden", "GET", "/api/garden/beds"], ["shed", "shed", "GET", "/api/shed"]]);
    assert.match(found[0].lines[found[0].line + 1], /\{ plant \}/, "each route keeps the lines of its own file");
    assert.deepEqual(extensionRoutes(join(dir, "nowhere")), [], "a checkout without extensions has none");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a narrow list carries the source, so the model sees which fields a route takes", async () => {
  const { cockpitFetch } = fakeCockpit();
  const r = await callAppTool("app_api_list", { query: "grocery" }, { cockpitFetch });
  assert.ok(r.count > 0 && r.count <= 6);
  assert.match(r.source.join("\n"), /body\.name/);
});

test("the Tools screen's background is found under settings, with what it takes, and set without a yes", async () => {
  const { calls, cockpitFetch } = fakeCockpit();
  const { source: found } = await callAppTool("app_api_list", { query: "settings" }, { cockpitFetch });
  const route = found.find((s) => s.includes('"PATCH"'));
  for (const said of ["cockpit.tools_background.light", "cockpit.tools_background.dark", '"default"', "#3f5873", "/api/uploads/<id>.webp", "GET /api/media"]) assert.ok(route.includes(said), said);
  const body = { "cockpit.tools_background.light": "#3f5873" };
  assert.equal((await callAppTool("app_api_call", { method: "PATCH", path: "/api/settings", body }, { cockpitFetch })).ok, true);
  assert.deepEqual(calls, [{ method: "PATCH", path: "/api/settings", body }]);
});

test("deleting, sending and publishing wait for his yes; reads and edits don't", () => {
  assert.equal(needsConfirmation("GET", "/api/notes/files"), false);
  assert.equal(needsConfirmation("POST", "/api/grocery"), false);
  assert.equal(needsConfirmation("DELETE", "/api/grocery/3"), true);
  assert.equal(needsConfirmation("POST", "/api/notes/blog/publish"), true);
  assert.equal(needsConfirmation("POST", "/api/visitor-chat/reply"), true);
});

test("app_api_call holds a delete until confirmed, then runs it", async () => {
  const { calls, cockpitFetch } = fakeCockpit();
  const held = await callAppTool("app_api_call", { method: "DELETE", path: "/api/grocery/3" }, { cockpitFetch });
  assert.equal(held.needs_confirmation, true);
  assert.equal(calls.length, 0);
  const done = await callAppTool("app_api_call", { method: "DELETE", path: "/api/grocery/3", confirmed: true }, { cockpitFetch });
  assert.equal(done.ok, true);
  assert.deepEqual(calls, [{ method: "DELETE", path: "/api/grocery/3", body: undefined }]);
});

test("app_api_call refuses blocked paths and tricks", async () => {
  const { calls, cockpitFetch } = fakeCockpit();
  for (const path of ["/api/members", "/api/chat", "/api/live/open", "/api/grocery/../members", "/api//members", "/api/members#x", "/api/x/%2e%2e/members", "/api/x/.%2E/voice", "/api/x/%2e%2e", "/api/mail/search", "/api/mail/read?id=1", "/api/mail", "/api/grocery/../mail/search", "/api/x/%2e%2e/mail/search"]) {
    const r = await callAppTool("app_api_call", { method: "POST", path, confirmed: true }, { cockpitFetch });
    assert.match(r.error, /don't call/, path);
  }
  assert.equal(calls.length, 0);
  for (const path of ["/api/notes/files/%C3%A7ay.md", "/api/notes/files/v1.2.md", "/api/notes/search?q=a%2e"]) {
    assert.equal((await callAppTool("app_api_call", { method: "GET", path }, { cockpitFetch })).ok, true, path);
  }
});

test("a member's chat can't drive the app", async () => {
  const { calls, cockpitFetch } = fakeCockpit();
  process.env.MANA_ACT_AS_LOGIN = "sam@example.com";
  try {
    const r = await callAppTool("app_api_call", { method: "GET", path: "/api/grocery" }, { cockpitFetch });
    assert.match(r.error, /^Only .+'s own chat can drive the app\./);
  } finally { delete process.env.MANA_ACT_AS_LOGIN; }
  assert.equal(calls.length, 0);
});

test("app_open finds a tool by name or label and opens its route", async () => {
  const tools = [{ name: "quran", label: "Quran", target: "#/tools/quran" }, { name: "been-to", label: "Been to", target: "#/tools/been-to" }, { name: "sketchbook", label: "sketchbook", target: "https://sketchbook.online" }];
  const { calls, cockpitFetch } = fakeCockpit({ "GET /api/tools": { tools } });
  assert.deepEqual((await callAppTool("app_open", { screen: "Quran" }, { cockpitFetch })).opened, "#/tools/quran");
  assert.deepEqual((await callAppTool("app_open", { screen: "been to" }, { cockpitFetch })).opened, "#/tools/been-to");
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => c.body.href), ["#/tools/quran", "#/tools/been-to"]);
  const missing = await callAppTool("app_open", { screen: "spaceship" }, { cockpitFetch });
  assert.deepEqual(missing.screens, ["Quran", "Been to"]);
  assert.match((await callAppTool("app_open", { screen: "sketchbook" }, { cockpitFetch })).error, /outside Mana/);
});

test("the screen moves go to the cockpit, which hands them to his open tab", async () => {
  const { calls, cockpitFetch } = fakeCockpit({ "POST /api/live/ui": { result: { clicked: "1984" } } });
  assert.deepEqual(await callAppTool("app_click", { target: "1984" }, { cockpitFetch }), { clicked: "1984" });
  await callAppTool("app_type", { field: "Search", text: "orwell", submit: true }, { cockpitFetch });
  assert.deepEqual(calls.map((c) => c.body), [{ action: "click", target: "1984" }, { action: "type", field: "Search", text: "orwell", submit: true }]);
});
