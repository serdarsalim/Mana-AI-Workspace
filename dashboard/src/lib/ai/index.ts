// Mana's AI layer: every model call the cockpit and its scripts make goes through here. config.ts reads
// which accounts the owner runs on (the owner file's "ai" block), claude.ts starts the claude CLI,
// codex.ts the codex CLI, openai.ts says where each OpenAI call goes and with which headers. The
// standalone tools have a plain-JS twin: mcp/src/ai.js.
export * from "./config";
export * from "./state";
export * from "./claude";
export * from "./codex";
export * from "./openai";
export { STAND_IN_MODELS, standInFor, standInModel, type StandIn } from "./standin";
