// Shared between the composer's model pill and Settings — both read the same
// `cockpit.mentor_model` setting and must agree on what a stored value means.
// The list itself lives server-side so the server normalizes the setting the
// same way before it reaches the CLI.
export {
  CHAT_MODELS,
  DEFAULT_MENTOR_MODEL,
  DEFAULT_COMPANION_MODEL,
  COMPANION_EFFORTS,
  DEFAULT_COMPANION_EFFORT,
  normalizeModelId,
  companionModelId,
  companionEffort,
  type CompanionEffort,
  findChatModel,
  CLAUDE_MODELS,
  modelName,
  contextWindowFor,
  type ChatModel,
} from "@shared/lib/models";
