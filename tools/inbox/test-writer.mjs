// Throwaway end-to-end test of the writer path (not wired into launchd).
// Exercises runWriter directly against a real repo with a safe, obvious test
// task: it creates a branch + new file, never touches main. Delete the branch
// after reviewing. Run: node tools/inbox/test-writer.mjs
import os from "node:os";
import path from "node:path";
import { runWriter } from "./dispatch.mjs";

const repo = path.join(os.homedir(), "my-portfolio", "educationstate-search");
const msg = {
  id: 990001,
  from_agent: "educationstate.ie",
  to_agent: "educationstate-search",
  subject: "task: add MANA-WRITER-TEST.md describing the caching fix to mirror",
  body: "Create a new file MANA-WRITER-TEST.md at the repo root. In 2-3 sentences, note that this repo should mirror educationstate.ie's Vercel fluid-compute caching fix (the active-CPU issue). This is a dispatcher smoke test — keep it short, touch nothing else.",
  created_at: Math.floor(Date.now() / 1000),
  read_at: null,
};

console.log("running writer against", repo);
const r = await runWriter(msg.to_agent, repo, msg);
console.log("RESULT:", JSON.stringify(r, null, 2));
