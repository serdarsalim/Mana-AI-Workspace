import assert from "node:assert/strict";
import { test } from "node:test";
import { canOpenTool, clientHref, internalToolHref, paneHref, parseToolRoute, personHref, requestedAccount, requestedChat, requestedDashboard, requestedId, requestedNote } from "./tool-routes";

test("Tools routes preserve parent context across direct entry and refresh", () => {
  assert.deepEqual(parseToolRoute("#/tools"), { mode: "tools", fromTools: false, standalone: false });
  // A window on the public website remembers an article by its path.
  assert.equal(parseToolRoute("/notes/money-is-the-tool")?.mode, "canvas");
  assert.equal(requestedNote("/notes/money-is-the-tool"), "money-is-the-tool.md");
  assert.deepEqual(parseToolRoute("#/tools/circle"), { mode: "circle", fromTools: true, standalone: false });
  assert.deepEqual(parseToolRoute(paneHref("goals")), { mode: "goals", fromTools: false, standalone: false });
  assert.equal(paneHref("tools"), "#/tools");
});

test("existing dedicated-room links retain their behavior", () => {
  assert.deepEqual(parseToolRoute("#/t/grocery"), { mode: "grocery", fromTools: true, standalone: true });
});

test("Been to opens from the tool grid and keeps per-resident access", () => {
  assert.deepEqual(parseToolRoute("#/tools/been-to"), { mode: "been-to", fromTools: true, standalone: false });
  assert.deepEqual(parseToolRoute("#/t/been-to"), { mode: "been-to", fromTools: true, standalone: true });
  assert.equal(internalToolHref({ name: "been-to", type: "view", panel: "been-to" }), "#/tools/been-to");
  assert.equal(canOpenTool("been-to", false), true);
});

test("Quran opens from the tool grid for every member", () => {
  assert.deepEqual(parseToolRoute("#/tools/quran"), { mode: "quran", fromTools: true, standalone: false });
  assert.equal(canOpenTool("quran", false), true);
});

test("unregistered or malformed routes cannot create pane destinations", () => {
  for (const hash of ["", "#/tools/unknown", "#/tools/../../office", "#/tools/circle/extra", "https://example.com", "#/app/tools"]) {
    assert.equal(parseToolRoute(hash), null);
  }
});

test("local pane links open in Mana regardless of their sidebar placement", () => {
  assert.equal(internalToolHref({ name: "circle", type: "view", panel: "components/circle/circle-section.ts" }), "#/tools/circle");
  assert.equal(internalToolHref({ name: "circle", type: "view" }), null);
  assert.equal(internalToolHref({ name: "circle", type: "link", panel: "circle" }), null);
  assert.equal(internalToolHref({ name: "unknown", type: "view", panel: "unknown" }), null);
});

test("a route never bypasses the owner-only pane guard", () => {
  assert.equal(canOpenTool("circle", false), true);
  assert.equal(canOpenTool("tools", false), true);
  assert.equal(canOpenTool("members", false), false);
  assert.equal(canOpenTool("inbox", false), false);
  assert.equal(canOpenTool("members", true), true);
});

test("WhatsApp opens from the tool grid for the owner only", () => {
  assert.deepEqual(parseToolRoute("#/tools/whatsapp"), { mode: "whatsapp", fromTools: true, standalone: false });
  assert.equal(internalToolHref({ name: "whatsapp", type: "view", panel: "components/whatsapp/whatsapp-loader.ts" }), "#/tools/whatsapp");
  assert.equal(canOpenTool("whatsapp", false), false);
  assert.equal(canOpenTool("whatsapp", true), true);
});

test("a link back to a WhatsApp chat opens the page on that chat", () => {
  // As the watcher writes them into a week task or a note (tools/whatsapp/lib/actions.mjs chatLink).
  assert.deepEqual(parseToolRoute("#/app/whatsapp?chat=Ops%20%28team%29"), { mode: "whatsapp", fromTools: false, standalone: false });
  assert.equal(requestedChat("#/app/whatsapp?chat=Ops%20%28team%29"), "Ops (team)");
  assert.equal(requestedChat("#/app/whatsapp?chat=%2B65%209466%205648"), "+65 9466 5648");
  assert.equal(requestedChat("#/tools/whatsapp?chat=Ops"), "Ops");
  assert.equal(requestedChat("#/app/whatsapp"), null);
  assert.equal(requestedChat("#/app/whatsapp?chat=%20"), null);
  assert.equal(requestedChat(`#/app/whatsapp?chat=${"x".repeat(201)}`), null);
  assert.equal(requestedChat("#/app/goals?chat=Ops"), null);
  assert.equal(parseToolRoute("#/app/whatsapp?chat=Ops#x"), null);
});

