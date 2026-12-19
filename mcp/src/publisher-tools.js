// Publisher tools for the memory MCP server (mcp/src/server.js).
//
// Agents write LinkedIn drafts and make their images here instead of clicking
// through the cockpit (2026-11-21: an agent drove Publisher in Chrome, pressed
// Make image twice and saw nothing). Like the goals and character tools, these
// proxy to the cockpit over HTTP: the cockpit is the single writer, runs the
// same image path as the editor's Make image, and applies the same checks.
//
// Nothing here posts or schedules. Posting stays a human action in the
// cockpit, so these tools only ever send draft fields and the gen-image
// action, and refuse posts that are out or going out.

const IMAGE_STYLES = ["auto", "animation", "photo", "illustration", "diagram", "text-card"];
const EDITABLE = new Set(["draft", "approved"]);
const IMAGE_WAIT_MS = 120_000;
const POLL_MS = 3_000;

export const publisherTools = [
  {
    name: "publisher_list_topics",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Publisher (Mana's LinkedIn tool) topics: id, name, language, posts-per-week target, default image style, and whether the topic is paused. Use the id or the name as `topic` in publisher_create_draft.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "publisher_create_draft",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Create a LinkedIn draft in Publisher, exactly like the editor's first save of a post he typed himself: status draft, format Story. It never posts and never schedules; the owner posts from the cockpit. Returns the new draft with its checks (blockers).",
    inputSchema: {
      type: "object",
      required: ["topic", "text"],
      properties: {
        topic: { type: ["string", "number"], description: "Topic id, or its name (case-insensitive; a unique prefix works)." },
        title: { type: "string", maxLength: 300, description: "What the post is about (the editor's \"What's it about?\" line). Not posted." },
        text: { type: "string", minLength: 1, maxLength: 3000, description: "The post as it would go out. Hook on the first line." },
        firstComment: { type: "string", maxLength: 1250, description: "Optional first comment; links go here, not in the post." }
      },
      additionalProperties: false
    }
  },
  {
    name: "publisher_update_draft",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Change a Publisher draft's text, title or first comment. Only drafts that haven't gone out (draft or ready). Never posts or schedules. Pass an empty firstComment to clear it.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "number" },
        text: { type: "string", minLength: 1, maxLength: 3000 },
        title: { type: "string", maxLength: 300 },
        firstComment: { type: "string", maxLength: 1250 }
      },
      additionalProperties: false
    }
  },
  {
    name: "publisher_generate_image",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "Make the image for a Publisher draft: the same path as the editor's Make image (ChatGPT image generation from the saved post text, 4:5), attached to the draft and kept in the media library under Generated. Waits for it (usually 30 to 40 seconds, up to 2 minutes) and returns whether it worked, with the reason when it didn't. Replaces any image already on the draft.",
    inputSchema: {
      type: "object",
      required: ["draftId"],
      properties: {
        draftId: { type: "number" },
        style: { type: "string", enum: IMAGE_STYLES, description: "Optional. Defaults to the topic's style; auto lets Mana pick." },
        direction: { type: "string", maxLength: 500, description: "Optional. What the image should show." }
      },
      additionalProperties: false
    }
  },
  {
    name: "publisher_get_draft",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "One Publisher draft: topic, title, status, text, first comment, the checks that would block posting (blockers, empty when it could go out), and its image (attached, generating, last error).",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "number" } },
      additionalProperties: false
    }
  }
];

export function isPublisherTool(name) {
  return publisherTools.some((t) => t.name === name);
}

function topicOut(v) {
  return { id: v.id, name: v.name, language: v.language ?? null, postsPerWeek: v.posts_per_week ?? null, imageStyle: v.image_style || null, paused: v.enabled === 0 };
}

async function listTopics(cockpit) {
  const data = await cockpit("GET", "/api/publisher");
  return (data.verticals || []).map(topicOut);
}

