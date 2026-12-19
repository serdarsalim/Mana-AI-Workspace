// No subscription usage: a fake login and fetch exercise the request and SSE path.
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dir = await mkdtemp(path.join(os.tmpdir(), "mana-image-test-"));
const oldAuthPath = process.env.MANA_OPENAI_AUTH_PATH;
const originalFetch = globalThis.fetch;
try {
  process.env.MANA_OPENAI_AUTH_PATH = path.join(dir, "auth.json");
  const payload = Buffer.from(JSON.stringify({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "test-only" } })).toString("base64url");
  await writeFile(process.env.MANA_OPENAI_AUTH_PATH, JSON.stringify({ tokens: { access_token: `test.${payload}.test` } }), { mode: 0o600 });
  const { generateImage } = await import("./publisher-images");
  let request: { instructions: string; input: Array<{ content: Array<{ text: string }> }> };
  const png = Buffer.from("fake-image-bytes");
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(String(init?.body));
    return new Response(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "image_generation_call", result: png.toString("base64"), revised_prompt: "revised" } })}\n\n`);
  };
  const result = await generateImage({ post: 'A photographic sign reading "Hello"', purpose: "library", aspect: "1.91:1" });
  assert.deepEqual(result.png, png);
  assert.equal(result.prompt, "revised");
  assert.ok(request!.input[0]!.content[0]!.text.includes('A photographic sign reading "Hello"'));
  assert.ok(request!.instructions.includes("landscape"));
  assert.ok(!/LinkedIn|No words|flat editorial|OPENING LINE/.test(request!.instructions));

  await generateImage({ post: "The post's opening", styleLock: "Use indigo" });
  assert.ok(request!.instructions.includes("LinkedIn"));
  assert.ok(request!.instructions.includes("Use indigo"));
  assert.ok(request!.instructions.includes("4:5"));
  // Mana picks: every preset with its recipe, in the order it checks them.
  const order = ["Text card", "Diagram", "Photo", "Illustration"].map((l) => request!.instructions.indexOf(`- ${l}, when`));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1]!)));
  // A chosen preset sends only its own recipe; an older free style still works.
  await generateImage({ post: "The post's opening", style: "diagram" });
  assert.ok(request!.instructions.includes("STYLE: Diagram."));
  assert.ok(!request!.instructions.includes("Photorealistic candid"));
  await generateImage({ post: "The post's opening", style: "pixel-art" });
  assert.ok(request!.instructions.includes("STYLE: pixel art."));

  globalThis.fetch = async () => new Response('data: {"type":"response.failed","response":{"error":{"message":"Usage limit reached"}}}\n\n');
  await assert.rejects(generateImage({ post: "A tree", purpose: "library" }), /Usage limit reached/);
  globalThis.fetch = async () => new Response("data: [DONE]\n\n");
  await assert.rejects(generateImage({ post: "A tree", purpose: "library" }), /No image came back/);
  globalThis.fetch = async () => new Response("Service unavailable", { status: 503 });
  await assert.rejects(generateImage({ post: "A tree", purpose: "library" }), /503/);
  // What a failure says to the person: the two causes seen in production, in plain words.
  const { imageErrorText } = await import("./publisher-images");
  assert.match(imageErrorText("OpenAI token refresh failed (refresh_token_reused): Your refresh token has already been used"), /ChatGPT sign-in has expired/);
  assert.match(imageErrorText('ChatGPT image backend 429: {"error":{"type":"usage_limit_reached","resets_in_seconds":11512}}'), /limit is used up for now\. It resets in about 3 hours/);
  assert.match(imageErrorText('ChatGPT image backend 429: {"error":{"type":"usage_limit_reached","resets_in_seconds":600}}'), /about 10 minutes/);
  assert.equal(imageErrorText("No image came back"), "No image came back");
  console.log("Image requests: direct prompts, Publisher rules, SSE success and failures passed.");
} finally {
  globalThis.fetch = originalFetch;
  if (oldAuthPath === undefined) delete process.env.MANA_OPENAI_AUTH_PATH;
  else process.env.MANA_OPENAI_AUTH_PATH = oldAuthPath;
  await rm(dir, { recursive: true, force: true });
}