test("Telegram's Open in Mana for the watcher opens the WhatsApp page's Dashboard", () => {
  // As the watcher writes it into a message that needs the owner (tools/whatsapp/lib/telegram-messages.mjs).
  assert.deepEqual(parseToolRoute("#/app/whatsapp?view=dashboard"), { mode: "whatsapp", fromTools: false, standalone: false });
  assert.equal(requestedDashboard("#/app/whatsapp?view=dashboard"), true);
  assert.equal(requestedDashboard("#/tools/whatsapp?view=dashboard"), true);
  assert.equal(requestedDashboard("#/app/whatsapp"), false);
  assert.equal(requestedDashboard("#/app/whatsapp?view=settings"), false);
  assert.equal(requestedDashboard("#/app/goals?view=dashboard"), false);
  // About Mana's own account, its watcher adds which.
  assert.equal(requestedDashboard("#/app/whatsapp?view=dashboard&account=mana"), true);
  assert.equal(requestedAccount("#/app/whatsapp?view=dashboard&account=mana"), "mana");
  assert.equal(requestedAccount("#/app/whatsapp?view=dashboard"), null);
  assert.equal(requestedAccount("#/app/whatsapp"), null);
});

test("a project, a client and somebody in Circles each have an address inside their pane", () => {
  assert.deepEqual(parseToolRoute(clientHref(3)), { mode: "office", fromTools: false, standalone: false });
  assert.equal(requestedId(clientHref(3), "client"), 3);
  assert.equal(requestedId("#/tools/office?project=12", "project"), 12);
  assert.deepEqual(parseToolRoute(personHref(7)), { mode: "circle", fromTools: false, standalone: false });
  assert.equal(requestedId(personHref(7), "person"), 7);
  for (const hash of ["#/app/office", "#/app/office?client=", "#/app/office?client=0", "#/app/office?client=x", "#/app/goals?client=3", "#/app/office?project=3"]) assert.equal(requestedId(hash, "client"), null, hash);
  for (const hash of ["#/app/circle", "#/app/office?person=7", "#/app/circle?client=7"]) assert.equal(requestedId(hash, "person"), null, hash);
});

test("Settings opens in the app card from the account menu and from Tools", () => {
  assert.deepEqual(parseToolRoute(paneHref("settings")), { mode: "settings", fromTools: false, standalone: false });
  assert.deepEqual(parseToolRoute("#/tools/settings"), { mode: "settings", fromTools: true, standalone: false });
  assert.equal(canOpenTool("settings", false), true);
});

test("an article opens from its hash link and, on the public website, from its own path", () => {
  const notes = { mode: "canvas", fromTools: false, standalone: false };
  assert.equal(requestedNote("#/notes/money-is-the-tool"), "money-is-the-tool.md");
  assert.equal(requestedNote("", "/notes/money-is-the-tool"), "money-is-the-tool.md");
  assert.equal(requestedNote("", "/notes/money-is-the-tool/"), "money-is-the-tool.md");
  assert.equal(requestedNote("", "/notes"), null);
  assert.equal(requestedNote("", "/notes/a/b"), null);
  assert.equal(requestedNote("", "/notes/..%2Fsecret"), null);
  assert.deepEqual(parseToolRoute("", "/notes/money-is-the-tool"), notes);
  assert.deepEqual(parseToolRoute("", "/notes"), notes);
  // A # route wins over the path: the app's panes live at the root.
  assert.equal(requestedNote("#/app/goals", "/notes/money-is-the-tool"), null);
  assert.deepEqual(parseToolRoute("#/app/goals", "/notes/money-is-the-tool"), { mode: "goals", fromTools: false, standalone: false });
  // Other paths mean nothing.
  assert.equal(parseToolRoute("", "/mana"), null);
});
