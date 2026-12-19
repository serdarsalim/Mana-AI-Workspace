#!/usr/bin/env node
// Rebuild Mana's recall index from scratch: every curated vault file and
// fact file is re-chunked and re-embedded into a fresh Qdrant collection,
// then the alias swaps over, so recall keeps working until the new one is
// complete. The index is derived data; this is how to recover it, change
// the embedding model, or clean up after a bad reconcile.
//
//   node tools/memory/rebuild.mjs        (on the Pro; MANA_COCKPIT_URL overrides)
const base = (process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317").replace(/\/$/, "");
const started = Date.now();
const response = await fetch(`${base}/api/memory/index?rebuild=1&wait=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(60 * 60_000) });
const body = await response.text();
if (!response.ok) { console.error(`[memory-rebuild] FAILED (${response.status}): ${body.slice(0, 300)}`); process.exit(1); }
console.log(`[memory-rebuild] ${body.trim()} in ${Math.round((Date.now() - started) / 1000)}s`);
