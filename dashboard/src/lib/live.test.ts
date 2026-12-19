// An agent may move his screen inside Mana (MCP app_open), never send it elsewhere.
import assert from "node:assert/strict";
import { parseOpenEvent } from "./live";

assert.deepEqual(parseOpenEvent({ href: "#/tools/quran" }), { type: "open", href: "#/tools/quran" });
assert.deepEqual(parseOpenEvent({ href: "#/notes/my-note" }), { type: "open", href: "#/notes/my-note" });
for (const href of ["https://evil.example", "javascript:alert(1)", "//evil.example", "#/tools/<script>", "", 3]) {
  assert.equal(parseOpenEvent({ href }), null, String(href));
}
console.log("live: ok");
