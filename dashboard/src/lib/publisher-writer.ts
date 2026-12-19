// Publisher writer: drafts a LinkedIn post from the owner's kept proof and his
// real posts. (The second pass that judged every claim was dropped 2026-10-31;
// judgeClaims stays for the offline eval only.)
//
// Since 2026-10-20 the writer also gets the playbook (publisher-playbook.ts),
// and writePost() runs Fix it's editor pass over its draft. Since 2026-10-31
// it writes for reach: his work is material, not a fence, and it leaves no
// placeholders. Nothing posts without the approve gate.
//
// generatePost(), writePost() and judgeClaims() take plain inputs and touch no
// database, so the eval (scripts/publisher-eval.ts) runs them on fixed fixtures.

import {
  runAsUser, getPublisherVertical, listPublisherDrafts, createPublisherDraft, getPublisherDraft, patchPublisherDraft, notify,
  type PublisherPillar,
} from "./db";
import { runClaudeJson, type Checked } from "./ai";
import { proofsForTopic, getProofs, markProofsUsed, type PublisherProofRow } from "./publisher-library";
import { textHash, untracedNumbers, type ClaimCheck } from "./publisher-lint";
import { publisherInsights, FORMAT_LABEL, MIN_MEASURED } from "./publisher-insights";
import { voiceFor, VOICE_MIN_IMPRESSIONS, type VoiceProfile } from "./publisher-voice";
import { fixPost } from "./publisher-fixer";
import { loadPlaybook } from "./publisher-playbook";
import { OWNER } from "./owner";

export const FORMAT_BRIEF: Record<PublisherPillar, string> = {
  proof: "A case study: the situation, what was done, the result from the proof, and what the reader can take from it.",
  teach: `A teardown or how-to: break down how something works or how to do it, grounded in what ${OWNER.firstName} built.`,
  take: "A take: one clear opinion, argued with his own experience from the proof as evidence.",
  story: "A story: one moment from his work, told only as far as the proof goes, then what it taught him.",
};

export interface WriterTopic {
  name: string;
  goal?: string | null;
  audience?: string | null;
  offer?: string | null;
  cta?: string | null;
  opinions?: string | null;
  extra?: string | null;
  language: string; // en | de | tr, or any language he types in (de+en is legacy, written as German)
  formality: string; // du | sie
}

export interface WriterInput {
  topic: WriterTopic;
  pillar: PublisherPillar;
  proofs: Array<Pick<PublisherProofRow, "id" | "kind" | "title" | "detail" | "quote" | "occurred_on" | "shareable">>;
  samples: string[]; // with a voice profile: two full posts; without: up to six, cut at 1,500 characters
  voice?: VoiceProfile | null; // publisher-voice.ts: how he writes, from his best posts
  angle?: string;
  avoidHooks?: string[];
  // From the topic's last 30 days (publisher-insights.ts): the openings of the
  // best posts, and the best format once there are enough numbers.
  landed?: { hooks: Array<{ hook: string; format: PublisherPillar }>; bestFormat?: PublisherPillar | null };
  playbook?: string; // how strong posts work (publisher-playbook.ts); without it, the style rules below alone
}

export interface WrittenPost { body: string; hooks: string[]; proofIds: number[]; questions?: string[] }

function proofBlock(proofs: WriterInput["proofs"]): string {
  if (!proofs.length) return `(none: this post has no proof, so it states no facts about ${OWNER.firstName}'s work, clients or results)`;
  return proofs.map((p) => [
    `[${p.id}] (${p.kind}${p.occurred_on ? `, ${p.occurred_on}` : ""})${p.shareable ? "" : " DON'T NAME THE CLIENT OR PERSON"} ${p.title}`,
    p.detail ? `    detail: ${p.detail}` : "",
    p.quote ? `    from his notes: "${p.quote}"` : "",
  ].filter(Boolean).join("\n")).join("\n");
}

function voiceBlock(input: WriterInput): string {
  const v = input.voice;
  const posts = input.samples.map((s, i) => `--- sample ${i + 1} ---\n${s}`).join("\n");
  if (!v) {
    return [
      input.samples.length ? `VOICE. Imitate these real posts by ${OWNER.firstName}: rhythm, sentence length, how he opens and closes, his words. Don't reuse their content:` : "VOICE: not built yet (none of his posts has earned enough reach to copy). Write the way the playbook describes: plain, direct, short sentences, concrete nouns, no filler.",
      input.samples.length ? posts : "",
    ].join("\n");
  }
  const list = (xs: string[]) => xs.join("; ");
  return [
    `VOICE. How ${OWNER.firstName} writes, from his best posts. It describes style; it is not proof:`,
    `- Tone: ${v.tone}`,
    `- Rhythm: ${v.rhythm}`,
    v.openings.length ? `- How he opens: ${list(v.openings)}` : "",
    v.closings.length ? `- How he closes: ${list(v.closings)}` : "",
    v.vocabulary.length ? `- His words: ${list(v.vocabulary)}` : "",
    v.opinions.length ? `- Views he holds (state them only as his opinion, never as something that happened): ${list(v.opinions)}` : "",
    v.never.length ? `- He never: ${list(v.never)}` : "",
    ...(input.samples.length ? [`Two of his posts in full. Imitate how they sound and move; don't reuse their content:\n${posts}`] : []),
  ].filter(Boolean).join("\n");
}

