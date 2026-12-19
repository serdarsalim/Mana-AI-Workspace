// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { parseOpsMarker, opsParseError } from "./ops-marker";
import { parseOpsBody, MarkerStream } from "./character/companion-ops";

// A multi-paragraph post body after the pipe comes through exactly.
const post = `Most teams think automation is 100%, done.

What actually happens:
- the form breaks
- nobody notices

He said "100%," and meant it.`;
const draft = parseOpsMarker(`set-draft draft=7 field=body | ${post}\n`);
assert.deepEqual(draft, { verb: "set-draft", args: { draft: "7", field: "body", text: post } });

// key=value inside the free text never becomes an arg.
const sneaky = parseOpsMarker("set-draft draft=7 | Ship draft=99 and field=title\nnext line x=y");
assert.deepEqual(sneaky?.args, { draft: "7", text: "Ship draft=99 and field=title\nnext line x=y" });

// The verb can be followed straight by a newline.
assert.deepEqual(parseOpsMarker("add-draft topic=4\n| line one\n\nline two")?.args, { topic: "4", text: "line one\n\nline two" });
assert.equal(parseOpsMarker("set-vertical vertical=2 extra=\"a\" |\npara one\n\npara two")?.args.text, "para one\n\npara two");

// A quoted value may hold a pipe.
assert.deepEqual(parseOpsMarker('rename-goal goal=3 title="a | b" | rest')?.args, { goal: "3", title: "a | b", text: "rest" });

// Single-line markers parse as before.
assert.deepEqual(parseOpsMarker("load-week 2026-W01"), { verb: "load-week", args: { value: "2026-W01" } });
assert.deepEqual(parseOpsMarker("done kr=12"), { verb: "done", args: { kr: "12" } });
assert.deepEqual(parseOpsMarker("add-commitment goal=3 | ship the post"), { verb: "add-commitment", args: { goal: "3", text: "ship the post" } });
assert.deepEqual(parseOpsMarker("  done   "), { verb: "done", args: {} });

// Unparseable markers return null, and the error names what was dropped.
assert.equal(parseOpsMarker("Set-Draft draft=1"), null);
assert.equal(parseOpsMarker(""), null);
assert.equal(parseOpsMarker("123 go"), null);
const err = opsParseError("Set-Draft draft=1 |\n" + "x".repeat(200));
assert.ok(err.startsWith('Couldn\'t read the action "Set-Draft draft=1 | x') && err.includes("…") && !err.includes("\n"), err);

// The companion chat reads markers with the same rules.
assert.deepEqual(parseOpsBody("set-draft draft=7 | Ship draft=99\n\nfield=title"), { verb: "set-draft", args: { draft: "7", text: "Ship draft=99\n\nfield=title" }, body: "set-draft draft=7 | Ship draft=99\n\nfield=title" });
assert.equal(parseOpsBody("Not a verb"), null);

// A post with square brackets still reaches the companion as one marker,
// even when the stream splits it mid-bracket.
const stream = new MarkerStream();
let shown = stream.push("Done. [[ops: set-draft draft=7 | See [the docs](https://x.y) and [1");
shown += stream.push("]\nnext line]] Anything else?");
assert.equal(shown, "Done.  Anything else?");
assert.deepEqual(stream.markers, [{ type: "ops", body: "set-draft draft=7 | See [the docs](https://x.y) and [1]\nnext line" }]);
assert.deepEqual(stream.broken, []);

console.log("ops-marker: ok");
