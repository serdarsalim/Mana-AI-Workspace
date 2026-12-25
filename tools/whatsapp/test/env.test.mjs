import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readEnvFile, settings, HOME_DIR } from "../lib/env.mjs";

test("readEnvFile: KEY=value lines, comments, quotes, export, CRLF", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-env-"));
  try {
    const file = join(dir, "env");
    writeFileSync(file, [
      "# a comment", "", "TELEGRAM_BOT_TOKEN=123:abc-DEF", "TELEGRAM_CHAT_ID = \"42\"", "export WA_MODEL='claude-opus-5-6'",
      "WA_POLL_SECONDS=60\r", "lower_case=ignored", "NO_EQUALS", "WA_EMPTY=", "WA_HASH=a#b", "  WA_SPACED=  x y  ",
    ].join("\n"));
    assert.deepEqual(readEnvFile(file), {
      TELEGRAM_BOT_TOKEN: "123:abc-DEF", TELEGRAM_CHAT_ID: "42", WA_MODEL: "claude-opus-5-6", WA_POLL_SECONDS: "60", WA_EMPTY: "", WA_HASH: "a#b", WA_SPACED: "x y",
    });
    assert.deepEqual(readEnvFile(join(dir, "missing")), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: defaults", () => {
  const s = settings({}, {});
  assert.equal(s.port, 8846);
  assert.equal(s.pollMs, 90_000, "fixture runs only");
  assert.equal(s.quietMs, 15 * 60_000);
  assert.equal(s.capUsd, 0.6);
  assert.equal(s.model, "claude-opus-5-6");
  assert.equal(s.mcpConfig, "");
  assert.equal(s.userAgent, "", "empty: lib/chrome.mjs builds one from the installed Chrome");
  assert.equal(s.googleKey, join(HOME_DIR, "google-service-account.json"));
  assert.equal(s.chrome, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  assert.ok(s.claudeBin.endsWith("claude"));
  assert.deepEqual([s.telegramToken, s.telegramChat], ["", ""]);
  assert.equal(s.approvalBotToken, "", "no approval bot: the draft message has links only");
  assert.equal(s.cockpitUrl, "https://mana.example.com");
  assert.equal(s.draftTtlMs, 24 * 60 * 60_000);
  assert.equal(s.cockpitSecret, "", "no cockpit door: every approval needs the draft's key");
  assert.equal(s.notesCapUsd, 1.2, "a chat with notes on may spend more on its triage");
  assert.equal(s.cockpitApi, "http://127.0.0.1:7317", "week tasks and notes: the cockpit on this machine");
});

test("settings: where week tasks and notes go, on this machine only", () => {
  assert.equal(settings({}, { WA_COCKPIT_API: "http://127.0.0.1:7417/" }).cockpitApi, "http://127.0.0.1:7417");
  assert.equal(settings({}, { WA_COCKPIT_API: "http://localhost:7317" }).cockpitApi, "http://localhost:7317");
  // The secret goes with every call: another host, https or a path falls back to the default.
  for (const v of ["https://mana.example.com", "http://10.0.0.2:7317", "http://127.0.0.1.example.com", "http://127.0.0.1:7317/api", "127.0.0.1:7317"]) {
    assert.equal(settings({}, { WA_COCKPIT_API: v }).cockpitApi, "http://127.0.0.1:7317", v);
  }
  assert.equal(settings({}, { WA_NOTES_CAP_USD: "2" }).notesCapUsd, 2);
  assert.equal(settings({}, { WA_NOTES_CAP_USD: "0" }).notesCapUsd, 0.05);
});

test("settings: the sending ones, held to their ranges", () => {
  const s = settings({ WA_APPROVAL_BOT_TOKEN: "9:xyz", WA_COCKPIT_SECRET: "s".repeat(32) }, { WA_COCKPIT_URL: "https://cockpit.example.test//", WA_DRAFT_TTL_HOURS: "2" });
  assert.equal(s.approvalBotToken, "9:xyz");
  assert.equal(s.cockpitSecret, "s".repeat(32));
  assert.equal(s.cockpitUrl, "https://cockpit.example.test", "no trailing slash, so the links have one");
  assert.equal(s.draftTtlMs, 2 * 60 * 60_000);
  assert.equal(settings({}, { WA_DRAFT_TTL_HOURS: "0" }).draftTtlMs, 60 * 60_000, "at least an hour");
  assert.equal(settings({}, { WA_DRAFT_TTL_HOURS: "1000" }).draftTtlMs, 168 * 60 * 60_000, "at most a week");
  assert.equal(settings({}, { WA_DRAFT_TTL_HOURS: "soon" }).draftTtlMs, 24 * 60 * 60_000);
  assert.equal(settings({}, { WA_COCKPIT_URL: "mana.example.com" }).cockpitUrl, "https://mana.example.com", "not an address: the default");
  assert.equal(settings({}, { WA_COCKPIT_URL: "http://127.0.0.1:7417" }).cockpitUrl, "http://127.0.0.1:7417");
});

test("settings: the environment wins over the file, and an empty value counts as unset", () => {
  const s = settings({ WA_MODEL: "env-model", TELEGRAM_CHAT_ID: " ", WA_CLAUDE_BIN: "/x/claude" }, { WA_MODEL: "file-model", TELEGRAM_CHAT_ID: "42", WA_MCP_CONFIG: "~/.mana/whatsapp/mcp.json" });
  assert.equal(s.model, "env-model");
  assert.equal(s.telegramChat, "42");
  assert.equal(s.claudeBin, "/x/claude");
  assert.equal(s.mcpConfig, join(homedir(), ".mana/whatsapp/mcp.json"), "~/ is expanded");
});

test("settings: numbers that don't parse fall back, numbers out of range are held to it", () => {
  const s = settings({}, { WA_POLL_SECONDS: "abc", WA_QUIET_MINUTES: "0", WA_TRIAGE_CAP_USD: "0.01", WA_PORT: "99999" });
  assert.equal(s.pollMs, 90_000);
  assert.equal(s.quietMs, 0);
  assert.equal(s.capUsd, 0.05);
  assert.equal(s.port, 8846);
  const t = settings({}, { WA_POLL_SECONDS: "5", WA_PORT: "8850", WA_QUIET_MINUTES: "2.5" });
  assert.equal(t.pollMs, 15_000, "no poll faster than every 15 seconds");
  assert.equal(t.port, 8850);
  assert.equal(t.quietMs, 150_000);
});

test("settings: voice notes", () => {
  const s = settings({}, {});
  assert.equal(s.voice, true);
  assert.match(s.whisperBin, /(^|\/)whisper-cli$/);
  assert.equal(s.whisperModel, fileURLToPath(new URL("../../whisper/models/ggml-large-v3-turbo-q5_0.bin", import.meta.url)), "the repo's tools/whisper/models");
  assert.match(s.whisperDetectModel, /tools\/whisper\/models\/ggml-small-q5_1\.bin$/);
  assert.equal(s.voiceLanguage, "auto");
  assert.equal(s.voiceTimeoutMs, 15 * 60_000);
  assert.equal(s.voiceWaitMs, 20 * 60_000);
  const t = settings({ WA_VOICE: "0" }, { WA_WHISPER_BIN: "/opt/x/whisper-cli", WA_WHISPER_MODEL: "~/m.bin", WA_VOICE_LANGUAGE: "tr", WA_VOICE_TIMEOUT_MINUTES: "0", WA_VOICE_WAIT_MINUTES: "45" });
  assert.equal(t.voice, false);
  assert.equal(t.whisperBin, "/opt/x/whisper-cli");
  assert.equal(t.whisperModel, join(homedir(), "m.bin"));
  assert.equal(t.voiceLanguage, "tr");
  assert.equal(t.voiceTimeoutMs, 60_000, "at least a minute");
  assert.equal(t.voiceWaitMs, 45 * 60_000);
  for (const off of ["off", "false", "no", "OFF"]) assert.equal(settings({ WA_VOICE: off }, {}).voice, false, off);
  assert.equal(settings({ WA_VOICE: "1" }, {}).voice, true);
});

test("settings: a chat's Replies cap a Claude call at $0.25 and know Alex by his name", () => {
  const s = settings({}, {});
  assert.deepEqual([s.replyCapUsd, s.myNames], [0.25, ["Alex"]]);
  const t = settings({ WA_REPLY_CAP_USD: "0.01", WA_MY_NAMES: " Alex , Morgan,," }, {});
  assert.deepEqual([t.replyCapUsd, t.myNames], [0.05, ["Alex", "Morgan"]], "at least 5 cents");
});

test("settings: listening has no off switch", () => {
  assert.equal("listen" in settings({ WA_LISTEN: "0" }, {}), false, "WA_LISTEN is gone: listening is the only way a chat gets read");
});
