// node --test mcp/src/publisher-tools.test.js
// The Publisher MCP tools against a fake cockpit: what they send, and that
// nothing they send can post or schedule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { callPublisherTool, publisherTools, resolveTopic } from "./publisher-tools.js";

const TOPICS = [
  { id: 3, name: "Muslim builder", language: "en", posts_per_week: 2, image_style: "photo", enabled: 1 },
  { id: 5, name: "Voice agents", language: "en", posts_per_week: 3, image_style: null, enabled: 0 },
];

function fakeCockpit({ imageOutcome = "ok", status = "draft" } = {}) {
  const calls = [];
  const draft = { id: 34, topicId: 5, topic: "Voice agents", title: null, status, text: "Hook\n\nBody", firstComment: null, blockers: [],
    image: { attached: false, url: null, generating: false, error: null } };
  let polls = 0;
  const cockpit = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === "GET" && path === "/api/publisher") return { verticals: TOPICS, drafts: [] };
    if (method === "POST" && path === "/api/publisher/draft") return { id: 34 };
    if (method === "GET" && path === "/api/publisher/drafts/34") {
      if (draft.image.generating && ++polls >= 2) {
        draft.image.generating = false;
        if (imageOutcome === "ok") draft.image = { attached: true, url: "/api/uploads/x.webp", generating: false, error: null };
        else draft.image.error = "Mana's ChatGPT sign-in has expired, so no image was made.";
      }
      return structuredClone(draft);
    }
    if (method === "PATCH" && path === "/api/publisher/drafts/34") {
      if (body.action === "gen-image") { draft.image.generating = true; return { started: true }; }
      if ("body" in body) draft.text = body.body;
      return { ok: true };
    }
    throw new Error(`cockpit ${method} ${path} → 404: not found`);
  };
  return { cockpit, calls };
}

const fast = { pollMs: 1, waitMs: 1000 };
const POSTING_ACTIONS = ["publish", "approve", "schedule", "ready", "mark-posted", "unschedule", "reopen", "unpost", "discard"];

test("five tools, none of them about posting", () => {
  assert.deepEqual(publisherTools.map((t) => t.name).sort(),
    ["publisher_create_draft", "publisher_generate_image", "publisher_get_draft", "publisher_list_topics", "publisher_update_draft"]);
});

test("topics: id, name, target, paused", async () => {
  const { cockpit } = fakeCockpit();
  const r = await callPublisherTool("publisher_list_topics", {}, cockpit);
  assert.deepEqual(r.topics[1], { id: 5, name: "Voice agents", language: "en", postsPerWeek: 3, imageStyle: null, paused: true });
});

test("topic by id, exact name, or unique prefix", () => {
  assert.equal(resolveTopic(TOPICS, 5).id, 5);
  assert.equal(resolveTopic(TOPICS, "5").id, 5);
  assert.equal(resolveTopic(TOPICS, "voice agents").id, 5);
  assert.equal(resolveTopic(TOPICS, "Mus").id, 3);
  assert.throws(() => resolveTopic(TOPICS, "Cooking"), /No Publisher topic matches/);
  assert.throws(() => resolveTopic(TOPICS, 9), /No Publisher topic with id 9/);
});

test("create sends the editor's first save and nothing else", async () => {
  const { cockpit, calls } = fakeCockpit();
  const r = await callPublisherTool("publisher_create_draft",
    { topic: "Voice agents", title: "Why I turned off Claude's memory", text: "  Hook\n\nBody  ", firstComment: "https://x.y" }, cockpit);
  assert.equal(r.created, true);
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.path, "/api/publisher/draft");
  assert.deepEqual(post.body, { verticalId: 5, body: "Hook\n\nBody", source_note: "Why I turned off Claude's memory", pillar: "story",
    proof_ids: [], hooks: [], first_comment: "https://x.y", questions: [] });
  assert.ok(!calls.some((c) => c.body && "action" in c.body));
});

test("update sends only the fields given, never an action", async () => {
  const { cockpit, calls } = fakeCockpit();
  const r = await callPublisherTool("publisher_update_draft", { id: 34, text: "New hook\n\nNew body", firstComment: "" }, cockpit);
  assert.deepEqual(r.updated, ["body", "first_comment"]);
  const patch = calls.find((c) => c.method === "PATCH");
  assert.deepEqual(patch.body, { body: "New hook\n\nNew body", first_comment: "" });
  await assert.rejects(callPublisherTool("publisher_update_draft", { id: 34 }, cockpit), /Nothing to change/);
});

test("a post that's out or going out can't be changed or re-imaged", async () => {
  for (const status of ["posted", "posting", "discarded"]) {
    const { cockpit, calls } = fakeCockpit({ status });
    await assert.rejects(callPublisherTool("publisher_update_draft", { id: 34, text: "x" }, cockpit), new RegExp(`is ${status}`));
    await assert.rejects(callPublisherTool("publisher_generate_image", { draftId: 34 }, cockpit, fast), new RegExp(`is ${status}`));
    assert.ok(!calls.some((c) => c.method === "PATCH"));
  }
});

test("generate image waits for the result", async () => {
  const { cockpit, calls } = fakeCockpit();
  const r = await callPublisherTool("publisher_generate_image", { draftId: 34, style: "diagram", direction: "a funnel" }, cockpit, fast);
  assert.equal(r.ok, true);
  assert.equal(r.image.url, "/api/uploads/x.webp");
  assert.deepEqual(calls.find((c) => c.method === "PATCH").body, { action: "gen-image", style: "diagram", direction: "a funnel" });
});

test("generate image returns the failure in words", async () => {
  const { cockpit } = fakeCockpit({ imageOutcome: "fail" });
  const r = await callPublisherTool("publisher_generate_image", { draftId: 34 }, cockpit, fast);
  assert.equal(r.ok, false);
  assert.match(r.error, /sign-in has expired/);
});

test("no tool ever sends a posting action", async () => {
  const { cockpit, calls } = fakeCockpit();
  await callPublisherTool("publisher_create_draft", { topic: 5, text: "Hook" }, cockpit);
  await callPublisherTool("publisher_update_draft", { id: 34, text: "Hook 2", title: "t" }, cockpit);
  await callPublisherTool("publisher_generate_image", { draftId: 34 }, cockpit, fast);
  await callPublisherTool("publisher_get_draft", { id: 34 }, cockpit);
  for (const c of calls) assert.ok(!POSTING_ACTIONS.includes(c.body?.action), `${c.method} ${c.path} sent ${c.body?.action}`);
});
