// Run: pnpm test (from dashboard/)
// The model pickers offer only what this Mana's AI accounts can run, and show the model a turn really runs on.
import assert from "node:assert/strict";
import { aiProviders, availableChatModels, gptBilling, modelCanRun, onAiProvidersChange, runningChatModel, setAiProviders, whyModelCantRun } from "./ai-providers";

const ids = () => availableChatModels().map((m) => m.id);
let calls = 0;
const stop = onAiProvidersChange(() => { calls++; });

// Before /api/me answers, and on a Mana with both providers on: every model, the saved one runs.
assert.deepEqual(aiProviders(), { claude: "subscription", openai: "chatgpt-login" });
assert.equal(ids().length, 8);
assert.equal(runningChatModel("gpt-6.3-astra"), "gpt-6.3-astra");
assert.equal(runningChatModel(undefined), "claude-opus-5-6");
assert.equal(runningChatModel("claude-opus-5"), "claude-opus-5-6", "a retired id still maps to its successor");
assert.ok(modelCanRun("opus") && modelCanRun("gpt-6-luna"));
assert.equal(gptBilling(), "Uses your connected ChatGPT account and its usage limits");

// Anything else from /api/me changes nothing.
for (const bad of [null, "x", { claude: "max" , openai: "off" }, { claude: "off" }]) setAiProviders(bad);
assert.equal(calls, 0);

// Claude off: GPT models only; a saved Claude model runs on the GPT default.
setAiProviders({ claude: "off", openai: "chatgpt-login" });
assert.equal(calls, 1);
assert.deepEqual(ids(), ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"]);
assert.equal(runningChatModel("claude-opus-5-6"), "gpt-6.2-sol");
assert.equal(modelCanRun("opus"), false);
assert.match(whyModelCantRun("claude-sonnet-5-6"), /Claude is off/);
setAiProviders({ claude: "off", openai: "chatgpt-login" });
assert.equal(calls, 1, "the same modes again notify no one");

// OpenAI on a key: the public API's GPT models, billed per call.
setAiProviders({ claude: "api-key", openai: "api-key" });
assert.equal(ids().length, 8);
assert.equal(gptBilling(), "Runs on the owner's OpenAI key, paid per call");

// OpenAI off: Claude only; a saved GPT model runs on Claude's default.
setAiProviders({ claude: "subscription", openai: "off" });
assert.ok(ids().every((id) => id.startsWith("claude-")));
assert.equal(runningChatModel("gpt-6-luna"), "claude-opus-5-6");
assert.equal(modelCanRun("gpt-6-luna"), false);
assert.match(whyModelCantRun("gpt-6-luna"), /need an OpenAI connection/);

// Both off: nothing to offer; the saved id stays shown and the chat answers with the server's one error.
setAiProviders({ claude: "off", openai: "off" });
assert.deepEqual(ids(), []);
assert.equal(runningChatModel("claude-sonnet-5-6"), "claude-sonnet-5-6");
stop();
setAiProviders({ claude: "subscription", openai: "chatgpt-login" });
assert.equal(calls, 4, "a stopped listener hears nothing more");
console.log("ai-providers: ok");
