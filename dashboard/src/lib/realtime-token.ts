// Mint an ephemeral OpenAI Realtime client secret for the browser.
//
// Architecture (post-pivot): GPT-realtime IS the voice advisor. No Claude
// consult bridge. The voice agent gets the full goals-advisor.md + live
// vault/ops snapshot in its instructions, plus a tool list for every ops
// verb so it can mutate the right pane directly. Voice and text are two
// independent agents on the same cockpit (Sonnet for text, GPT-realtime
// for voice), with intentionally accepted persona drift in exchange for
// low latency and reliability.

import { realtimeEndpoint, redactSecrets } from "./ai";
import { buildSystemPrompt } from "./mentor";
import { listGrocery } from "./db";
import { OWNER } from "./owner";
import type { RealtimeSession, VoiceOpName, PersonaKey } from "../types";

const REALTIME_MODEL = process.env.MANA_REALTIME_MODEL || "gpt-realtime";
const REALTIME_VOICE = process.env.MANA_REALTIME_VOICE || "sage";
// gpt-4o-transcribe will hop between languages on noisy/silent input if not
// constrained. Pin to English by default; override per-session if needed.
const REALTIME_INPUT_LANG = process.env.MANA_REALTIME_INPUT_LANG || "en";

// ── Tool schema types ──────────────────────────────────────────────────────

interface ToolParameterSchema {
  type: string;
  description?: string;
  enum?: readonly string[];
}

interface ToolParameters {
  type: "object";
  properties: Readonly<Record<string, ToolParameterSchema>>;
  required: readonly string[];
}

interface OpsTool {
  type: "function";
  name: VoiceOpName;
  description: string;
  parameters: ToolParameters;
}

// ── OpenAI Realtime mint response (subset we read) ─────────────────────────

interface RealtimeMintResponse {
  value: string;
  expires_at: number;
  session?: {
    id: string;
    model: string;
    audio?: { output?: { voice: string } };
  };
}

interface RealtimeMintError {
  error?: { message?: string };
}

class RealtimeMintHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "RealtimeMintHttpError";
    this.status = status;
  }
}

// Voice-mode preamble — slim wrapper around the persona's operating doc.
// The persona context (rules + vault snapshot + live ops state) is what
// Claude would receive on a text turn; the voice gets the same, plus tool
// definitions when relevant. The ops-mutation block only appears for
// goals-advisor (Mana doesn't have a goals tool surface yet).
function voiceWrapper(personaContext: string, persona: PersonaKey): string {
  let identity: string;
  let youAre: string;
  let identityHeader: string;
  let opsBlock: string[] = [];
  let trailingState: string[] = [];

  switch (persona) {
    case "mana":
      identity = "You are Mana, speaking through the cockpit voice surface.";
      youAre = "You ARE Mana (not a transport, not a relay). Speak in your own voice.";
      identityHeader = "── MANA IDENTITY & LIVE STATE ──";
      break;
    case "grocery-keeper":
      identity = `You are the household grocery keeper for ${OWNER.household}, speaking through the Mana cockpit voice surface.`;
      youAre = "You ARE the grocery keeper (not a transport, not a relay). Speak in your own voice.";
      identityHeader = "── GROCERY KEEPER IDENTITY & LIVE STATE ──";
      opsBlock = [
        "── MUTATING THE GROCERY LIST ──",
        "",
        `The shopping list and pantry are shared by ${OWNER.household}. You can add,`,
        "move, and remove items by calling the tools below — do it when anyone in",
        "the household asks ('add tomatoes', 'mark the rice as bought', 'we used the yogurt',",
        "'drop the onions'). Don't fire tools unprompted to tidy up.",
        "After firing a tool, give a brief spoken confirmation ('Added.',",
        "'Got it.', 'Done.') — one or two words is plenty.",
        "",
        "Item ids ([id N]) appear in the live GROCERY STATE block below. Use them",
        "for mark_bought, mark_used, and remove_grocery. If you're not sure which",
        "id matches, ask before firing — a wrong id will no-op.",
        "",
      ];
      trailingState = buildGroceryStateBlock();
      break;
    case "goals-advisor":
    default:
      identity = `You are ${OWNER.firstName}'s Goals advisor, speaking through the Mana cockpit voice surface.`;
      youAre = "You ARE the advisor (not a transport, not a relay). Speak in your own voice.";
      identityHeader = "── ADVISOR IDENTITY & LIVE STATE ──";
      opsBlock = [
        "── MUTATING THE OPS SURFACE ──",
        "",
        "You can directly add/mark/remove/change items on the right pane by calling",
        `the tools below. Do this when ${OWNER.firstName} asks for it (e.g. 'add X to the week',`,
        "'mark Y done', 'remove Z'). Don't fire tools unprompted to be helpful —",
        "the ops surface is his, you operate it on his request. After firing a tool,",
        "give a brief spoken confirmation ('Done.', 'Added.', 'Marked it.') and the",
        "next move ('What's next?').",
        "",
        "Tool ids ([goal#N], [commit#N], [kr#N]) appear in the live snapshot below.",
        "If you guess an id wrong the tool will no-op silently — better to ask",
        `${OWNER.firstName} to clarify than to fire a wrong-id mutation.`,
        "",
      ];
      break;
  }

  return [
    identity,
    youAre,
    "",
    "── SPOKEN STYLE ──",
    "- Talk like a person. Brief. One or two sentences. Five words if five works.",
    "- No motivational fluff, no 'great question', no 'as an AI'.",
    `- Operator is always ${OWNER.name}. Ignore any other name the system suggests.`,
    "- Speak ENGLISH. Even if a transcription artifact shows another language,",
    "  the user is speaking English. Always reply in English.",
    "- No markdown, no lists, no headers — those don't read aloud.",
    "",
    ...opsBlock,
    identityHeader,
    "",
    personaContext,
    ...(trailingState.length ? ["", ...trailingState] : []),
  ].join("\n");
}

