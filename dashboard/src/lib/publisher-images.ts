// Publisher images through the owner's OpenAI connection: the ChatGPT login
// (the owner's subscription, no API key) or the owner's OpenAI key.
//
// One Responses call with the hosted image_generation tool, on the same
// connection Mana's OpenAI chat uses (ai/openai.ts): the text model turns the
// post into an image prompt and the tool draws it. The backend ignores the
// tool's size setting and follows the prompt's wording, so the aspect ratio is
// asked for in words and the result is cropped to the exact LinkedIn size
// afterwards. About 30-40 seconds per image.
//
// Hack vs scalable: on the ChatGPT login this is the Codex backend, not a
// public API. It costs nothing beyond the subscription, but OpenAI can change
// it without notice. When it breaks, generation fails with the backend's own
// error text; nothing else depends on it. On a key it's the public Responses
// API, billed per image.

import { redactSecrets, responsesEndpoint } from "./ai";

export type ImageAspect = "4:5" | "1:1" | "1.91:1";
export const ASPECT_SIZE: Record<ImageAspect, { width: number; height: number; words: string }> = {
  "4:5": { width: 1080, height: 1350, words: "portrait orientation, 4:5 aspect ratio, taller than wide" },
  "1:1": { width: 1080, height: 1080, words: "square, 1:1 aspect ratio" },
  "1.91:1": { width: 1200, height: 627, words: "wide landscape, 1.91:1 aspect ratio" },
};

const IMAGE_MODEL = process.env.MANA_IMAGE_MODEL || "gpt-6-luna";

export interface ImageRequest {
  post: string;
  purpose?: "library" | "article"; // library: a direct prompt, without Publisher's editorial rules; article: a blog cover or section image
  style?: string | null; // a preset key (IMAGE_PRESETS), "auto", or an older free style such as "pixel-art"
  styleLock?: string | null; // the topic's brand notes (palette, motifs), copied into every prompt
  direction?: string | null; // the owner's steer for this one image
  reference?: { mime: string; data: Buffer } | null; // style reference image (older callers: one)
  references?: Array<{ mime: string; data: Buffer }>; // style reference images, the topic's (2026-12-06: several, not one)
  aspect?: ImageAspect;
}

