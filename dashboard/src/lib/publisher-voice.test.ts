// Run: pnpm test (from dashboard/)
// The voice profile against a stub claude CLI and a throwaway database: when
// there's a profile, when it's rebuilt, what it may hold, and what the
// writer gets. No real CLI call, never the cockpit's database.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OWNER } from "./owner";

const root = process.env.MANA_DASHBOARD_ROOT || process.cwd();
assert.ok(fs.existsSync(path.join(root, "db", "schema.sql")), "run from dashboard/ (or set MANA_DASHBOARD_ROOT)");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "publisher-voice-test-"));
const stub = path.join(tmp, "claude");
fs.writeFileSync(stub, `#!/bin/sh
dir="$(dirname "$0")"
n=$(cat "$dir/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$dir/count"
for a in "$@"; do last="$a"; done
printf '%s' "$last" > "$dir/prompt.txt"
if [ "$(cat "$dir/mode")" = "fail" ]; then echo "overloaded" >&2; exit 1; fi
cat "$dir/answer"
`, { mode: 0o755 });
process.env.MANA_CLAUDE_BIN = stub;
process.env.MANA_DASHBOARD_ROOT = root;
process.env.MANA_DB_PATH = path.join(tmp, "test.db");

const db = await import("./db");
const lib = await import("./publisher-library");
const voice = await import("./publisher-voice");
const writer = await import("./publisher-writer");
db.db.exec(fs.readFileSync(path.join(root, "..", "tools", "publisher", "schema.sql"), "utf8"));

const login = "owner@test";
const as = <T>(fn: () => T): T => db.runAsUser(login, fn);
const calls = () => Number(fs.readFileSync(path.join(tmp, "count"), "utf8").trim() || 0);
const setAnswer = (profile: Record<string, unknown>, mode = "ok") => {
  fs.writeFileSync(path.join(tmp, "answer"), JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(profile) }));
  fs.writeFileSync(path.join(tmp, "mode"), mode);
};
const profile = {
  tone: "Plain and direct, a builder talking to a peer.",
  rhythm: "Short sentences, one idea per line, blank lines between.",
  openings: ["A blunt claim about what breaks", "Answers 24/7 without a break"], // the second holds a digit: dropped
  closings: ["A specific question to the reader"],
  vocabulary: ["the pause", "builders"],
  opinions: ["Fix the pause before the voice", "We saved 40 hours a week"], // a fact dressed as a view: dropped
  never: ["Hashtag walls", "Motivational one-liners"],
};
setAnswer(profile);
fs.writeFileSync(path.join(tmp, "count"), "0");

const topic = as(() => db.createPublisherVertical({ name: "Voice agents", language: "en" }));
// A sample that also went out as a post and reached `reach` people (null: never measured).
const post = (text: string, extra: { vertical_id?: number | null; posted_on?: string; reach?: number | null } = {}) => {
  const id = as(() => lib.addSample({ body: text, vertical_id: extra.vertical_id ?? null, posted_on: extra.posted_on ?? null }))!;
  const reach = extra.reach === undefined ? 5000 : extra.reach;
  if (reach != null) as(() => {
    const d = db.createPublisherDraft({ verticalId: topic, pillar: "story", body: text, language: "en" });
    db.patchPublisherDraft(d, { status: "posted", impressions: reach });
  });
  return id;
};
const words = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");

// Posts nobody saw teach nothing: no voice from them, however many.
post(`Unseen one. ${words(30, "x")}`, { reach: null });
post(`Unseen two. ${words(30, "y")}`, { reach: 40 });
post(`Unseen three. ${words(30, "z")}`, { reach: 300 });
{
  const v = await voice.voiceFor(login, { id: topic, language: "en" });
  assert.equal(v.profile, null);
  assert.equal(v.samples.length, 0);
  assert.equal(calls(), 0);
}