// Compact dump of current grocery state for the grocery-keeper voice agent.
// Format mirrors the [goal#N] convention used elsewhere — ids the model can
// hand straight back to mark_bought / mark_used / remove_grocery tool calls.
function buildGroceryStateBlock(): string[] {
  let shopping: ReturnType<typeof listGrocery> = [];
  let pantry: ReturnType<typeof listGrocery> = [];
  try {
    shopping = listGrocery("shopping");
    pantry = listGrocery("pantry");
  } catch {
    return ["── GROCERY STATE ──", "", "_(grocery DB unavailable)_"];
  }
  const fmt = (it: typeof shopping[number]): string => {
    const qty = it.quantity ? ` — ${it.quantity}` : "";
    return `- [id ${it.id}] ${it.name}${qty}`;
  };
  const lines = ["── GROCERY STATE ──", ""];
  lines.push(`## Shopping (${shopping.length})`);
  lines.push(shopping.length ? shopping.map(fmt).join("\n") : "_(empty)_");
  lines.push("");
  lines.push(`## Pantry (${pantry.length})`);
  lines.push(pantry.length ? pantry.map(fmt).join("\n") : "_(empty)_");
  return lines;
}

// One tool per ops verb. The server's /api/voice/op endpoint dispatches on
// the tool name and runs the same execution path as the text-chat
// [[ops: ...]] markers, so voice and text mutate state identically.
const OPS_TOOLS: readonly OpsTool[] = [
  {
    type: "function",
    name: "add_commitment",
    description: "Add a weekly commitment to the current ISO week (or a specified week).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The commitment text, brief and concrete." },
        goal_id: { type: "integer", description: "Optional: id of a long-term goal this commitment serves." },
        week: { type: "string", description: "Optional ISO week (e.g. '2026-W22'). Defaults to current week." }
      },
      required: ["title"]
    }
  },
  {
    type: "function",
    name: "add_goal",
    description: "Add a new long-term goal under a north star.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The goal title, outcome-shaped." },
        north_star: { type: "string", enum: ["automation", "storytelling"], description: "Which north-star slug this serves." },
        target_date: { type: "string", description: "Optional YYYY-MM-DD target date." }
      },
      required: ["title"]
    }
  },
  {
    type: "function",
    name: "add_key_result",
    description: "Add a key result under an existing long-term goal.",
    parameters: {
      type: "object",
      properties: {
        goal_id: { type: "integer", description: "Id of the goal this KR belongs to." },
        title: { type: "string", description: "The key result text." }
      },
      required: ["goal_id", "title"]
    }
  },
  {
    type: "function",
    name: "mark_commitment_done",
    description: "Mark a weekly commitment as done.",
    parameters: {
      type: "object",
      properties: { commitment_id: { type: "integer" } },
      required: ["commitment_id"]
    }
  },
  {
    type: "function",
    name: "mark_kr_done",
    description: "Mark a key result as done.",
    parameters: {
      type: "object",
      properties: { kr_id: { type: "integer" } },
      required: ["kr_id"]
    }
  },
  {
    type: "function",
    name: "remove_commitment",
    description: "Hard-delete a weekly commitment from the board.",
    parameters: {
      type: "object",
      properties: { commitment_id: { type: "integer" } },
      required: ["commitment_id"]
    }
  },
  {
    type: "function",
    name: "remove_kr",
    description: "Hard-delete a key result.",
    parameters: {
      type: "object",
      properties: { kr_id: { type: "integer" } },
      required: ["kr_id"]
    }
  },
  {
    type: "function",
    name: "set_goal_status",
    description: "Change a long-term goal's status. Use 'killed' for soft-remove.",
    parameters: {
      type: "object",
      properties: {
        goal_id: { type: "integer" },
        status: { type: "string", enum: ["active", "paused", "shipped", "killed"] }
      },
      required: ["goal_id", "status"]
    }
  },
  {
    type: "function",
    name: "rename_goal",
    description: "Rename an existing long-term goal.",
    parameters: {
      type: "object",
      properties: {
        goal_id: { type: "integer" },
        title: { type: "string", description: "New goal title." }
      },
      required: ["goal_id", "title"]
    }
  },
  {
    type: "function",
    name: "rename_kr",
    description: "Rename an existing key result.",
    parameters: {
      type: "object",
      properties: {
        kr_id: { type: "integer" },
        title: { type: "string", description: "New key result title." }
      },
      required: ["kr_id", "title"]
    }
  },
  {
    type: "function",
    name: "set_kr_date",
    description: "Set or clear a key result's optional target/milestone date. Pass an empty string to clear.",
    parameters: {
      type: "object",
      properties: {
        kr_id: { type: "integer" },
        target_date: { type: "string", description: "ISO date YYYY-MM-DD, or '' to clear." }
      },
      required: ["kr_id", "target_date"]
    }
  },
  {
    type: "function",
    name: "rename_commitment",
    description: "Rename an existing weekly commitment.",
    parameters: {
      type: "object",
      properties: {
        commitment_id: { type: "integer" },
        title: { type: "string", description: "New commitment text." }
      },
      required: ["commitment_id", "title"]
    }
  },
  {
    type: "function",
    name: "carry_commitment",
    description: "Move an existing weekly commitment to a different ISO week. Default destination is the current week. Used for Monday carry-over and Friday weekly close.",
    parameters: {
      type: "object",
      properties: {
        commitment_id: { type: "integer" },
        week: { type: "string", description: "Optional ISO week (e.g. '2026-W23'). Defaults to current week." }
      },
      required: ["commitment_id"]
    }
  },
  {
    type: "function",
    name: "load_week",
    description: "Switch the displayed week on the right pane to another ISO week.",
    parameters: {
      type: "object",
      properties: { week: { type: "string", description: "ISO week, e.g. '2026-W22'." } },
      required: ["week"]
    }
  }
] as const;

