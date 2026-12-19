// unrun src/lib/capture-run.test.ts
import assert from "node:assert/strict";
import { captureEach, MemoryServiceError } from "./capture-run";

// A failed capture doesn't stop the rest of the night.
{
  const seen: number[] = [];
  const r = await captureEach([1, 2, 3, 4], async (n) => { seen.push(n); if (n === 2) throw new MemoryServiceError(500); });
  assert.deepEqual(seen, [1, 2, 3, 4]);
  assert.deepEqual(r, { attempted: 4, failed: 1, unreachable: 0 });
}

// An unreachable service stops the run after three misses in a row.
{
  const seen: number[] = [];
  const r = await captureEach([1, 2, 3, 4, 5], async (n) => { seen.push(n); throw new TypeError("fetch failed"); });
  assert.deepEqual(seen, [1, 2, 3]);
  assert.deepEqual(r, { attempted: 3, failed: 0, unreachable: 3 });
}

// A miss followed by a success resets the count.
{
  const r = await captureEach([1, 2, 3, 4, 5], async (n) => { if (n % 2) throw new TypeError("fetch failed"); });
  assert.deepEqual(r, { attempted: 5, failed: 0, unreachable: 3 });
}

console.log("capture-run: ok");
