// Where every OpenAI call goes and what it carries. Two ways in:
//
//   chatgpt-login  the owner's ChatGPT login (openai-auth.ts keeps its token): Responses calls go to the
//                  Codex backend with the account-id headers the Codex CLI sends, voice to the public
//                  realtime endpoint with the same token. The owner's setup; each request is the one the
//                  cockpit has always sent.
//   api-key        the owner's OpenAI key on the public API (api.openai.com/v1): the same bodies, with
//                  `Authorization: Bearer <key>` and none of the Codex backend's headers.
//
// "off" refuses with a plain AiProviderOffError. Keys never appear in an error: OpenAI's own error text
// is passed through redactSecrets first.
import { getAccessToken, getAccountId } from "../openai-auth";
import { DEV } from "../dev-mode";
import { AiProviderOffError, aiConfig, openaiUnavailable, redactSecrets, type OpenAIFeature } from "./state";

/** The public API's origin: the browser's voice connection goes here too (the cockpit's CSP allows it). */
export const OPENAI_API_ORIGIN = "https://api.openai.com";
export const OPENAI_RESPONSES_URL = `${OPENAI_API_ORIGIN}/v1/responses`;
export const OPENAI_REALTIME_SECRETS_URL = `${OPENAI_API_ORIGIN}/v1/realtime/client_secrets`;
/** The Codex backend a ChatGPT login reaches the Responses API through. Not a public API. */
export const CHATGPT_RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";

export type OpenAIVia = "chatgpt-login" | "api-key";
export interface OpenAIEndpoint {
  url: string;
  headers: Record<string, string>;
  via: OpenAIVia;
}

/** Which Responses call this is. Each kept its own way of reading the ChatGPT login's account id. */
export type ResponsesCall = "chat" | "office" | "images" | "fill" | "memory";

export interface TokenSource {
  token: () => Promise<string>;
  account: () => Promise<string | null>;
}
const LOGIN: TokenSource = { token: getAccessToken, account: getAccountId };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The ChatGPT account id in the login's access token (its OpenAI auth claim). */
export function accountIdFromToken(token: string): string {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) throw new Error("bad JWT");
  const payload = JSON.parse(Buffer.from(parts[1], "base64").toString("utf8")) as Record<string, unknown>;
  const auth = payload["https://api.openai.com/auth"] as Record<string, string> | undefined;
  const id = auth?.chatgpt_account_id ?? "";
  if (!id) throw new Error("no chatgpt_account_id in token");
  return id;
}

function usable(feature: OpenAIFeature): { via: OpenAIVia; key: string | null } {
  if (DEV) throw new AiProviderOffError("dev mode: the OpenAI connection is off (MANA_ENV=dev).");
  const off = openaiUnavailable(feature);
  if (off) throw off;
  const cfg = aiConfig();
  return cfg.openai === "api-key" ? { via: "api-key", key: cfg.openaiApiKey } : { via: "chatgpt-login", key: null };
}

const FEATURE: Record<ResponsesCall, OpenAIFeature> = { chat: "chat", office: "office", images: "images", fill: "fill", memory: "memory" };

/** Where a streamed Responses call goes, with its headers. Throws AiProviderOffError when OpenAI is off,
 * and the login's own error when the ChatGPT token can't be read. */
export async function responsesEndpoint(call: ResponsesCall, login: TokenSource = LOGIN): Promise<OpenAIEndpoint> {
  const { via, key } = usable(FEATURE[call]);
  if (via === "api-key") {
    return { url: OPENAI_RESPONSES_URL, via, headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, accept: "text/event-stream" } };
  }
  if (call === "office") {
    // The office reads the account id the auth file stores, and sends none when there isn't one.
    const token = await login.token(), account = await login.account();
    return {
      url: CHATGPT_RESPONSES_URL, via,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(account ? { "chatgpt-account-id": account } : {}), originator: "pi", "OpenAI-Beta": "responses=experimental", accept: "text/event-stream" },
    };
  }
  let token: string;
  let accountId: string;
  if (call === "images") {
    token = await login.token();
    try { accountId = accountIdFromToken(token); } catch { throw new Error("ChatGPT login has no account id; sign in to Codex again"); }
  } else {
    try { token = await login.token(); } catch (e) { throw new Error(`OpenAI auth failed: ${message(e)}`); }
    try { accountId = accountIdFromToken(token); } catch (e) { throw new Error(`OpenAI token parse failed: ${message(e)}`); }
  }
  return {
    url: CHATGPT_RESPONSES_URL, via,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "chatgpt-account-id": accountId,
      originator: "pi",
      "OpenAI-Beta": "responses=experimental",
      accept: "text/event-stream",
    },
  };
}

