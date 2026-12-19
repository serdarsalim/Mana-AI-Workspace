// node --test mcp/src/project-state.test.js
// Reading a State block back into its parts, the way the cockpit's Projects
// page shows it. Writing it is tested end to end in server.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStateItem, readState } from "./project-state.js";

test("an item as update_project_state writes it comes back in its parts", () => {
  assert.deepEqual(parseStateItem("- Convex for the backend. Why: realtime sync built in (verified: a1b2c3d)"),
    { text: "Convex for the backend", why: "realtime sync built in", proof: "a1b2c3d", status: "verified" });
  assert.deepEqual(parseStateItem("- Direct to main. Why: Alex's rule (intended)"),
    { text: "Direct to main", why: "Alex's rule", status: "intended" });
  assert.deepEqual(parseStateItem("- Should we use X? Why: it is cheaper (intended)"),
    { text: "Should we use X?", why: "it is cheaper", status: "intended" });
  assert.deepEqual(parseStateItem("- Ship it (verified: e27aeac; hand edits kept since fbb905d, live)"),
    { text: "Ship it", proof: "e27aeac; hand edits kept since fbb905d, live", status: "verified" });
  assert.deepEqual(parseStateItem("- Written by hand, no mark"), { text: "Written by hand, no mark", status: null });
});

test("readState: stamp, goal, sections, and text someone wrote by hand", () => {
  const note = [
    "# Pulse", "", "Intro.", "", "## State", "",
    "_Updated 2026-11-20 by codex in Pulse._", "",
    "### Context", "", "Why it exists.", "",
    "**Goal:** Ship fleet deploys without manual steps.", "", "Alex: v2 means the fleet script.", "",
    "**Decided**", "- Convex for the backend. Why: realtime sync built in | Decided: 2026-11-19 (verified: a1b2c3d)", "",
    "**Blockers**", "- Waiting on the Twilio number", "  from the carrier (intended)", "",
    "**In progress**", "- Update the deployment script | Affects: Workspace maintainers | Details: scripts/deploy.mjs (intended)", "",
    "**Next**", "- Wire the fleet script (intended)", "- Then the docs (intended)", "",
    "## Log", "", "- Not part of the block (intended)",
  ].join("\r\n");
  assert.deepEqual(readState(note), {
    updated: "2026-11-20", by: "codex", where: "Pulse",
    goal: "Ship fleet deploys without manual steps.",
    notes: ["### Context\n\nWhy it exists.", "Alex: v2 means the fleet script."],
    decided: [{ text: "Convex for the backend", why: "realtime sync built in", date: "2026-11-19", proof: "a1b2c3d", status: "verified" }],
    ruled_out: [],
    blockers: [{ text: "Waiting on the Twilio number from the carrier", status: "intended" }],
    next: [{ text: "Wire the fleet script", status: "intended" }, { text: "Then the docs", status: "intended" }],
    in_progress: [{ text: "Update the deployment script", impact: "Workspace maintainers", details: "scripts/deploy.mjs", status: "intended" }],
  });
});

test("readState: no block is null; a stamp without a place, a block without a date", () => {
  assert.equal(readState("# Pulse\n\nNo block here.\n"), null);
  assert.equal(readState(""), null);
  const bare = readState("## State\n\n_Updated 2026-11-01 by codex._\n\n**Next**\n- a (intended)\n");
  assert.deepEqual([bare.updated, bare.by, bare.where, bare.next.length], ["2026-11-01", "codex", null, 1]);
  const undated = readState("## State\n\n**Goal:** Something\n");
  assert.deepEqual([undated.updated, undated.by, undated.goal], [null, null, "Something"]);
  // A heading inside a code block doesn't end the block.
  const fenced = readState("## State\n\n**Next**\n- a (intended)\n\n```sh\n# not a heading\n```\n\n**Blockers**\n- b (intended)\n");
  assert.deepEqual(fenced.blockers.map((i) => i.text), ["b"]);
});
