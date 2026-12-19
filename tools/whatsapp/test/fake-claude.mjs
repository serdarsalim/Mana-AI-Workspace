// Stands in for the claude CLI in tests. FAKE_CLAUDE_MODE picks what it does; FAKE_CLAUDE_DUMP gets its
// arguments, its working folder and whether CLAUDECODE reached it. fakeClaude() makes an executable
// wrapper, as the watcher spawns a binary.
import { writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ANSWER = {
  items: [
    { kind: "issue", problem: "Onay WhatsApp'tan gitmemiş, e-posta gitmiş", business: "ES", who: "Elif", link: "https://app.hubspot.com/contacts/00000000/record/0-1/10000000001", steps: "1. Acme loglarında bu kişiye giden WhatsApp onayını bul\n2. Şablonun onaylı olduğunu kontrol et" },
    { kind: "skip", who: "Ahmet", reason: "teşekkür" },
  ],
};

export function fakeClaude(dir) {
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(import.meta.url)}" "$@"\n`);
  chmodSync(bin, 0o755);
  return bin;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.env.FAKE_CLAUDE_MODE || "ok";
  if (process.env.FAKE_CLAUDE_DUMP) writeFileSync(process.env.FAKE_CLAUDE_DUMP, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), claudecode: process.env.CLAUDECODE ?? null }));
  const envelope = (o) => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 1200, num_turns: 1, total_cost_usd: 0.0123, ...o }));
  if (mode === "ok") envelope({ result: `Here is the triage:\n${process.env.FAKE_CLAUDE_ANSWER || JSON.stringify(ANSWER)}` });
  else if (mode === "budget") { envelope({ subtype: "error_max_budget_usd", is_error: true, result: "", total_cost_usd: 0.61 }); process.exitCode = 1; }
  else if (mode === "error") { envelope({ is_error: true, result: "Invalid API key · Please run /login" }); process.exitCode = 1; }
  else if (mode === "crash") { process.stderr.write("boom: something broke\n"); process.exitCode = 3; }
  else if (mode === "slow") setTimeout(() => envelope({ result: "{}" }), 10_000);
}
