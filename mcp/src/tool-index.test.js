// node --test mcp/src/tool-index.test.js
// Mana's tools by name: read from a small code root here, then the names the
// real manifests give, since get_project_context answers to those.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { norm } from "./directory.js";
import { manaPaths } from "./paths.js";
import { readTools, toolNamed, toolReadme, toolsNear } from "./tool-index.js";

let code, tools;
before(async () => {
  code = await mkdtemp(path.join(os.tmpdir(), "mana-tools-"));
  const put = async (rel, text) => {
    await mkdir(path.dirname(path.join(code, rel)), { recursive: true });
    await writeFile(path.join(code, rel), typeof text === "string" ? text : JSON.stringify(text));
  };
  await put("tools/README.md", "# Mana tools\n");
  await put("tools/books/tool.json", { name: "books", label: "Books", aliases: ["library", ""], mode: "private", tables: ["books_reader"], panel: "components/books/books-section.ts", target: "#/tools/books" });
  await put("tools/books/spec.md", "# Spec\n");
  await put("tools/books/README.md", "# Books\n\nA reader.\n");
  await put("tools/books/add-book.py", "");
  await put("tools/goals/tool.json", { name: "goals", label: "Goals", mode: "private", tables: ["goals"], panel: "components/goals/goals-section.ts", notes: "Predates the framework." });
  await put("tools/whatsapp/tool.json", { name: "whatsapp", label: "ManaMeet", mode: "private", tables: [], target: "#/tools/whatsapp" });
  await put("tools/inbox/tool.json", { name: "inbox", mode: "private", tables: ["agent_messages"] });
  // What isn't a tool: no manifest, one that can't be read, a disabled one, and a tile that opens another site.
  await put("tools/piper/README.md", "# Piper\n");
  await put("tools/broken/tool.json", "{ not json");
  await put("tools/.archived/old/tool.json", { name: "old", label: "Old", mode: "private", tables: [] });
  await put("extensions/garden/tool/tool.json", { name: "garden", label: "Green thumb", mode: "private", tables: ["garden_beds"], target: "#/tools/garden" });
  await put("extensions/garden/README.md", "# Not beside the manifest\n");
  await put("extensions/shop/tool/tool.json", { name: "shop", label: "Shop", mode: "private", type: "link", target: "https://shop.example" });
  await put("extensions/directory/aliases.json", {});
  tools = await readTools({ code, tools: path.join(code, "tools"), extensions: path.join(code, "extensions") });
});
after(() => rm(code, { recursive: true, force: true }));

test("every folder with a manifest is a tool, the owner's extensions included, by label", () => {
  assert.deepEqual(tools.map((t) => t.label), ["Books", "Goals", "Green thumb", "inbox", "ManaMeet"]);
  const { dir, ...books } = tools[0];
  assert.equal(dir, path.join(code, "tools/books"));
  assert.deepEqual(books, {
    name: "books", label: "Books", aliases: ["library"], folder: "tools/books", screen: "#/tools/books",
    tables: ["books_reader"], docs: ["README.md", "spec.md"], notes: null,
  }, "its README first among the docs beside it");
  assert.equal(tools.find((t) => t.name === "garden").folder, "extensions/garden/tool");
});

test("a tool's screen: its target, else the Tools page's address for it, else none", () => {
  const screen = (name) => tools.find((t) => t.name === name).screen;
  assert.deepEqual([screen("garden"), screen("goals"), screen("inbox")], ["#/tools/garden", "#/tools/goals", null]);
});

test("a tool is found by its label, its name in the code or an alias, however it's written", () => {
  const found = (q) => { const hit = toolNamed(tools, q); return hit && [hit.tool.name, hit.how]; };
  assert.deepEqual(found("Books"), ["books", "name"]);
  for (const q of ["library", "Library", " LIBRARY "]) assert.deepEqual(found(q), ["books", "alias"], q);
  for (const q of ["ManaMeet", "manameet", "Mana Meet"]) assert.deepEqual(found(q), ["whatsapp", "name"], q);
  assert.deepEqual(found("whatsapp"), ["whatsapp", "folder"]);
  assert.deepEqual(found("green-thumb"), ["garden", "name"]);
  for (const q of ["mana", "book", "old", "shop", "broken", "piper", "", "?"]) assert.equal(found(q), null, q);
});

test("an alias never hides a tool really called that", () => {
  const two = [{ label: "Reader", name: "reader", aliases: ["books"] }, { label: "Books", name: "books", aliases: [] }];
  assert.equal(toolNamed(two, "books").tool.label, "Books");
});

test("a near miss names the tools that come close", () => {
  assert.deepEqual(toolsNear(tools, "bookz"), ["Books"]);
  assert.deepEqual(toolsNear(tools, "the library"), ["Books"]);
  assert.deepEqual(toolsNear(tools, "whatsap"), ["ManaMeet"], "by any of its names, told by its label");
  assert.deepEqual(toolsNear(tools, "nobody at all"), []);
});

test("a README that's there, and one that isn't", async () => {
  assert.deepEqual(await toolReadme(tools[0]), { file: "README.md", text: "# Books\n\nA reader.\n" });
  assert.equal(await toolReadme(tools.find((t) => t.name === "goals")), null);
});

test("no tools folder, no tools", async () => {
  assert.deepEqual(await readTools({ code, tools: path.join(code, "nowhere"), extensions: path.join(code, "nowhere") }), []);
});

test("the real manifests: what he calls them finds them, and no two share a name", async () => {
  const real = await readTools({ ...manaPaths({}), extensions: path.join(code, "nowhere") });
  const found = (q) => toolNamed(real, q)?.tool.name ?? null;
  for (const [said, name] of [["library", "books"], ["manameet", "whatsapp"], ["shopping", "grocery"], ["grocery", "grocery"], ["notes", "canvas"], ["projects", "office"], ["circles", "circle"], ["goals", "goals"], ["quran", "quran"], ["lap book", "lapbook"]]) {
    assert.equal(found(said), name, said);
  }
  const names = real.flatMap((t) => [...new Set([t.label, t.name, ...t.aliases].map(norm))]);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});