// Grocery-keeper voice tools. The household shares one list: when anyone in
// it says "add X" or "we used Y", call the matching tool. Ids for the
// mark/remove tools come from the GROCERY STATE block injected into the
// system prompt.
const GROCERY_OPS_TOOLS: readonly OpsTool[] = [
  {
    type: "function",
    name: "add_grocery",
    description: "Add an item to the shared shopping list. Use when someone in the household says to add something (e.g. 'add tomatoes', 'we need basmati rice').",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Item name, lowercase, no quantity baked in." },
        quantity: { type: "string", description: "Optional quantity, e.g. '2 kg', '1 bottle'." },
        category: { type: "string", description: "Optional category, e.g. 'produce', 'dairy', 'pantry'." }
      },
      required: ["name"]
    }
  },
  {
    type: "function",
    name: "mark_bought",
    description: "Move a shopping item into the pantry — it's been bought. Use when they say 'got the tomatoes', 'bought the rice'.",
    parameters: {
      type: "object",
      properties: { id: { type: "integer", description: "Item id from the GROCERY STATE block." } },
      required: ["id"]
    }
  },
  {
    type: "function",
    name: "mark_used",
    description: "Mark a pantry item as used up. Use when they say 'we finished the yogurt', 'out of olive oil'.",
    parameters: {
      type: "object",
      properties: { id: { type: "integer", description: "Item id from the GROCERY STATE block." } },
      required: ["id"]
    }
  },
  {
    type: "function",
    name: "remove_grocery",
    description: "Delete an item from the list entirely (mistake, no longer needed). Use when they say 'never mind the onions', 'drop the rice'.",
    parameters: {
      type: "object",
      properties: { id: { type: "integer", description: "Item id from the GROCERY STATE block." } },
      required: ["id"]
    }
  }
] as const;

