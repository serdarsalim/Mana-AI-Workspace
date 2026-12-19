#!/usr/bin/env node
// Runs the Publisher MCP tools against the DEV cockpit (Mana:dev must be up).
//   node mcp/scripts/publisher-live-check.mjs [http://127.0.0.1:7417]
// Loopback only, so it can never write a draft into production. Creates one
// draft in dev-data, edits it, asks for an image (dev mode has no ChatGPT, so
// the expected answer is a clear failure, not silence), reads it back, and
// discards it again through the cockpit.
import { callPublisherTool } from "../src/publisher-tools.js";

const base = (process.argv[2] || "http://127.0.0.1:7417").replace(/\/$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
  console.error(`Refusing ${base}: this check writes a draft, so it only runs against the dev cockpit on loopback.`);
  process.exit(2);
}

async function cockpit(method, pathname, body) {
  const opts = { method, headers: { "content-type": "application/json" } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const r = await fetch(`${base}${pathname}`, opts);
  const text = await r.text();
  if (!r.ok) throw new Error(`cockpit ${method} ${pathname} → ${r.status}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return text; }
}

const must = (cond, msg) => { if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); } console.log(`ok   ${msg}`); };

const { topics } = await callPublisherTool("publisher_list_topics", {}, cockpit);
must(topics.length > 0 && topics.every((t) => Number.isFinite(t.id) && t.name), `list_topics: ${topics.map((t) => t.name).join(", ")}`);

const topic = topics.find((t) => /voice/i.test(t.name)) ?? topics[0];
const created = await callPublisherTool("publisher_create_draft", {
  topic: topic.name, title: "MCP live check", text: "MCP live check hook\n\nA short body so the checks have something to say.", firstComment: "https://example.com",
}, cockpit);
const id = created.draft.id;
must(created.draft.status === "draft" && created.draft.topic === topic.name && created.draft.title === "MCP live check", `create_draft: #${id} in ${topic.name}, status draft`);
must(created.draft.firstComment === "https://example.com", "create_draft: first comment saved");

try {
  const upd = await callPublisherTool("publisher_update_draft", { id, text: "MCP live check, edited\n\nStill short." }, cockpit);
  must(upd.draft.text.startsWith("MCP live check, edited"), "update_draft: text changed");

  const got = await callPublisherTool("publisher_get_draft", { id }, cockpit);
  must(Array.isArray(got.blockers) && typeof got.image?.attached === "boolean", `get_draft: blockers [${got.blockers.join("; ")}], image attached ${got.image.attached}`);

  const t0 = Date.now();
  const img = await callPublisherTool("publisher_generate_image", { draftId: id }, cockpit, { pollMs: 1000, waitMs: 60_000 });
  must(img.ok === true || (img.ok === false && typeof img.error === "string" && img.error.length > 0),
    `generate_image: ${img.ok ? `image ${img.image.url}` : `failed with "${img.error}"`} after ${Math.round((Date.now() - t0) / 1000)}s`);
  const after = await callPublisherTool("publisher_get_draft", { id }, cockpit);
  must(after.status === "draft", "draft is still a draft (nothing posted or scheduled)");
} finally {
  await cockpit("PATCH", `/api/publisher/drafts/${id}`, { action: "discard" });
  console.log(`cleanup: #${id} discarded`);
}