// Two posts that earned reach: still no voice.
post(`The pause matters more than the voice. ${words(30, "a")}`, { posted_on: "2026-01-01" });
post(`Most automation fails after launch. ${words(30, "b")}`, { posted_on: "2026-02-01" });
{
  const v = await voice.voiceFor(login, { id: topic, language: "en" });
  assert.equal(v.profile, null);
  assert.equal(v.samples.length, 0);
  assert.equal(calls(), 0);
}

// Three or more: one build, then the cache; two full posts, not cut at 1,500 characters.
const long = post(`A long one that runs past the old cut. ${words(400, "c")}`, { vertical_id: topic, posted_on: "2026-03-01" });
{
  const v = await voice.voiceFor(login, { id: topic, language: "en" });
  assert.equal(calls(), 1);
  assert.ok(v.profile);
  assert.deepEqual(v.profile.openings, ["A blunt claim about what breaks"]);
  assert.deepEqual(v.profile.opinions, ["Fix the pause before the voice"]);
  assert.deepEqual(v.profile.never, ["Hashtag walls", "Motivational one-liners"]);
  assert.equal(v.samples.length, 2);
  assert.ok(v.samples[0]!.length > 1500, "the topic's own post comes first, in full");
  assert.ok(fs.readFileSync(path.join(tmp, "prompt.txt"), "utf8").includes("Include no facts"));
  const again = await voice.voiceFor(login, { id: topic, language: "en" });
  assert.equal(calls(), 1, "same samples: no rebuild");
  assert.deepEqual(again.profile, v.profile);
  const row = db.db.prepare(`SELECT scope, language, sample_ids FROM publisher_voice_profiles`).get() as { scope: string; language: string; sample_ids: string };
  assert.equal(row.scope, `topic:${topic}`);
  assert.equal(row.language, "en");
  assert.equal(JSON.parse(row.sample_ids)[0], long);
}

// A new sample changes the set: rebuilt. If the rebuild fails, the last profile stands in.
post(`Another post about latency. ${words(30, "d")}`, { posted_on: "2026-04-01" });
setAnswer({ ...profile, tone: "Rebuilt tone." });
assert.equal((await voice.voiceFor(login, { id: topic, language: "en" })).profile?.tone, "Rebuilt tone.");
assert.equal(calls(), 2);
post(`Yet another post. ${words(30, "e")}`, { posted_on: "2026-05-01" });
setAnswer(profile, "fail");
{
  const v = await voice.voiceFor(login, { id: topic, language: "en" });
  assert.equal(v.profile?.tone, "Rebuilt tone.");
  assert.equal(v.samples.length, 2);
}

// Ranking: a sample whose text went out as a measured post comes first, by impressions.
{
  const samples = [
    { id: 1, vertical_id: null, body: "newest", posted_on: "2026-05-01", created_at: 0 },
    { id: 2, vertical_id: topic, body: "own topic", posted_on: "2026-01-01", created_at: 0 },
    { id: 3, vertical_id: null, body: "Did well", posted_on: "2025-01-01", created_at: 0 },
    { id: 4, vertical_id: null, body: "did ok", posted_on: "2025-01-01", created_at: 0 },
  ];
  const seen = new Map([[lib.normalizeText("Did well"), 3000], [lib.normalizeText("did ok"), 800]]);
  assert.deepEqual(voice.rankSamples(samples, topic, seen).map((s) => s.id), [3, 4, 2, 1]);
}

// The writer's prompt: the profile, marked as style and not proof, then two posts in full.
{
  const p = writer.buildWriterPrompt({
    topic: { name: "t", language: "en", formality: "du" }, pillar: "take", proofs: [],
    samples: ["Post one.", "Post two."], voice: { ...profile, openings: ["A blunt claim"], opinions: ["Fix the pause first"] },
  });
  assert.ok(p.includes(`VOICE. How ${OWNER.firstName} writes, from his best posts. It describes style; it is not proof:`));
  assert.ok(p.includes("Views he holds (state them only as his opinion, never as something that happened): Fix the pause first"));
  assert.ok(p.includes("Two of his posts in full."));
  assert.ok(p.includes("--- sample 2 ---\nPost two."));
  assert.ok(!p.includes("Imitate these real posts"));
}

db.db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("publisher-voice: ok");