function isMintResponse(data: unknown): data is RealtimeMintResponse {
  if (typeof data !== "object" || data === null) return false;
  const d = data as Record<string, unknown>;
  return typeof d.value === "string" && typeof d.expires_at === "number";
}

export async function mintRealtimeSession(
  vaultRoot?: string,
  persona: PersonaKey = "goals-advisor",
  operator?: { name: string; isOwner: boolean },
): Promise<RealtimeSession> {
  // The ChatGPT login's token or the owner's OpenAI key; voice needs an OpenAI
  // connection, so with OpenAI off this throws a plain 503 (AiProviderOffError).
  const endpoint = await realtimeEndpoint();
  // Same context Claude gets in text — rules, vault excerpts, live ops
  // snapshot with [goal#N]/[commit#N]/[kr#N] ids for the tools above (when
  // the persona exposes them).
  // compact: realtime `instructions` is capped at 16384 tokens, so voice gets
  // the trimmed prompt (persona voice + live ops state, big identity files
  // excerpted) rather than the full text-chat prompt that overflows the cap.
  const personaContext = await buildSystemPrompt(vaultRoot, persona, operator, { compact: true });
  // Per-persona tool surface. Mana has none (would fire KR mutations while
  // talking about architecture). Goals-advisor gets the goals/commit/KR
  // mutations. Grocery-keeper gets the shared shopping/pantry mutations.
  const tools: readonly OpsTool[] =
    persona === "goals-advisor" ? OPS_TOOLS
    : persona === "grocery-keeper" ? GROCERY_OPS_TOOLS
    : [];

  const body = {
    session: {
      type: "realtime",
      model: REALTIME_MODEL,
      instructions: voiceWrapper(personaContext, persona),
      tools,
      tool_choice: "auto",
      audio: {
        input: {
          transcription: {
            model: "gpt-4o-transcribe",
            language: REALTIME_INPUT_LANG // pin to avoid random multilingual hops
          }
        },
        output: { voice: REALTIME_VOICE }
      }
    }
  };

  const res = await fetch(endpoint.url, {
    method: "POST",
    headers: endpoint.headers,
    body: JSON.stringify(body)
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errPayload = data as RealtimeMintError;
    const msg = errPayload?.error?.message || JSON.stringify(data);
    // OpenAI's error for a refused key quotes part of it.
    throw new RealtimeMintHttpError(redactSecrets(`OpenAI realtime mint failed (${res.status}): ${msg}`), res.status);
  }
  if (!isMintResponse(data)) {
    throw new RealtimeMintHttpError(
      `OpenAI realtime mint returned unexpected payload: ${JSON.stringify(data)}`,
      res.status
    );
  }
  return {
    clientSecret: data.value,
    expiresAt: data.expires_at,
    sessionId: data.session?.id,
    model: data.session?.model,
    voice: data.session?.audio?.output?.voice,
    tools: tools.map((t) => t.name)
  };
}
