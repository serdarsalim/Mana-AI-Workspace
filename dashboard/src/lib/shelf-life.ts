// Auto-estimate shelf life for pantry items that don't have one — so an item
// you *type in and check off* (an apple), not just one the keeper added, still
// gets an expiry. When something enters the pantry we schedule a debounced,
// batched estimate: one `claude -p` call covers every un-estimated pantry item,
// then patches each. Runs detached; the UI poll picks up the values in a few
// seconds. Grocery is shared (no user scoping), so this is safe off-request.
// Anybody in the household writes the names, so the call is sealed: no tool,
// no file (lib/ai/claude.ts).

import { spawnOneShot } from "./ai";
import { TITLE_MODEL } from "./chat-title";
import { devSkip } from "./dev-mode";
import { listGrocery, patchGroceryItem } from "./db";


let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

// Call when an item enters the pantry. Debounced so several quick check-offs
// collapse into a single estimate pass.
export function scheduleShelfLifeEstimate(): void {
  if (devSkip("pantry shelf-life estimate (LLM, 2.5s after a check-off)")) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { void runEstimate(); }, 2500);
}

function runClaude(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const child = spawnOneShot(false, ["-p", "--model", TITLE_MODEL, "--max-budget-usd", "0.10", prompt], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });
    child.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    child.stderr.on("data", (b: Buffer) => { err += b.toString(); });
    child.on("error", () => resolve(""));
    child.on("close", (code) => resolve(code === 0 ? out : ""));
  });
}

async function runEstimate(): Promise<void> {
  if (running) { scheduleShelfLifeEstimate(); return; } // re-defer if one's in flight
  const missing = listGrocery("pantry").filter((i) => !i.shelf_life_days);
  if (!missing.length) return;
  running = true;
  try {
    // Map by id so duplicate/ambiguous names don't collide.
    const lines = missing.map((i) => `${i.id}: ${i.name}`).join("\n");
    const prompt =
      "You estimate food shelf life. For each line below (format `id: name`), give how many days the food stays good after purchase, stored the normal way (fridge for perishables, pantry for dry goods). Foods may be in any language (e.g. Turkish). " +
      "Reply with ONLY compact JSON: an object mapping each id (as a string) to an integer number of days. No prose, no code fence.\n\n" +
      lines;
    const raw = await runClaude(prompt);
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return;
    let map: Record<string, unknown>;
    try { map = JSON.parse(match[0]); } catch { return; }
    for (const item of missing) {
      const days = Number(map[String(item.id)]);
      if (Number.isFinite(days) && days > 0) patchGroceryItem(item.id, { shelf_life_days: Math.round(days) });
    }
  } finally {
    running = false;
  }
}
