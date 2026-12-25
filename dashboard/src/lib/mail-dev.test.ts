// Run: pnpm test (from dashboard/)
// Dev mode (MANA_ENV=dev) reads no mail. The tunnel up.sh opens puts the server's n8n on this machine, where dev may
// connect, so here everything is set up and answering, and nothing may be asked.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

// Dev mode is decided when the module loads, so the env comes first.
const sandbox = mkdtempSync(path.join(tmpdir(), "mail-dev-test-"));
process.env.MANA_ENV = "dev";
process.env.MANA_DATA_ROOT = sandbox;
for (const name of ["MANA_VAULT_ROOT", "MANA_DB_PATH", "MANA_UPLOAD_DIR", "MANA_PRIVATE_BOOKS_DIR", "MANA_OPENAI_AUTH_PATH", "MANA_PROPOSAL_DIR", "MANA_DASHBOARD_ROOT", "MANA_CODE_ROOT"]) delete process.env[name];

let asked = 0;
const n8n = http.createServer((_req, res) => { asked++; res.end(JSON.stringify({ ok: true, address: "alex@example.com", messages: [], message: {} })); });
await new Promise<void>((r) => n8n.listen(0, "127.0.0.1", r));
const file = path.join(sandbox, "mail.env");
writeFileSync(file, `MANA_MAIL_URL=http://127.0.0.1:${(n8n.address() as AddressInfo).port}/webhook/mana-mail\nMANA_MAIL_KEY=k\n`);
process.env.MANA_MAIL_ENV = file;

try {
  const { DEV } = await import("./dev-mode");
  const { answerMail } = await import("./mail");
  const off = { error: "dev mode: mail is off (MANA_ENV=dev)" };
  assert.equal(DEV, true);
  for (const path of ["/api/mail/search", "/api/mail/read", "/api/mail/thread"]) {
    assert.deepEqual(await answerMail({ owner: true, method: "POST", path, body: async () => ({ mailbox: "work", id: "18f0a1" }) }), { status: 503, data: off }, path);
  }
  assert.deepEqual(await answerMail({ owner: true, method: "GET", path: "/api/mail/check", body: async () => ({}) }), {
    status: 200, data: { mailboxes: ["work", "personal"].map((mailbox) => ({ mailbox, address: null, matches: null, ...off })) },
  });
  assert.equal(asked, 0);
} finally {
  n8n.closeAllConnections();
  n8n.close();
  rmSync(sandbox, { recursive: true, force: true });
}
console.log("mail in dev: ok");