/** A topic by id or name: exact (case-insensitive) first, then a unique prefix. */
export function resolveTopic(topics, ref) {
  const asNum = typeof ref === "number" ? ref : /^\d+$/.test(String(ref).trim()) ? Number(ref) : null;
  if (asNum != null) {
    const t = topics.find((x) => x.id === asNum);
    if (!t) throw new Error(`No Publisher topic with id ${asNum}. Topics: ${topics.map((x) => `${x.id} ${x.name}`).join(", ")}`);
    return t;
  }
  const q = String(ref || "").trim().toLowerCase();
  if (!q) throw new Error("topic is required");
  const exact = topics.filter((x) => x.name.toLowerCase() === q);
  if (exact.length === 1) return exact[0];
  const prefix = topics.filter((x) => x.name.toLowerCase().startsWith(q));
  if (prefix.length === 1) return prefix[0];
  throw new Error(`${prefix.length ? "More than one" : "No"} Publisher topic matches "${ref}". Topics: ${topics.map((x) => `${x.id} ${x.name}`).join(", ")}`);
}

const getDraft = (cockpit, id) => cockpit("GET", `/api/publisher/drafts/${Number(id)}`);

async function editableDraft(cockpit, id) {
  const d = await getDraft(cockpit, id);
  if (!EDITABLE.has(d.status)) {
    throw new Error(`Draft ${d.id} is ${d.status}; only drafts that haven't gone out can be changed here.`);
  }
  return d;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function callPublisherTool(name, args, cockpit, opts = {}) {
  const a = args || {};
  const waitMs = opts.waitMs ?? IMAGE_WAIT_MS;
  const pollMs = opts.pollMs ?? POLL_MS;
  switch (name) {
    case "publisher_list_topics":
      return { topics: await listTopics(cockpit) };

    case "publisher_create_draft": {
      const text = String(a.text || "").trim();
      if (!text) throw new Error("text is required");
      const topic = resolveTopic(await listTopics(cockpit), a.topic);
      // The same body the editor sends on a new post's first save.
      const { id } = await cockpit("POST", "/api/publisher/draft", {
        verticalId: topic.id,
        body: text,
        source_note: String(a.title || "").trim() || null,
        pillar: "story",
        proof_ids: [],
        hooks: [],
        first_comment: String(a.firstComment || "").trim(),
        questions: [],
      });
      if (!Number.isFinite(Number(id))) throw new Error("The cockpit didn't return the new draft's id.");
      return { created: true, draft: await getDraft(cockpit, id) };
    }

    case "publisher_update_draft": {
      const id = Number(a.id);
      await editableDraft(cockpit, id);
      const fields = {};
      if (typeof a.text === "string") {
        if (!a.text.trim()) throw new Error("text can't be empty");
        fields.body = a.text;
      }
      if (typeof a.title === "string") fields.source_note = a.title.trim() || null;
      if (typeof a.firstComment === "string") fields.first_comment = a.firstComment.trim();
      if (!Object.keys(fields).length) throw new Error("Nothing to change: pass text, title or firstComment.");
      await cockpit("PATCH", `/api/publisher/drafts/${id}`, fields);
      return { updated: Object.keys(fields), draft: await getDraft(cockpit, id) };
    }

    case "publisher_generate_image": {
      const id = Number(a.draftId);
      await editableDraft(cockpit, id);
      const body = { action: "gen-image" };
      if (a.style) {
        if (!IMAGE_STYLES.includes(a.style)) throw new Error(`style must be one of ${IMAGE_STYLES.join(", ")}`);
        body.style = a.style;
      }
      if (a.direction) body.direction = String(a.direction).slice(0, 500);
      let alreadyRunning = false;
      try {
        await cockpit("PATCH", `/api/publisher/drafts/${id}`, body);
      } catch (e) {
        // 409: one is already on the way for this post; wait for that one.
        if (!/→ 409/.test(String(e?.message))) throw e;
        alreadyRunning = true;
      }
      const started = Date.now();
      for (;;) {
        await sleep(pollMs);
        const d = await getDraft(cockpit, id);
        if (!d.image.generating) {
          if (d.image.error) return { ok: false, draftId: id, error: d.image.error, image: d.image };
          if (d.image.attached) return { ok: true, draftId: id, alreadyRunning, image: d.image };
          return { ok: false, draftId: id, error: "The image job ended without an image or an error (the cockpit may have restarted). Try again.", image: d.image };
        }
        if (Date.now() - started > waitMs) {
          return { ok: false, pending: true, draftId: id, note: "Still generating. Check with publisher_get_draft in a minute." };
        }
      }
    }

    case "publisher_get_draft":
      return await getDraft(cockpit, Number(a.id));

    default:
      throw new Error(`Unknown publisher tool: ${name}`);
  }
}