function languageLine(t: WriterTopic): string {
  const lang = t.language === "de+en" ? "de" : t.language;
  const formal = t.formality === "sie";
  if (lang === "en") return "English.";
  if (lang === "de") return `German, addressing the reader as "${formal ? "Sie" : "du"}". Natural spoken German, never translated English.`;
  if (lang === "tr") return `Turkish, addressing the reader as "${formal ? "siz" : "sen"}". Natural spoken Turkish, never translated English.`;
  return `${lang}. The way a native speaker writes, never translated English.`;
}

export function buildWriterPrompt(input: WriterInput): string {
  const { topic: t } = input;
  return [
    `You write ONE LinkedIn post for ${OWNER.name}. It goes to his review queue; he edits and approves it.`,
    "",
    `TOPIC: ${t.name}`,
    t.goal ? `WHAT POSTING ON THIS SHOULD GET HIM: ${t.goal}` : "",
    t.audience ? `AUDIENCE: ${t.audience}` : "",
    t.offer ? `WHAT HE OFFERS: ${t.offer}` : "",
    t.cta ? `SOFT CALL TO ACTION (optional, at most one line at the end): ${t.cta}` : "",
    t.opinions ? `HIS OPINIONS ON THIS TOPIC: ${t.opinions}` : "",
    t.extra ? `NOTES FROM ${OWNER.firstName.toUpperCase()} (follow them): ${t.extra}` : "",
    `FORMAT: ${FORMAT_BRIEF[input.pillar]}`,
    input.angle ? `ANGLE FROM ${OWNER.firstName.toUpperCase()}: ${input.angle}` : "",
    "",
    "FROM HIS WORK. Things he's done that you can build on. It's a sample, not everything he's done or knows. Each has an id:",
    proofBlock(input.proofs),
    "",
    "THE JOB: a post people stop scrolling for, read to the end and answer. Reach is the goal.",
    "- Write about whatever makes the strongest post on this topic: his work above, his opinions, the angle he gave, or a take of your own he'd stand behind.",
    "- No placeholders or brackets. Write a finished post he could publish as is.",
    "- Items marked DON'T NAME stay anonymous: \"a client\".",
    "- One idea per post.",
    "- No statistics from outside his work: you can't check a source here. The editor pass after you may add a sourced one.",
    "",
    voiceBlock(input),
    "",
    input.landed?.hooks.length
      ? [
          "WHAT LANDED LAST MONTH. His openings that did best recently, best first. They show what his readers respond to: shape, length, tone. Don't repeat their wording.",
          ...input.landed.hooks.map((h) => `- "${h.hook}" (${FORMAT_LABEL[h.format]})`),
          ...(input.landed.bestFormat ? [`${FORMAT_LABEL[input.landed.bestFormat]} posts got the most views on average.`] : []),
        ].join("\n") + "\n"
      : "",
    input.playbook
      ? `PLAYBOOK. How strong posts work, from the writers ${OWNER.firstName} learns from and current LinkedIn evidence. Apply it.\n${input.playbook}\n`
      : "",
    "STYLE:",
    `- Language: ${languageLine(input.topic)}`,
    input.angle ? "- Never open by restating his angle in other words. The first line goes further than the angle: the sharpest concrete thing in the post." : "",
    "- The first line is the hook: under 80 characters, concrete, and it makes the reader need line two. The hook and the start of line two must fit in the first 140 characters, where a phone cuts the post at \"...more\".",
    "- 600 to 1,200 characters. Shorter wins: cut every line that doesn't earn its place. Short paragraphs, one idea each, a blank line between them.",
    "- No em dashes. No links. Hashtags only if truly useful, two at most. Emojis only if the samples use them.",
    "- None of these: delve, landscape, game-changer, unlock, elevate, seamless, leverage, harness, journey, \"in today's fast-paced\", \"it's not just X, it's Y\", \"here's the thing\", \"let that sink in\", lists of exactly three adjectives, a motivational closing line.",
    "- End on a specific question to the reader or a plain statement. No slogan.",
    input.avoidHooks?.length ? `- Don't open like these recent posts:\n${input.avoidHooks.map((h) => `  ${h}`).join("\n")}` : "",
    "",
    'Answer with JSON only: {"body":"the full post","hooks":["two alternative first lines, each a different angle"],"proof_ids":[the ids you used]}',
  ].filter((l) => l !== "").join("\n");
}

