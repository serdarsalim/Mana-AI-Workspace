// unrun src/lib/memory-held.test.ts
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { digestBatches, digestPrompts, heldSourceText } from "./memory-held";

const long = (n: number) => `Prompt number ${n}, long enough to be worth keeping as memory.`;
const digest = [
  "[user] ok",
  "[assistant] Short prompts are skipped.",
  ...Array.from({ length: 10 }, (_, i) => `[user] ${long(i)}\n[assistant] Done.`),
  "[user] <private>keep this out of memory, it is long enough to count</private>",
].join("\n");

const prompts = digestPrompts(digest);
assert.equal(prompts.length, 10, "short and <private> prompts are left out");
assert.equal(prompts[0], long(0));
const batches = digestBatches(prompts);
assert.deepEqual(batches.map(b => b.batch), [0, 1], "eight prompts to a batch");
assert.equal(batches[1]!.text, [long(8), long(9)].join("\n\n"));

const vault = await fs.mkdtemp(path.join(os.tmpdir(), "mana-held-"));
try {
  await fs.mkdir(path.join(vault, ".transcripts/2026-11-20"), { recursive: true });
  await fs.writeFile(path.join(vault, ".transcripts/2026-11-20/Mana__abc123.md"), digest);
  const messages: Record<number, string> = { 7: "My daughter starts school in January, plan around it.", 8: "<private>not for memory</private> and more" };
  const chat = (id: number) => messages[id] ?? null;

  // A cockpit chat message is read back by its id.
  assert.equal(await heldSourceText(vault, "cockpit:thread:3:user:7", chat), messages[7]);
  assert.equal(await heldSourceText(vault, "cockpit:thread:3:user:8", chat), null, "a <private> message stays out");
  assert.equal(await heldSourceText(vault, "cockpit:thread:3:user:99", chat), null, "a deleted message can't be read");
  // A session digest batch is rebuilt the way the nightly capture cut it.
  assert.equal(await heldSourceText(vault, ".transcripts/2026-11-20/Mana__abc123.md:batch:1", chat), batches[1]!.text);
  assert.equal(await heldSourceText(vault, ".transcripts/2026-11-20/Mana__abc123.md:batch:5", chat), null, "no such batch");
  assert.equal(await heldSourceText(vault, ".transcripts/2026-10-01/gone__000000.md:batch:0", chat), null, "a pruned digest can't be read");
  assert.equal(await heldSourceText(vault, ".transcripts/2026-11-20/../../00_Core/profile.md:batch:0", chat), null, "only digest files");
  // A save an agent made from its own session kept no text anywhere.
  assert.equal(await heldSourceText(vault, "claude-code session in Mana, 2026-11-20", chat), null);
} finally {
  await fs.rm(vault, { recursive: true, force: true });
}
console.log("memory-held: ok");