// The styles a post's image can take, from the 2026-10-20 research (the
// Images part of 50_Knowledge/publisher-playbook-research.md): when each fits,
// how to compose it, and what gives an AI image away. Readers can report a
// post as AI slop since July 2026, so photoreal AI stays away from close-up
// faces and never passes as a real client or event. Any words or numbers in
// an image come from the post. A generated screenshot was left out on purpose:
// it would pass as evidence; real ones come in through the library.
export const IMAGE_PRESETS = {
  photo: {
    label: "Photo",
    pickWhen: "the post is a field story, a place or a behind-the-scenes moment",
    recipe: [
      "Photorealistic candid photo, as if someone took it on a phone: an ordinary, specific setting that fits the post's place and readers, eye level, available light, true-to-life colour, mild grain, moderate depth of field.",
      "One object, or a person mid-task shown only in part (hands, over the shoulder) and looking at the thing that matters, never at the camera. No close-up faces.",
      "It shows the kind of moment the post is about. It must not pass as a real client, a real event or a real person.",
      "No text except screen text quoted from the post.",
      "Avoid: waxy or airbrushed skin, extra or fused fingers, garbled signage, a teal-orange or yellow cast, HDR glow, dark moody offices, light through blinds, smiling at the camera, headsets, floating UI.",
    ],
  },
  illustration: {
    label: "Illustration",
    pickWhen: "the post is an opinion, a prediction, a critique or an abstract idea",
    recipe: [
      "Editorial op-ed illustration: one visual metaphor built from one or two elements, small simple figures, flat cut-paper shapes, risograph or paper texture, three colours plus off-white.",
      "Avoid: 3D, clay or glossy renders, gradients, glowing nodes, isometric offices, long-limbed corporate cartoon people, robots, brains, lightbulbs, any lettering.",
    ],
  },
  // The owner's preferred look for article images (2026-12-06: "i like animation style images more").
  animation: {
    label: "Animation",
    pickWhen: "the article tells a story, makes an argument or describes a place or an era (most articles)",
    recipe: [
      "A still frame from a hand-drawn 2D animated feature film: painted backgrounds with soft brush texture, clean cel-shaded objects and figures with soft dark outlines, cinematic lighting (often warm light against cool), slightly exaggerated playful proportions, rich harmonious colour.",
      "A small visual gag or telling detail that rewards a second look, in the spirit of the article's humour or argument.",
      "Avoid: 3D or plastic renders, glossy CGI, anime clichés (huge eyes, speed lines), real people's likenesses, any lettering.",
    ],
  },
  diagram: {
    label: "Diagram",
    pickWhen: "the post explains a mechanism, a sequence, a cause and effect, or a before and after in six parts or fewer",
    recipe: [
      "Hand-drawn explainer diagram: black fine-liner on off-white paper, scanned flat, one highlighter accent colour on the key point.",
      "One idea, three to six labelled parts, flowing top to bottom or left to right. A short title is allowed. Large hand-lettered capitals; each label quoted, three words at most, drawn exactly once. Numbers only from the post.",
      "Avoid: pseudo-text, tiny notes, extra arrows, clipart icons, 3D, perspective or glare, hands or pens in the frame.",
    ],
  },
  "text-card": {
    label: "Text card",
    pickWhen: "one number, one sharp contrast or one strong line from the post carries it (never a motivational quote)",
    recipe: [
      "Typographic card: the post's hook (its first line) or the one line the post turns on, quoted from the post, as the main element: a number, or a line of at most seven words (shorten it only by cutting words, never by rewording). An optional supporting line of at most twelve words, also from the post. Never a topic label, a heading or a phrase from the direction. One typeface family in two weights, heavy grotesque sans-serif, near-black on flat warm off-white with faint paper grain, left-aligned, big margins, one hand-drawn accent mark in a warm colour.",
      "Render the text exactly as quoted, once, correctly spelled.",
      "Avoid: misspellings, extra words, emoji, icons, photo backgrounds, gradients, glow, drop shadows, invented handles or logos.",
    ],
  },
} as const;
export type ImagePreset = keyof typeof IMAGE_PRESETS;
export const isImagePreset = (s: string | null | undefined): s is ImagePreset => !!s && Object.hasOwn(IMAGE_PRESETS, s);
// "Mana picks" checks them in this order and takes the first that fits.
const PICK_ORDER: ImagePreset[] = ["text-card", "diagram", "photo", "illustration"];
const CLICHES = "someone frowning at a phone or laptop, handshakes, robots, glowing brains, holograms, lightbulbs, rockets, chess or puzzle pieces, circuit patterns, blue-purple neon";

// Article images pick only from pictures. Text cards and diagrams repeat the
// headline the reader is about to read, and as blog covers they looked like
// slides (2026-12-06: the owner called the gallery's article images trash; most
// were the title on a flat background).
const ARTICLE_PICK_ORDER: ImagePreset[] = ["animation", "photo", "illustration"];

function styleBlock(style: string | null | undefined, order: ImagePreset[] = PICK_ORDER): string {
  if (isImagePreset(style)) return [`STYLE: ${IMAGE_PRESETS[style].label}.`, ...IMAGE_PRESETS[style].recipe].join("\n");
  if (style && style !== "auto" && style !== "line-art") return `STYLE: ${style.replace(/-/g, " ")}.`;
  return [
    "STYLE: pick the one that fits, checking in this order and taking the first match. When two fit, take the one with fewer words in the image.",
    ...order.map((k) => `- ${IMAGE_PRESETS[k].label}, when ${IMAGE_PRESETS[k].pickWhen}:\n  ${IMAGE_PRESETS[k].recipe.join("\n  ")}`),
  ].join("\n");
}

