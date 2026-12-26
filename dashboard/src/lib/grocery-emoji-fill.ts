// Fill in emojis for grocery items the synchronous keyword map (grocery-emoji.ts)
// couldn't guess — e.g. brand names, dishes, or non-English items like Turkish.
// Mirrors shelf-life.ts: one debounced, batched `claude -p` call covers every
// item still missing an emoji, then patches each. Runs detached; the UI poll
// picks the values up in a few seconds. Grocery is shared (no user scoping), so
// this is safe off-request. Anybody in the household writes the names, so the
// call is sealed: no tool, no file (lib/ai/claude.ts).

import { spawnOneShot } from "./ai";
import { TITLE_MODEL } from "./chat-title";
import { devSkip } from "./dev-mode";
import { listGrocery, patchGroceryItem } from "./db";


let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

// Call when an item is added without an emoji. Debounced so several quick adds
// collapse into a single pass.
export function scheduleGroceryEmojiFill(): void {
  if (devSkip("grocery emoji fill (LLM, 2.5s after an add)")) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { void runFill(); }, 2500);
}

function runClaude(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawnOneShot(false, ["-p", "--model", TITLE_MODEL, "--max-budget-usd", "0.10", prompt], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });
    child.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    child.on("error", () => resolve(""));
    child.on("close", (code) => resolve(code === 0 ? out : ""));
  });
}

// A single emoji (allowing ZWJ/variation sequences), nothing else.
function firstEmoji(s: string): string | null {
  const m = s.match(/\p{Extended_Pictographic}(‍\p{Extended_Pictographic}|️)*/u);
  return m ? m[0] : null;
}

async function runFill(): Promise<void> {
  if (running) { scheduleGroceryEmojiFill(); return; } // re-defer if one's in flight
  // Any status — an item keeps its icon as it moves shopping → pantry.
  const missing = listGrocery().filter((i) => !i.emoji);
  if (!missing.length) return;
  running = true;
  try {
    // Map by id so duplicate/ambiguous names don't collide.
    const lines = missing.map((i) => `${i.id}: ${i.name}`).join("\n");
    const prompt =
      "You pick a single emoji that best represents each grocery item. For each line below (format `id: name`), choose the most recognizable food/household emoji for that item. Items may be in any language (e.g. Turkish). If nothing fits, use 🛒. " +
      "Reply with ONLY compact JSON: an object mapping each id (as a string) to a single emoji character. No prose, no code fence.\n\n" +
      lines;
    const raw = await runClaude(prompt);
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return;
    let map: Record<string, unknown>;
    try { map = JSON.parse(match[0]); } catch { return; }
    for (const item of missing) {
      const emoji = firstEmoji(String(map[String(item.id)] ?? ""));
      if (emoji) patchGroceryItem(item.id, { emoji });
    }
  } finally {
    running = false;
  }
}
