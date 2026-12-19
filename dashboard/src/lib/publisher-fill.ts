// Publisher's older on-demand passes: the image prompt for one draft, and
// YouTube scripts. Post drafting moved to publisher-writer.ts (grounded in
// the proof bank); the July drafter (web research + free invention) and its
// hourly auto-draft tick are gone, because they made up incidents.
//
// Login captured at schedule time, all DB writes inside runAsUser(login, ...).

import { runClaude, runClaudeJson } from "./ai";
import {
  runAsUser,
  getPublisherVertical,
  getPublisherDraft,
  patchPublisherDraft,
  createPublisherDraft,
  notify,
  type PublisherVerticalRow,
} from "./db";


let running = false;

// Server-truth for the panel's progress indicator: true while a script pass
// is in flight.
export function isPublisherGenerating(): boolean {
  return running;
}

// On-demand image prompt for ONE existing draft — the "add image" / "regenerate"
// button in the panel. Unlike the full draft pass this does no research and uses
// no web tools: it turns THIS post + the vertical's style lock into a single
// ready-to-paste prompt, fast. Persists it on the draft and returns it (or null).
export async function generateDraftImagePrompt(login: string, draftId: number): Promise<string | null> {
  const draft = runAsUser(login, () => getPublisherDraft(draftId));
  if (!draft) return null;
  const cfg = draft.vertical_id != null
    ? runAsUser(login, () => getPublisherVertical(draft.vertical_id as number))
    : null;
  const style = cfg?.image_style || "photo";
  const styleLock = cfg?.image_dna
    || "Consistent muted palette, one recurring visual motif, clean flat shapes, generous negative space, no photorealism, no stock-photo look.";
  const prompt = [
    "You write ONE ready-to-paste image prompt for the illustration that will accompany a LinkedIn post. The owner pastes it straight into an image generator, so it must be fully self-contained.",
    "",
    "THE POST:",
    draft.body,
    "",
    "The image's ONE job is to stop the scroll: judged in a fraction of a second at feed size, so a single bold focal point, readable at thumbnail size, strong subject/background contrast. Couple it to the post's OPENING LINE, not the whole post — the image should raise the exact question the first line opens (visual tension), never illustrate the topic generically and never restate the hook literally. Strong shapes: unexpected juxtaposition, absurd scale, a human mid-action at the exact moment of the pain, a before/after in one frame.",
    "Build the prompt as: SUBJECT (the concrete scene in 2-3 sentences — concrete nouns, not moods; no literal text/lettering in the image unless the style is explicitly an infographic) + the STYLE LOCK below copied VERBATIM so every post shares one consistent look.",
    `STYLE: ${style}.`,
    `STYLE LOCK (paste verbatim, do not paraphrase): ${styleLock}`,
    "End with the exact aspect ratio the STYLE LOCK names; if it names none, end with 'Portrait 4:5, 1080x1350.'",
    "",
    'Reply with ONLY compact JSON, no prose, no code fence: {"image_prompt": "the full ready-to-paste prompt"}',
  ].join("\n");
  let imagePrompt = "";
  try {
    // No tools: this pass writes from the post alone, like the writer and the judge.
    imagePrompt = await runClaudeJson<string>(["-p", "--tools", "", "--no-session-persistence", "--max-budget-usd", "0.30", prompt], (v) =>
      typeof v.image_prompt === "string" && v.image_prompt.trim() ? { value: v.image_prompt.trim() } : { problem: "image_prompt is missing" }, 3 * 60 * 1000);
  } catch (e) {
    console.error(`[publisher] image prompt for draft ${draftId} failed:`, e instanceof Error ? e.message : String(e));
    return null;
  }
  runAsUser(login, () => patchPublisherDraft(draftId, { image_prompt: imagePrompt }));
  return imagePrompt;
}

// ── YouTube scripts ─────────────────────────────────────────────────────────
// On-demand only — the tick never generates scripts. Same review-gate flow as
// posts: the script lands as a 'draft' with format='yt_script', and approving
// it never touches the posting webhook (guarded in publishDraft).

export function scheduleYouTubeScript(login: string, verticalId: number, topic?: string, seedDraftId?: number): void {
  setTimeout(() => { void runYtScript(login, verticalId, topic, seedDraftId); }, 50);
}

