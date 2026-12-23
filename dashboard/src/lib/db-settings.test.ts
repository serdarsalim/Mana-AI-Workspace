// The settings list every signed-in browser reads never carries a key to something else.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "mana-settings-"));
process.env.MANA_DB_PATH = join(dir, "mana.db");
try {
  const { allSettings, getSetting, setSetting } = await import("./db");
  const secret = ["publisher.li_client_secret", "publisher.li_access_token", "publisher.webhook_url"];
  const shown = ["cockpit.mentor_model", "publisher.li_headline", "publisher.li_expires_at", "publisher.li_name", "cockpit.tools_grid"];
  for (const k of [...secret, ...shown]) setSetting(k, `value of ${k}`);
  const all = allSettings();
  for (const k of secret) {
    assert.equal(k in all, false, `${k} stays on the server`);
    assert.equal(getSetting(k), `value of ${k}`, "the server still reads it by name");
  }
  for (const k of shown) assert.equal(all[k], `value of ${k}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("Settings: secrets stay out of the list browsers read.");
