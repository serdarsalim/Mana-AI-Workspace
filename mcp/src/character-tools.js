// Character tools for the memory MCP server (mcp/src/server.js). Copy this
// file next to server.js; INTEGRATION.md has the three lines that wire it in.
//
// Like the goals tools, these proxy to the cockpit over HTTP (the cockpit is
// the single writer). The self-description is readable here and writable
// nowhere: if he thinks it's wrong about itself, he tells it in conversation.

export const characterTools = [
  {
    name: "character_context",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "The continuous character's memory of itself for the message being answered: its values, the self-description it wrote, points it already raised with him that bear on this (and how each went, so it doesn't repeat itself), relevant memories of its own past, and Mana's context about him. Call before answering as the character. Recalling reinforces those memories; pass peek: true to look without reinforcing.",
    inputSchema: {
      type: "object",
      required: ["message"],
      properties: {
        message: { type: "string", minLength: 1, maxLength: 16000, description: "The message being answered." },
        recent: { type: "array", items: { type: "string" }, maxItems: 6, description: "Optional. The last few turns, for short follow-ups." },
        budgetTokens: { type: "number", minimum: 300, maximum: 12000, default: 1800, description: "Size of the whole block in tokens." },
        peek: { type: "boolean", description: "Look without reinforcing (inspection, debugging)." }
      },
      additionalProperties: false
    }
  },
  {
    name: "character_record",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Add a conversation to the character's self-memory. Pass the conversation id and its turns, and the character writes its own episodes from them (safe to call again as the conversation grows: already-read turns are skipped). Or pass episodes already written in its first person: kind said (a point it made: include point and how it landed), exchange, correction (where it was wrong), shift (it changed its mind) or noticed (about its own behaviour), with importance 1-10.",
    inputSchema: {
      type: "object",
      properties: {
        conversation: { type: "string", minLength: 1, maxLength: 200, description: "Stable id of the conversation, e.g. cockpit:thread:42." },
        at: { type: "string", description: "Optional ISO time it happened. Defaults to now." },
        turns: {
          type: "array",
          maxItems: 400,
          items: { type: "object", required: ["role", "text"], properties: { role: { type: "string", enum: ["user", "assistant"] }, text: { type: "string" } }, additionalProperties: false }
        },
        episodes: {
          type: "array",
          maxItems: 40,
          items: {
            type: "object",
            required: ["kind", "text"],
            properties: {
              kind: { type: "string", enum: ["said", "exchange", "correction", "shift", "noticed"] },
              text: { type: "string", minLength: 8, maxLength: 2000, description: "The gist, first person." },
              detail: { type: "string", maxLength: 4000, description: "Optional detail; fades first." },
              importance: { type: "number", minimum: 1, maximum: 10 },
              point: { type: "string", maxLength: 500, description: "said: the point itself, one sentence." },
              pointId: { type: "string", description: "Optional ledger id when it repeats a known point, when he brought that point up himself (kind exchange), or when it changed its mind about it (kind shift)." },
              landed: { type: "string", enum: ["landed", "missed", "pushed_back", "unknown"] }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "character_consolidate",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description: "Run the character's sleep now (it also runs nightly): revise memories recalled since last time, turn the ledger of raised points into lessons, reflect on new episodes, rewrite the self-description if the record changed, and let weak memories fade. Returns the report. dryRun plans and reports without changing anything.",
    inputSchema: {
      type: "object",
      properties: {
        dryRun: { type: "boolean" },
        force: { type: "boolean", description: "Reflect even if the new episodes are below the usual importance threshold." }
      },
      additionalProperties: false
    }
  },
  {
    name: "character_self",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Read the character's self-description (written by itself; no tool can change it) and its memory stats. Optionally its earlier versions, the ledger of points it raised with him and how each went, and its active reflections.",
    inputSchema: {
      type: "object",
      properties: {
        history: { type: "boolean" },
        points: { type: "boolean" },
        reflections: { type: "boolean" }
      },
      additionalProperties: false
    }
  }
];

const NAMES = new Set(characterTools.map(t => t.name));

export function isCharacterTool(name) {
  return NAMES.has(name);
}

const flag = (on, key) => (on ? `${key}=1` : "");
const qs = (...parts) => { const q = parts.filter(Boolean).join("&"); return q ? `?${q}` : ""; };

/** cockpitFetch(method, pathname, body) is server.js's own helper. */
export async function callCharacterTool(name, args = {}, cockpitFetch) {
  switch (name) {
    case "character_context":
      return cockpitFetch("POST", "/api/character/context", { message: args.message, recent: args.recent, budgetTokens: args.budgetTokens, peek: args.peek === true });
    case "character_record":
      return cockpitFetch("POST", "/api/character/record", { conversation: args.conversation, at: args.at, turns: args.turns, episodes: args.episodes });
    case "character_consolidate":
      return cockpitFetch("POST", `/api/character/consolidate${qs(flag(args.dryRun, "dryRun"), flag(args.force, "force"))}`, {});
    case "character_self":
      return cockpitFetch("GET", `/api/character/self${qs(flag(args.history, "history"), flag(args.points, "points"), flag(args.reflections, "reflections"))}`);
    default:
      throw new Error(`Unknown character tool: ${name}`);
  }
}
