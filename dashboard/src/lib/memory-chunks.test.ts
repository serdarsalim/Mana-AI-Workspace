// Run: pnpm test
// Section chunking and the fact file format: the two pure pieces the
// memory index is derived from.
import assert from "node:assert/strict";
import { chunkDocument, chunkText, MAX_CHUNK_BYTES } from "./memory-chunks";
import { newFact, parseFact, serializeFact, sameStatement } from "./memory-facts";

// Sections carry their heading path; short bullets survive with context.
{
  const doc = "---\ntitle: x\n---\n# Globex\n\nIntro line about the company.\n\n## Bookly\n\n- Public name: **Bookly**\n- Booking app\n\n### Stack\n\nConvex and Next.js.\n";
  const chunks = chunkDocument(doc, "Globex");
  assert.deepEqual(chunks.map(c => c.path), [["Globex"], ["Globex", "Bookly"], ["Globex", "Bookly", "Stack"]]);
  assert.equal(chunks[1]!.body, "- Public name: **Bookly**\n- Booking app");
  assert.equal(chunks[1]!.line, 10);
  assert.equal(chunkText(chunks[2]!), "Globex > Bookly > Stack\nConvex and Next.js.");
}

// A file without an H1 is titled by its fallback; dated headings date their section.
{
  const chunks = chunkDocument("## 2026-10-07\n\nDecision: Push nightly.\n\nRationale: It's a backup.\n\nAuthorization: Alex said yes.\n\n## Undated\n\nSomething else here.\n", "decision log");
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks[0]!.path, ["decision log", "2026-10-07"]);
  assert.equal(chunks[0]!.date, "2026-10-07");
  assert.equal(chunks[1]!.date, undefined, "a date does not leak into the next section");
  assert.equal(chunkDocument("## Session wrap-up (2026-06-11)\n\nRead this file first.\n", "x")[0]!.date, "2026-06-11", "a date later in the heading counts too");
}

// A later H1 (from an appended block) is a section, not a new file title.
{
  const chunks = chunkDocument("# Preferences\n\nIntro.\n\n# Settings page layout\n\nLayout note here.\n\n## 2026-06-08 - pattern\n\nNo em dashes.\n");
  assert.deepEqual(chunks.map(c => c.path), [["Preferences"], ["Preferences", "Settings page layout"], ["Preferences", "2026-06-08 - pattern"]]);
}

// Rationale and Authorization never separate from their fact, even when the
// section is split for size.
{
  const filler = "x".repeat(MAX_CHUNK_BYTES - 40);
  const doc = `## Log\n\nDecision: First.\n\n${filler}\n\nDecision: Second fact.\n\nRationale: Because.\n\n**Authorization:** Approved.\n`;
  const chunks = chunkDocument(doc);
  assert.ok(chunks.length >= 2, "oversized section splits");
  const second = chunks.find(c => c.body.includes("Second fact"))!;
  assert.ok(second.body.includes("Rationale: Because.") && second.body.includes("**Authorization:** Approved."));
  assert.ok(chunks.every(c => !/^(\*\*)?(Rationale|Authorization)/.test(c.body)), "no chunk starts with a justification");
}

// Oversized lists split between top-level items, keeping nested lines.
{
  const items = Array.from({ length: 30 }, (_, i) => `- Item ${i} ${"word ".repeat(10)}\n  continuation of ${i}`).join("\n");
  const chunks = chunkDocument(`## List\n\n${items}\n`);
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.ok(c.body.startsWith("- Item"), "chunks start at an item boundary");
    assert.ok(Buffer.byteLength(c.body) <= MAX_CHUNK_BYTES);
  }
  assert.ok(chunks.flatMap(c => c.body.split("\n")).filter(l => l.startsWith("  continuation")).length === 30);
}

// Headings inside code fences are not headings, and blank lines inside a
// fence don't split it.
{
  const chunks = chunkDocument("## Deploy\n\n```bash\n# build\n\npnpm build\n```\n");
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0]!.body.includes("# build\n\npnpm build"));
}

// Fact files round-trip, including quotes, newlines and non-ASCII.
{
  const fact = newFact({ text: "The user said \"ship it\".\nSecond line: kızım ✓", domain: "work", project: "acme", source: "cockpit:thread:1:user:2", writer_agent: "claude-code", authorization: "Alex said: remember this" });
  const back = parseFact(serializeFact(fact));
  assert.deepEqual(back, fact);
  assert.equal(parseFact(serializeFact({ ...fact, project: null })).project, null);
  // Hand edits with plain scalars still parse.
  const edited = serializeFact(fact).replace(/^status: .*$/m, "status: superseded");
  assert.equal(parseFact(edited).status, "superseded");
  assert.throws(() => parseFact(serializeFact(fact).replace(/^status: .*$/m, "status: maybe")));
  assert.ok(sameStatement("The user  prefers HTML.", "the user prefers html"));
}

console.log("memory chunks + facts: ok");