/** Where voice mints its realtime client secret: the public endpoint either way, with the login's token or the key. */
export async function realtimeEndpoint(login: Pick<TokenSource, "token"> = LOGIN): Promise<OpenAIEndpoint> {
  const { via, key } = usable("voice");
  const bearer = via === "api-key" ? key : await login.token();
  return { url: OPENAI_REALTIME_SECRETS_URL, via, headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" } };
}

/** An OpenAI call that failed, with its HTTP status when it had one. The message never holds a key. */
export class OpenAICallError extends Error {
  override name = "OpenAICallError";
  constructor(msg: string, readonly status?: number) {
    super(redactSecrets(msg));
  }
}

export interface ResponsesTask {
  call: Extract<ResponsesCall, "fill" | "memory">;
  model: string;
  instructions: string;
  input: string;
  /** A JSON schema the answer must match. strict needs every property required and no extra ones. */
  schema?: { name: string; schema: Record<string, unknown>; strict: boolean } | null;
  webSearch?: boolean;
  effort?: string | null;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** One streamed Responses call that returns the answer's text: Claude's stand-in when Claude is off, and
 * memory extraction on an OpenAI key. Same request on both ways in, so one parser reads both. */
export async function runResponses(task: ResponsesTask, deps: { fetch?: typeof fetch; login?: TokenSource } = {}): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  const endpoint = await responsesEndpoint(task.call, deps.login ?? LOGIN);
  const timeout = AbortSignal.timeout(task.timeoutMs);
  const signal = task.signal ? AbortSignal.any([task.signal, timeout]) : timeout;
  const body = {
    model: task.model,
    store: false,
    stream: true,
    instructions: task.instructions,
    input: [{ role: "user", content: task.input }],
    tools: task.webSearch ? [{ type: "web_search" }] : [],
    ...(task.effort ? { reasoning: { effort: task.effort } } : {}),
    ...(task.schema ? { text: { format: { type: "json_schema", name: task.schema.name, strict: task.schema.strict, schema: task.schema.schema } } } : {}),
  };
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(endpoint.url, { method: "POST", signal, headers: endpoint.headers, body: JSON.stringify(body) });
  } catch (e) {
    if (timeout.aborted) throw new OpenAICallError(`OpenAI took longer than ${Math.round(task.timeoutMs / 1000)}s and was stopped`);
    throw new OpenAICallError(`OpenAI request failed: ${message(e)}`);
  }
  if (!res.ok) throw new OpenAICallError(`OpenAI error ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`, res.status);
  if (!res.body) throw new OpenAICallError("OpenAI response has no body");

  let text = "", refusal = "", completed = false, failure = "", inputTokens = 0, outputTokens = 0;
  const consume = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let ev: any;
    try { ev = JSON.parse(data); } catch { return; }
    if (ev.type === "response.output_text.delta") text += ev.delta || "";
    if (ev.type === "response.refusal.delta") refusal += ev.delta || "";
    if (ev.type === "response.completed") {
      completed = true;
      inputTokens = Number(ev.response?.usage?.input_tokens) || 0;
      outputTokens = Number(ev.response?.usage?.output_tokens) || 0;
      if (!text) text = (ev.response?.output || []).flatMap((i: any) => i.content || []).filter((c: any) => c.type === "output_text").map((c: any) => c.text).join("");
    }
    if (ev.type === "error" || ev.type === "response.failed" || ev.type === "response.incomplete") {
      failure ||= ev.error?.message || ev.message || ev.response?.error?.message || ev.response?.incomplete_details?.reason || "the response didn't complete";
    }
  };
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      buffer += decoder.decode(r.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const l of lines) consume(l.trim());
    }
    consume(buffer.trim());
  } catch (e) {
    if (timeout.aborted) throw new OpenAICallError(`OpenAI took longer than ${Math.round(task.timeoutMs / 1000)}s and was stopped`);
    throw new OpenAICallError(`OpenAI stream failed: ${message(e)}`);
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (failure) throw new OpenAICallError(`OpenAI failed: ${failure}`);
  if (refusal && !text) throw new OpenAICallError(`OpenAI declined: ${refusal.slice(0, 180)}`);
  if (!completed) throw new OpenAICallError("OpenAI stream ended before completion");
  return { text, inputTokens, outputTokens };
}