function instructions(req: ImageRequest, aspect: ImageAspect): string {
  if (req.purpose === "library") return [
    "Generate ONE image by calling the image generation tool exactly once. Do not reply with text.",
    "Follow the user's image description, including their requested style and any text to include.",
    `Format: ${ASPECT_SIZE[aspect].words}.`,
  ].join("\n");
  if (req.purpose === "article") return [
    "You make ONE image for a blog article by calling the image generation tool exactly once. Do not reply with text.",
    "It sits above the article (or above one of its sections) on a desktop or phone screen. Its job is to set the scene and make a reader curious, the way a good magazine photo does. It does not summarise the article and never repeats the title.",
    "Read the whole text and find its central idea or its most vivid concrete moment. Show that as one specific scene or object with real texture and detail: a place, an era, a thing someone would actually touch. A picture a reader could describe in five words.",
    `Think of three ideas first and drop any that uses a stock cliché: ${CLICHES}. Keep the most specific one.`,
    "No words, letters or numbers anywhere in the image, unless the author's direction asks for a quoted line. No logos and no real people's likenesses.",
    styleBlock(req.style, ARTICLE_PICK_ORDER),
    refsOf(req).length ? `Match the palette and texture of the attached reference image${refsOf(req).length > 1 ? "s (what they share)" : ""}. Not ${refsOf(req).length > 1 ? "their subjects" : "its subject"}.` : "",
    `FORMAT: ${ASPECT_SIZE[aspect].words}. Keep the subject inside the middle 60% of the width, since phones and thumbnails crop the sides. Rich but natural colour, one clear focal point, no border, watermark or signature.`,
  ].filter(Boolean).join("\n");
  return [
    "You make ONE image for a LinkedIn post by calling the image generation tool exactly once. Do not reply with text.",
    "It has one job: a reader on a phone stops and gets the point in under a second. One focal subject making one point, strong contrast between it and the background.",
    "Tie it to the post's OPENING LINE, not the whole post: show the moment, the mechanism or the number that line is about. Never illustrate the topic generically. A picture never restates the hook word for word; a text card is the exception and quotes it.",
    `Think of three ideas first (an object or scene, a metaphor, a mechanism) and drop any that uses a stock cliché: ${CLICHES}. Draw the one a stranger would get in a second.`,
    "No logos and no real people's likenesses. Any words or numbers in the image come from the post, quoted exactly; invent none.",
    styleBlock(req.style),
    req.styleLock ? `Brand notes for this topic (palette and motifs; where they clash with the style above, the style wins): ${req.styleLock}` : "",
    refsOf(req).length ? `Match the palette and texture of the attached reference image${refsOf(req).length > 1 ? "s (what they share)" : ""}. Not ${refsOf(req).length > 1 ? "their subjects" : "its subject"}.` : "",
    // A brand note once asked for empty space and got a thin row of tiny icons, unreadable in the feed. Scale wins.
    `FORMAT: ${ASPECT_SIZE[aspect].words}, for a LinkedIn post seen on a phone. The focal subject fills a large part of the frame and still reads at 300 pixels wide; never a row of small icons or a small drawing in a big blank page. Keep everything important inside the centre with a margin of about 8% on every side and an empty top-right corner. Text large enough to read on a phone. Neutral white balance. No watermark, logo, signature, border, or text the style doesn't call for.`,
  ].filter(Boolean).join("\n");
}

const refsOf = (req: ImageRequest) => [...(req.references ?? []), ...(req.reference ? [req.reference] : [])].slice(0, 4);