/** The writer's answer: {body, hooks[], proof_ids[]}. Exported for the tests. */
export function checkWriterAnswer(v: Record<string, unknown>): Checked<{ body: string; hooks: string[]; proofIds: number[] }> {
  if (typeof v.body !== "string" || !v.body.trim()) return { problem: "body is missing or empty" };
  if (!Array.isArray(v.hooks)) return { problem: "hooks isn't a list" };
  if (!Array.isArray(v.proof_ids)) return { problem: "proof_ids isn't a list" };
  const proofIds = (v.proof_ids as unknown[]).map(Number);
  if (proofIds.some((n) => !Number.isInteger(n))) return { problem: "proof_ids holds something that isn't an id" };
  const hooks = (v.hooks as unknown[]).filter((h): h is string => typeof h === "string").map((h) => h.trim()).filter(Boolean);
  return { value: { body: v.body.trim(), hooks, proofIds } };
}

/** The judge's answer: {unsupported: [{sentence, why}]}. Exported for the tests. */
export function checkJudgeAnswer(v: Record<string, unknown>): Checked<Array<{ sentence: string; why: string }>> {
  if (!Array.isArray(v.unsupported)) return { problem: "unsupported isn't a list" };
  const items = v.unsupported as unknown[];
  if (items.some((u) => !u || typeof u !== "object" || typeof (u as { sentence?: unknown }).sentence !== "string")) {
    return { problem: "an unsupported item has no sentence" };
  }
  return {
    value: (items as Array<{ sentence: string; why?: unknown }>)
      .map((u) => ({ sentence: u.sentence.trim(), why: String(u.why ?? "").trim() }))
      .filter((u) => u.sentence),
  };
}

/** Writes one post. Throws with the cause (CLI error, or JSON that didn't fit twice). */
export async function generatePost(input: WriterInput): Promise<WrittenPost> {
  const a = await runClaudeJson(["-p", "--tools", "", "--no-session-persistence", "--max-budget-usd", "1.00", buildWriterPrompt(input)], checkWriterAnswer, 5 * 60 * 1000);
  // The model may only cite proof it was given.
  const allowed = new Set(input.proofs.map((p) => p.id));
  return { body: a.body, hooks: a.hooks.slice(0, 2), proofIds: [...new Set(a.proofIds.filter((n) => allowed.has(n)))] };
}

/** Write it for me: the writer's draft, then Fix it's editor pass with the
 * playbook (facts from the proof the draft used, nothing else). When the pass
 * fails, the writer's draft stands; `log` hears why. Throws only when the
 * writer does. */
export async function writePost(input: WriterInput, log: (line: string) => void = () => {}): Promise<WrittenPost> {
  const draft = await generatePost(input);
  if (!input.playbook) return draft;
  const used = input.proofs.filter((p) => draft.proofIds.includes(p.id));
  try {
    const edited = await fixPost({
      body: draft.body,
      title: input.angle,
      topic: input.topic,
      voice: input.voice,
      samples: input.voice ? [] : input.samples,
      proofs: used,
      playbook: input.playbook,
      format: input.pillar,
    });
    // A number the pass added that the proof lacks: keep the writer's version rather than ship a doubt.
    if (edited.warnings.length) {
      log(`editor pass added unbacked numbers, kept the writer's draft: ${edited.warnings.join(" ")}`);
      return draft;
    }
    return { body: edited.body, hooks: edited.hooks.length ? edited.hooks : draft.hooks, proofIds: draft.proofIds, questions: edited.questions };
  } catch (e) {
    log(`editor pass failed, kept the writer's draft: ${e instanceof Error ? e.message : String(e)}`);
    return draft;
  }
}

/** Second pass: which sentences state facts the proof doesn't back? Throws with the cause. */
export async function judgeClaims(body: string, proofs: WriterInput["proofs"], topic?: Pick<WriterTopic, "offer" | "audience"> | null): Promise<ClaimCheck> {
  const stated = [topic?.offer ? `What he offers: ${topic.offer}` : "", topic?.audience ? `Who he serves: ${topic.audience}` : ""].filter(Boolean);
  const prompt = [
    "You check a LinkedIn draft against the proof it may draw on. List every sentence that states a fact about the author's work, clients, results, numbers, events, places or tools that the PROOF does not support.",
    "A sentence is unsupported when it adds a specific the proof lacks: a number, a name, a place, a date, a quote, a reaction, or a detail of an event. Opinions, advice, general statements, questions and [NEEDS PROOF] placeholders are fine.",
    "",
    "PROOF:",
    proofBlock(proofs),
    ...(stated.length ? ["", `ALSO SUPPORTED (${OWNER.firstName}'s own description of his business):`, ...stated] : []),
    "",
    "DRAFT:",
    body,
    "",
    'Answer with JSON only: {"unsupported":[{"sentence":"the exact sentence from the draft","why":"what the proof doesn\'t back, in a few words"}]}',
  ].join("\n");
  const unsupported = await runClaudeJson(["-p", "--tools", "", "--no-session-persistence", "--max-budget-usd", "0.50", prompt], checkJudgeAnswer, 3 * 60 * 1000);
  return { at: Date.now(), hash: textHash(body.trim()), unsupported };
}

