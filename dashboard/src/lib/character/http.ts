// The character's REST surface, for the cockpit's route() in server.ts.
// The MCP tools (mcp/character-tools.js) call these routes, the same way
// every other memory-server tool proxies to the cockpit: the cockpit is the single
// writer.
//
//   GET  /api/character/self         self-description, stats; ?history=1&points=1&reflections=1
//   POST /api/character/context      {message, recent?, budgetTokens?, peek?} -> prompt block
//   POST /api/character/record       {conversation?, at?, episodes} or {conversation, turns}
//   POST /api/character/consolidate  sleep; ?dryRun=1, ?force=1
//
// There is no route that writes the self-description or values. That's the
// design, not a gap: he argues with it in conversation instead.
import type { Character } from "./character";
import type { EpisodeInput, Turn } from "./types";

export interface Reply { status: number; body: unknown }

const bad = (error: string): Reply => ({ status: 400, body: { error } });

export interface DispatchHooks {
  /** Runs before sleep, e.g. extracting conversations the idle timer missed (mana.ts catchUp). */
  beforeSleep?: () => Promise<unknown>;
}

/** Handles one character route; null when the path isn't one. Pure of HTTP so
 * the standalone MCP server and the tests call it directly. */
export async function dispatch(character: Character, method: string, pathname: string, query: URLSearchParams, body: Record<string, unknown> = {}, hooks: DispatchHooks = {}): Promise<Reply | null> {
  if (!pathname.startsWith("/api/character/")) return null;
  const route = `${method.toUpperCase()} ${pathname}`;
  try {
    switch (route) {
      case "GET /api/character/self":
        return { status: 200, body: await character.snapshot({ history: query.get("history") === "1", points: query.get("points") === "1", reflections: query.get("reflections") === "1" }) };
      case "POST /api/character/context": {
        const message = typeof body.message === "string" ? body.message : "";
        if (!message.trim()) return bad("message is required");
        if (message.length > 16000) return bad("message is too long");
        const recent = Array.isArray(body.recent) ? body.recent.map(String) : typeof body.recent === "string" ? body.recent : undefined;
        const result = await character.context({ message, recent, budgetTokens: Number(body.budgetTokens) || undefined, reinforce: body.peek !== true });
        return { status: 200, body: { context: result.text, tokens: result.tokens, recalled: result.recalled, points: result.sections.points } };
      }
      case "POST /api/character/record": {
        const conversation = typeof body.conversation === "string" ? body.conversation : null;
        const at = typeof body.at === "string" ? body.at : undefined;
        const where = typeof body.where === "string" && body.where.trim() ? body.where.trim().slice(0, 300) : undefined;
        if (Array.isArray(body.turns)) {
          if (!conversation) return bad("conversation is required with turns");
          return { status: 200, body: await character.recordConversation({ conversation, at, where, turns: body.turns as Turn[] }) };
        }
        if (!Array.isArray(body.episodes) || !body.episodes.length) return bad("episodes (or turns) required");
        return { status: 200, body: await character.record({ conversation, at, episodes: body.episodes as EpisodeInput[] }) };
      }
      case "POST /api/character/consolidate": {
        const dryRun = query.get("dryRun") === "1";
        const caughtUp = hooks.beforeSleep && !dryRun ? await hooks.beforeSleep() : undefined;
        const report = await character.sleep({ dryRun, force: query.get("force") === "1" || body.force === true });
        return { status: 200, body: caughtUp === undefined ? report : { ...report, caughtUp } };
      }
      default:
        return { status: 404, body: { error: `no character route ${route}` } };
    }
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e));
  }
}