function buildYtPrompt(cfg: PublisherVerticalRow, topic?: string, seedBody?: string): string {
  const lang = cfg.language === "en"
    ? "English"
    : cfg.language === "tr"
    ? "Turkish (spoken Turkish, never translated English)"
    : cfg.language !== "de" && cfg.language !== "de+en"
    ? `${cfg.language} (the way a native speaker talks, never translated English)`
    : "German (direct, precise, zero US-YouTuber hype — spoken German, never translated English)";
  return [
    "You are a YouTube scriptwriter for the founder of an automation agency. The channel shows the tools he actually builds and the automations behind them — n8n flows, voice AI agents, internal AI tools — for an audience of SMB owners and fellow builders. Your output goes to a human review gate — write ONE complete, ready-to-record script.",
    "",
    seedBody
      ? `SOURCE POST — this LinkedIn post is the seed. Expand its core insight into a full video: same idea, but built out with the demo, the steps, and the detail the post could only gesture at:\n${seedBody}`
      : topic
        ? `TOPIC from the owner — build the video on this: ${topic}`
        : "No topic given — pick the single most useful build/teardown for this audience from the OWNER CONTEXT below (something the owner has actually built, per PROOFS/EXTRA).",
    "",
    "STEP 1 — RESEARCH (1-2 web searches max): check what existing videos on this topic cover and, more importantly, what they MISS or get wrong — that gap is your angle. If the topic is the owner's own tool, search only to sharpen the framing, not the content.",
    "",
    "OWNER CONTEXT:",
    `AUDIENCE: ${cfg.audience || "German SMB owners (Praxen, Handwerk, Agenturen) missing calls and drowning in manual work"}`,
    `OFFER: ${cfg.offer || "(none given)"}`,
    `PROOFS (only source of client numbers): ${cfg.proofs || "(none yet)"}`,
    `OWNER'S OPINIONS: ${cfg.opinions || "(none given)"}`,
    `CTA DESTINATION: ${cfg.cta || "DM the founder"}`,
    cfg.extra ? `EXTRA CONTEXT FROM THE OWNER (verbatim, respect it): ${cfg.extra}` : "",
    "",
    "VOICE — imitate these samples the owner actually wrote, but SPOKEN: even shorter sentences, contractions, thinking-out-loud rhythm. This outranks every YouTube convention:",
    cfg.voice_samples || "(no samples yet — plain, direct, short sentences, no filler)",
    "",
    "HOW RETENTION IS WON (optimize for these, in priority order):",
    "1. The first 20 seconds decide everything. COLD OPEN: name the payoff and the stakes immediately — ideally show the finished result working ('here's the agent answering a real missed call — by the end you'll see exactly how it's built'). NO greeting, NO channel intro, NO 'in this video'.",
    "2. Retention is a chain of open loops: every 60-90 seconds close one loop and open the next. Tease the best part explicitly and early ('the part most people get wrong comes at step 3').",
    "3. SHOW, don't narrate: this is a build/tool video — the screen does the convincing. Write a [SCREEN: …] or [B-ROLL: …] cue for every beat; a beat with nothing to show is a beat to cut.",
    "4. The biggest payoff lands near the END, and the CTA comes after it, understated — one clear next step, no begging for subscribes.",
    "",
    "HARD RULES:",
    `- Language: ${lang}.`,
    "- Target 4-7 minutes: ~650-1100 spoken words of narration (cues excluded).",
    "- No AI slop, no hype adjectives, no 'game-changer'. Sound like a builder walking a friend through his own work.",
    "",
    "FORMAT the body EXACTLY like this (plain text, real line breaks):",
    "TITLE OPTIONS:\n1. … (≤60 chars, curiosity + concrete outcome, no lies)\n2. …\n3. …",
    "THUMBNAIL: one-line visual concept, max 4 words of on-image text",
    "",
    "HOOK (0:00-0:20):\nthe cold open, word for word, with [SCREEN: …] cues",
    "",
    "then the beats, each as:\nBEAT n — label (m:ss):\nnarration word for word, with [SCREEN: …]/[B-ROLL: …] cues inline, ending on the loop into the next beat",
    "",
    "PAYOFF + CTA (last beat): the best moment, then the one next step",
    "",
    "DESCRIPTION: 2-3 plain lines + one line of tags",
    "",
    "STEP 2b — RETENTION PASS. Reread as a bored viewer with one thumb on 'next video': mark every sentence where you'd swipe away, cut or replace it. Check: cold open shows the payoff? a loop opens/closes every 60-90s? every beat has something on screen? the best moment is near the end? Fix silently.",
    "",
    'STEP 3 — reply with ONLY compact JSON, no prose, no code fence: {"body": "the full formatted script with real line breaks", "source_url": "url the angle is grounded in, or null", "source_note": "one line: the angle + the gap existing videos miss", "research": {"queries": ["each web search you ran"], "items": [{"title": "…", "url": "…", "note": "one line"}]}}',
  ].filter(Boolean).join("\n");
}

async function runYtScript(login: string, verticalId: number, topic?: string, seedDraftId?: number): Promise<void> {
  if (running) { setTimeout(() => void runYtScript(login, verticalId, topic, seedDraftId), 60_000); return; }
  const cfg = runAsUser(login, () => getPublisherVertical(verticalId));
  if (!cfg) return;
  running = true;
  try {
    const seed = seedDraftId != null ? runAsUser(login, () => getPublisherDraft(seedDraftId)) : null;
    // No tools (2026-10-10): the web path is what invented facts in July. The
    // prompt still mentions research; grounding or retiring this path is open.
    const raw = await runClaude([
      "-p",
      "--tools", "",
      "--max-budget-usd", "1.00",
      buildYtPrompt(cfg, topic, seed?.body),
    ]).catch(() => ""); // a failed run lands in the "returned nothing usable" notification below
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = match ? (JSON.parse(match[0]) as { body?: unknown; source_url?: unknown; source_note?: unknown; research?: unknown }) : null;
    const body = String(parsed?.body ?? "").trim();
    runAsUser(login, () => {
      if (!body) {
        notify({ source: "publisher", kind: "publisher-draft", title: `The ${cfg.name} YouTube script didn't get written; try again from Publisher.` });
        return;
      }
      const id = createPublisherDraft({
        verticalId,
        pillar: seed?.pillar ?? "teach",
        format: "yt_script",
        body,
        sourceUrl: parsed?.source_url ? String(parsed.source_url) : null,
        sourceNote: parsed?.source_note ? String(parsed.source_note) : null,
        language: cfg.language && cfg.language !== "de+en" ? cfg.language : "de",
        research: parsed?.research ? JSON.stringify(parsed.research) : null,
      });
      notify({
        source: "publisher",
        kind: "publisher-draft",
        title: `Your ${cfg.name} YouTube script is ready to review.`,
        body: `${body.slice(0, 120)}…`,
        dedupKey: `publisher-draft-${id}`,
      });
    });
  } catch (e) {
    console.error(`[publisher] yt script for ${login} failed:`, e instanceof Error ? e.message : String(e));
  } finally {
    running = false;
  }
}