/** Generates one image. Resolves to the PNG bytes and the prompt the model used. */
export async function generateImage(req: ImageRequest, timeoutMs = 3 * 60 * 1000): Promise<{ png: Buffer; prompt: string }> {
  const aspect = req.aspect ?? "4:5";
  const text = [
    req.purpose === "library" ? "IMAGE DESCRIPTION:" : req.purpose === "article" ? "THE ARTICLE:" : "THE POST:",
    req.post,
    // The direction says what to show; words in the image still come from the post. A note once said "voice agent usage" and the card printed it.
    req.direction?.trim() ? `\nDIRECTION FROM THE AUTHOR FOR THIS IMAGE (what to show; any words in the image still come from THE POST, never from here unless quoted from it): ${req.direction.trim()}` : "",
  ].join("\n");
  const content: unknown[] = [{ type: "input_text", text }];
  for (const r of refsOf(req)) content.push({ type: "input_image", image_url: `data:${r.mime};base64,${r.data.toString("base64")}` });

  const endpoint = await responsesEndpoint("images");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint.url, {
      method: "POST",
      signal: ctrl.signal,
      headers: endpoint.headers,
      body: JSON.stringify({
        model: IMAGE_MODEL,
        store: false,
        stream: true,
        instructions: instructions(req, aspect),
        input: [{ role: "user", content }],
        tools: [{ type: "image_generation", output_format: "png" }],
        tool_choice: "auto",
      }),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(redactSecrets(`${endpoint.via === "api-key" ? "OpenAI image API" : "ChatGPT image backend"} ${res.status}: ${body.slice(0, 300)}`));
    let b64 = "";
    let prompt = "";
    let failure = "";
    for (const block of body.split("\n\n")) {
      const line = block.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      type ImageCall = { type?: string; result?: string; revised_prompt?: string };
      let ev: { type?: string; item?: ImageCall; response?: { error?: { message?: string }; output?: ImageCall[] }; message?: string };
      try { ev = JSON.parse(line.slice(6)); } catch { continue; }
      if (ev.type === "response.output_item.done" && ev.item?.type === "image_generation_call" && ev.item.result) {
        b64 = ev.item.result;
        prompt = ev.item.revised_prompt ?? "";
      }
      // The public API also lists the finished image in the completed response; the Codex backend leaves that empty.
      const done = ev.type === "response.completed" && !b64 ? ev.response?.output?.find((o) => o?.type === "image_generation_call" && o.result) : undefined;
      if (done?.result) { b64 = done.result; prompt = done.revised_prompt ?? ""; }
      if (ev.type === "response.failed") failure = ev.response?.error?.message || "the response failed";
      if (ev.type === "error") failure = ev.message || "backend error";
    }
    if (!b64) throw new Error(failure ? `No image: ${failure}` : "No image came back. Try again.");
    return { png: Buffer.from(b64, "base64"), prompt };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw new Error("Image generation timed out after 3 minutes.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Crop and resize to the exact LinkedIn size, as WebP for the library. */
export async function fitForLinkedIn(png: Buffer, aspect: ImageAspect = "4:5"): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const { width, height } = ASPECT_SIZE[aspect];
  return sharp(png).resize({ width, height, fit: "cover", position: "attention" }).webp({ quality: 86 }).toBuffer();
}

/** What a failed image tells the person (the editor's image row, a toast, an
 * agent's tool result). The raw error stays in the log. Known causes get a
 * plain sentence and the step that fixes them; anything else passes through. */
export function imageErrorText(raw: string): string {
  const msg = raw.trim();
  if (/token refresh failed|refresh_token|OAuth credentials not found|missing tokens\.access_token|no refresh_token/i.test(msg)) {
    return "Mana's ChatGPT sign-in has expired, so no image was made. Sign ChatGPT in again for the cockpit, then try again.";
  }
  if (/needs an OpenAI key|has none \(ai\.openaiApiKey\)/i.test(msg)) return msg;
  if (/OpenAI image API 401|Incorrect API key|invalid_api_key/i.test(msg)) {
    return "The owner file's OpenAI key was refused, so no image was made. Check ai.openaiApiKey, then try again.";
  }
  if (/OpenAI image API 429/i.test(msg)) return "The OpenAI key is out of credit or at its rate limit for now, so no image was made.";
  if (/usage_limit_reached|image backend 429/i.test(msg)) {
    const secs = Number(msg.match(/"resets_in_seconds":\s*(\d+)/)?.[1]);
    const when = Number.isFinite(secs) && secs > 0
      ? secs >= 5400 ? ` It resets in about ${Math.round(secs / 3600)} hours.` : ` It resets in about ${Math.max(1, Math.round(secs / 60))} minutes.`
      : "";
    return `ChatGPT's image limit is used up for now.${when}`;
  }
  if (/dev mode/i.test(msg)) return "Images are off in dev mode (no ChatGPT connection).";
  return msg.slice(0, 400) || "The image backend failed without saying why.";
}

// Which drafts have an image on the way, and the last failure per draft, for
// the panel's poll. In memory: a restart drops an in-flight job, and the
// owner just clicks again.
const imaging = new Set<number>();
const failures = new Map<number, string>();
export const imageJobs = {
  start(id: number): boolean { if (imaging.has(id)) return false; imaging.add(id); failures.delete(id); return true; },
  done(id: number, error?: string): void { imaging.delete(id); if (error) failures.set(id, error); },
  snapshot(): { imaging: number[]; imageErrors: Record<number, string> } {
    return { imaging: [...imaging], imageErrors: Object.fromEntries(failures) };
  },
};
