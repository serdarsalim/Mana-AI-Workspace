// Claude's stand-in: when Claude is off and OpenAI is on, a one-shot `claude -p` call (a fill, a title,
// a Publisher pass, a nightly script) runs on OpenAI instead. The call keeps its prompt, system prompt,
// JSON schema and web search; the stand-in answers in the CLI's own output format, so the caller parses
// it as before. Calls that need more than one answer can give (a session, streamed JSON, MCP servers,
// file or shell tools) don't get a stand-in: they fail with the plain "Claude is off" error.

/** The GPT model a Claude model's work goes to: Haiku-class calls to the fast one, the rest to the main one. */
export const STAND_IN_MODELS = { main: "gpt-6.1-sol", fast: "gpt-6-luna" } as const;

export interface StandIn {
  model: string;
  /** The prompt, or null when it comes on stdin. */
  prompt: string | null;
  instructions: string;
  schema: Record<string, unknown> | null;
  webSearch: boolean;
  effort: string | null;
  output: "text" | "json";
}

const DEFAULT_INSTRUCTIONS = "Answer the request directly and return only what it asks for.";
const WEB_TOOLS = new Set(["WebSearch", "WebFetch"]);
// Flags with one value the stand-in reads or can safely ignore (a budget, a turn cap, settings sources).
const VALUE_FLAGS = new Set(["--model", "--output-format", "--json-schema", "--max-budget-usd", "--max-turns", "--system-prompt", "--append-system-prompt", "--tools", "--allowedTools", "--allowed-tools", "--setting-sources", "--effort"]);
const BOOLEAN_FLAGS = new Set(["-p", "--print", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands"]);

const toolList = (v: string) => v.split(/[\s,]+/).filter(Boolean);

/** The GPT model for a Claude model id: a gpt- id stays, Haiku goes to the fast model, anything else to the main one. */
export function standInModel(claudeModel: string | undefined): string {
  const m = (claudeModel || "").toLowerCase();
  if (m.startsWith("gpt-")) return claudeModel!;
  return m.includes("haiku") ? STAND_IN_MODELS.fast : STAND_IN_MODELS.main;
}

/** Reasoning effort on the OpenAI side: low, medium and high carry over; anything above is high. */
function standInEffort(effort: string | undefined): string | null {
  if (!effort) return null;
  return ["low", "medium", "high"].includes(effort) ? effort : "high";
}

/** How this claude call runs on OpenAI, or null when it can't. */
export function standInFor(args: string[]): StandIn | null {
  const values = new Map<string, string>();
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (BOOLEAN_FLAGS.has(a)) continue;
    if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= args.length) return null;
      values.set(a, args[++i]!);
      continue;
    }
    if (a.startsWith("-") && a !== "-") return null; // a session, an MCP config, a permission mode, or anything new
    positionals.push(a);
  }
  if (positionals.length > 1) return null;

  const output = values.get("--output-format") ?? "text";
  if (output !== "text" && output !== "json") return null;
  const tools = values.has("--tools") ? toolList(values.get("--tools")!) : [];
  const allowed = toolList(values.get("--allowedTools") ?? values.get("--allowed-tools") ?? "");
  if (![...tools, ...allowed].every((t) => WEB_TOOLS.has(t))) return null;

  let schema: Record<string, unknown> | null = null;
  if (values.has("--json-schema")) {
    try { schema = JSON.parse(values.get("--json-schema")!) as Record<string, unknown>; } catch { return null; }
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) return null;
  }
  const system = values.get("--system-prompt");
  const append = values.get("--append-system-prompt");
  return {
    model: standInModel(values.get("--model")),
    prompt: positionals[0] ?? null,
    instructions: [system?.trim() ? system : DEFAULT_INSTRUCTIONS, append].filter(Boolean).join("\n\n"),
    schema,
    // --tools names the whole toolset; without it, --allowedTools names what the call means to use.
    webSearch: values.has("--tools") ? tools.length > 0 : allowed.length > 0,
    effort: standInEffort(values.get("--effort")),
    output,
  };
}

/** The CLI's JSON envelope for a stand-in's answer, with the fields Mana's callers read. */
export function standInEnvelope(o: { result: string; isError: boolean; structured?: unknown; ms: number }): string {
  return JSON.stringify({
    type: "result",
    subtype: o.isError ? "error_during_execution" : "success",
    is_error: o.isError,
    result: o.result,
    ...(o.structured !== undefined ? { structured_output: o.structured } : {}),
    duration_ms: o.ms,
    num_turns: 1,
    total_cost_usd: 0,
  });
}