// ── DB-bound wrappers for the cockpit ─────────────────────────────────────

let writing = false;
export function isWriting(): boolean {
  return writing;
}

// The last draft that failed, so New post can say why instead
// of waiting out its timer. In memory only: a restart forgets it.
let lastDraftError: { at: number; message: string } | null = null;
export function draftError(): { at: number; message: string } | null {
  return lastDraftError;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** No pillar: the topic's next format from its results (best average, never the last one twice). */
export interface DraftRequest {
  verticalId: number; pillar?: PublisherPillar; proofIds?: number[]; angle?: string;
  vaultRoot: string; // where the playbook lives
  /** Runs once the draft is saved (the server starts its image here). */
  onCreated?: (draftId: number) => void;
}

/** Starts a background draft. False when one is already being written. */
export function scheduleGroundedDraft(login: string, req: DraftRequest): boolean {
  if (writing) return false;
  writing = true;
  setTimeout(() => {
    void writeDraft(login, req)
      .catch((e) => console.error(`[publisher] draft for ${login} failed:`, e instanceof Error ? e.message : String(e)))
      .finally(() => { writing = false; });
  }, 50);
  return true;
}

async function writeDraft(login: string, req: DraftRequest): Promise<void> {
  const ctx = runAsUser(login, () => {
    const v = getPublisherVertical(req.verticalId);
    if (!v) return null;
    const all = proofsForTopic(v.id);
    const chosen = req.proofIds?.length ? getProofs(req.proofIds).filter((p) => p.status === "active") : all.slice(0, 25);
    const topicDrafts = listPublisherDrafts({ verticalId: v.id });
    const avoidHooks = topicDrafts
      .slice(0, 10).map((d) => (d.body.split("\n").find((l) => l.trim()) || "").slice(0, 100)).filter(Boolean);
    const insight = publisherInsights(topicDrafts, 30, { topicIds: [v.id] })[0]!;
    return { v, chosen, avoidHooks, insight };
  });
  if (!ctx) return;
  const { v, chosen, avoidHooks, insight } = ctx;
  // The profile (built once per sample set) and two full posts; or six recent posts when there's no profile yet.
  const { profile, samples } = await voiceFor(login, v);
  const pillar = req.pillar ?? insight.nextFormat;
  const landed = {
    // Only openings readers proved: a "best" post nobody saw teaches nothing.
    hooks: insight.top.filter((p) => (p.impressions ?? 0) >= VOICE_MIN_IMPRESSIONS).map((p) => ({ hook: p.hook, format: p.format })),
    bestFormat: insight.measured >= MIN_MEASURED ? insight.bestFormat : null,
  };
  let post: WrittenPost;
  try {
    post = await writePost(
      { topic: v, pillar, proofs: chosen, samples, voice: profile, angle: req.angle, avoidHooks, landed, playbook: loadPlaybook(req.vaultRoot) },
      (line) => console.error(`[publisher] draft for ${login}: ${line}`),
    );
  } catch (e) {
    lastDraftError = { at: Date.now(), message: errorText(e) };
    runAsUser(login, () => notify({ source: "publisher", kind: "publisher-draft", title: `The ${v.name} draft didn't get written; press New post in Publisher to try again.` }));
    return;
  }
  const id = runAsUser(login, () => {
    const id = createPublisherDraft({
      verticalId: v.id,
      pillar,
      body: post.body,
      language: v.language && v.language !== "de+en" ? v.language : "de",
      hooks: post.hooks.length ? JSON.stringify(post.hooks) : null,
      proofIds: JSON.stringify(post.proofIds),
      sourceNote: req.angle?.trim() || null,
      questions: post.questions?.length ? JSON.stringify(post.questions) : null,
    });
    markProofsUsed(post.proofIds);
    const asks = post.questions?.length ?? 0;
    notify({
      source: "publisher",
      kind: "publisher-draft",
      title: `Your ${v.name} draft is ready to review.`,
      body: `${post.body.split("\n")[0]?.slice(0, 120) ?? ""}${asks ? ` · ${asks} question${asks === 1 ? "" : "s"} for you` : ""}`,
      dedupKey: `publisher-draft-${id}`,
    });
    return id;
  });
  req.onCreated?.(id);
}
