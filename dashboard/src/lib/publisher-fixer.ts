// Publisher's Fix it: an editor's pass over a draft, using the playbook and
// the owner's voice, aimed at reach.
//
// It may cut, reorder, merge, sharpen wording and rewrite the opening, and
// keeps the numbers and names he wrote. When a specific only he knows would
// make the post much stronger, it asks (three questions at most).
//
// Two callers: the editor's Fix it button (his drafts and Mana's), and Write
// it for me, as the pass after the writer. fixPost()
// takes plain inputs and touches no database, so the eval can run it.

import { runAsUser, getPublisherDraft, getPublisherVertical, type PublisherPillar } from "./db";
import { runClaudeJson, type Checked } from "./ai";
import { untracedNumbers } from "./publisher-lint";
import { loadPlaybook } from "./publisher-playbook";
import { voiceFor, type VoiceProfile } from "./publisher-voice";
import { OWNER } from "./owner";

/** The four shapes a post can take, as Results count them. */
export const SHAPES: Record<PublisherPillar, string> = {
  proof: "a case study: what happened on a client's or his own project, what was done, what came of it",
  teach: "a how-to: how to do or think about something, as steps or a breakdown",
  take: "an opinion: one view, argued with his experience as the evidence",
  story: "a story: one moment from his work and what it taught him",
};
const PILLARS = Object.keys(SHAPES) as PublisherPillar[];

export interface FixInput {
  body: string;
  title?: string | null; // what he wants the post to be about
  note?: string; // his steer for this pass, e.g. "punchier start"
  answers?: Array<{ question: string; answer: string }>; // his answers to Mana's questions: facts he supplied
  topic: { name: string; audience?: string | null; offer?: string | null; cta?: string | null; language: string; formality: string };
  voice?: VoiceProfile | null;
  samples?: string[]; // his posts, only when there's no voice profile
  proofs?: Array<{ id: number; title: string; detail?: string | null; quote?: string | null }>;
  playbook: string;
  /** Keep this shape (Write it for me's pass). Omitted: the editor names the shape it sees. */
  format?: PublisherPillar;
}

export interface FixedPost {
  body: string;
  reply: string; // Mana to him: answers to what he asked, its honest take, a suggestion or two
  image: string; // what he asked the image to show, when he did; else ""
  changes: string[]; // what changed and why, in plain words
  questions: string[]; // specifics only he knows that would make it stronger
  hooks: string[]; // two other openings
  format: PublisherPillar;
  warnings: string[]; // numbers none of the inputs hold, for him to check
}

/** His voice for a prompt: the profile once his posts earned it, else two posts, else none. Shared with the article pass. */
export function voiceLines(input: Pick<FixInput, "voice" | "samples">): string {
  const v = input.voice;
  if (v) {
    const list = (xs: string[]) => xs.join("; ");
    return [
      "HIS VOICE, from his best posts. Style only, not facts:",
      `- Tone: ${v.tone}`,
      `- Rhythm: ${v.rhythm}`,
      v.openings.length ? `- How he opens: ${list(v.openings)}` : "",
      v.closings.length ? `- How he closes: ${list(v.closings)}` : "",
      v.vocabulary.length ? `- His words: ${list(v.vocabulary)}` : "",
      v.never.length ? `- He never: ${list(v.never)}` : "",
    ].filter(Boolean).join("\n");
  }
  const posts = (input.samples ?? []).slice(0, 2).map((s, i) => `--- his post ${i + 1} ---\n${s.slice(0, 1200)}`);
  return posts.length
    ? ["HIS VOICE. Two of his posts. Match how they sound; never reuse their content:", ...posts].join("\n")
    : "VOICE: not built yet. None of his posts has earned enough reach to copy, so don't preserve the draft's style. Keep his point and opinions; write it the way the playbook and the strong examples you found do.";
}

export function buildFixPrompt(input: FixInput, retryNote = ""): string {
  const t = input.topic;
  const answers = (input.answers ?? []).filter((a) => a.answer.trim());
  const proofs = input.proofs ?? [];
  const formal = t.formality === "sie";
  const german = t.language === "de" || t.language === "de+en" ? `; German addresses the reader as "${formal ? "Sie" : "du"}"`
    : t.language === "tr" ? `; Turkish addresses the reader as "${formal ? "siz" : "sen"}"` : "";
  return [
    `You are the editor of ${OWNER.name}'s LinkedIn posts. Make the DRAFT as strong as it can be, using the PLAYBOOK, while it stays his post: his point, his opinions, and only the facts about him that the draft and his answers hold. He reads your version next and can undo it.`,
    "",
    `TOPIC: ${t.name}`,
    t.audience ? `HIS READERS: ${t.audience}` : "",
    t.offer ? `WHAT HE OFFERS: ${t.offer}` : "",
    t.cta ? `HIS USUAL CALL TO ACTION (one line at most, and only if the draft has one or it fits naturally): ${t.cta}` : "",
    "",
    "FIRST, RESEARCH. Search the web for three to five recent posts or short essays on this same subject that clearly did well (many reactions, widely shared, from writers known for reach). Study how they open, how they're built, their rhythm and how they end. Never copy their words; use what makes them work. While you search, you may also find one solid outside number that backs the post's point (see rule 1).",
    "",
    "PLAYBOOK. How strong posts work. Apply it together with what the examples show:",
    input.playbook,
    "",
    voiceLines(input),
    "",
    input.title?.trim() ? `WHAT THE POST IS ABOUT (his title, a label for you, never a line of the post): ${input.title.trim()}\n` : "",
    "THE DRAFT. It may be a finished post, a rough version or just a line or two of an idea. Either way, hand back a post worth reading. If he wrote instructions to you in it (\"make this about the pause\", \"add the client story here\"), follow them and leave them out of the post. If he asks you something (\"is this a good post?\"), answer it in your reply. If he says what the image should show, put that in \"image\":",
    "<<<",
    input.body.trim(),
    ">>>",
    input.note?.trim() ? `\nHIS NOTE FOR THIS PASS. Do it: ${input.note.trim()}` : "",
    answers.length
      ? `\nHIS ANSWERS TO MANA'S QUESTIONS. Facts from him: work them in where they make the post stronger.\n${answers.map((a) => `- Q: ${a.question}\n  A: ${a.answer.trim()}`).join("\n")}`
      : "",
    proofs.length
      ? `\nFROM HIS WORK. Material you may also use:\n${proofs.map((p) => `- ${p.title}${p.detail ? `. ${p.detail}` : ""}${p.quote ? ` (his notes: "${p.quote}")` : ""}`).join("\n")}`
      : "",
    "",
    "RULES. The goal is reach: a post people stop for, read to the end and answer.",
    "1. Keep the numbers and names he wrote as he wrote them. You may add an outside number you found while researching when it makes the point land harder, and only when the post names its source in plain words (\"a 2025 Salesforce survey of 3,000 owners\"): an independent study, survey, official statistic or reputable publication. Vendor marketing claims and numbers with no source you can name stay out. Never invent, round up or blend a number. One or two outside numbers at most; his own experience stays the core.",
    "2. Keep his opinions. You may say them more sharply.",
    "3. No placeholders or brackets. Where a missing specific matters, write the sentence so the post works without it, and ask for it in questions.",
    `4. Keep the draft's language${german}. Keep his way of speaking; he must still sound like himself.`,
    "5. 600 to 1,200 characters unless his note asks otherwise. If the draft is only an idea, write the full post from it. A short post that says everything beats a long one; never pad.",
    "6. No em dashes. No links in the body. Two hashtags at most, and only if the draft had hashtags.",
    input.format
      ? `7. The post is ${SHAPES[input.format]}. Keep that shape and answer "format":"${input.format}".`
      : `7. Name the post's shape in "format": ${PILLARS.map((p) => `"${p}" is ${SHAPES[p]}`).join("; ")}.`,
    "8. Line 1 is all most readers see before \"...more\". Never open by restating his title or the draft's first line in other words. Line 1 goes further than the title: the sharpest concrete thing the post holds (a moment, a result, what it cost, a belief turned over) that makes the reader need line 2. The same goes for the two other first lines in \"hooks\".",
    "",
    "QUESTIONS. Ask only for specifics that would clearly make this post stronger and that only he knows: a before and after number, the concrete moment, what exactly was done, who it was for (anonymous is fine). One line each, answerable in one line, three at most. None when the post is already specific, and never about something the draft already says.",
    retryNote,
    "",
    'Answer with JSON only: {"body":"your version of the post","reply":"two to four plain sentences to him: answer anything he asked, your honest take on whether this post will land and why, and the one or two things that would make it land harder that only he can add","image":"empty unless he said what the image should show; then that, as a direction that fits your version, and if it should carry words, the exact line from your post to show (its first line or the line it turns on), never a label from his notes","changes":["up to five short notes on what you changed and why, in plain words"],"questions":["..."],"hooks":["two other first lines, each a different angle"],"format":"proof|teach|take|story"}',
  ].filter((l) => l !== "").join("\n");
}

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean) : [];

/** The editor's answer. Exported for the tests. */
export function checkFixAnswer(v: Record<string, unknown>): Checked<Omit<FixedPost, "warnings" | "format"> & { format: PublisherPillar | null }> {
  if (typeof v.body !== "string" || !v.body.trim()) return { problem: "body is missing or empty" };
  if (/\[NEEDS PROOF/i.test(v.body)) return { problem: "body still has a [NEEDS PROOF] placeholder" };
  return {
    value: {
      body: v.body.trim(),
      reply: typeof v.reply === "string" ? v.reply.trim() : "",
      image: typeof v.image === "string" ? v.image.trim().slice(0, 500) : "",
      changes: strings(v.changes).slice(0, 5),
      questions: strings(v.questions).slice(0, 3),
      hooks: strings(v.hooks).slice(0, 2),
      format: PILLARS.includes(v.format as PublisherPillar) ? (v.format as PublisherPillar) : null,
    },
  };
}

/** Numbers in `body` that none of the edit's inputs hold. Exported for the tests. */
export function newNumbers(input: Pick<FixInput, "body" | "answers" | "proofs">, body: string): string[] {
  const allowed = [
    input.body,
    ...(input.answers ?? []).map((a) => `${a.question} ${a.answer}`),
    ...(input.proofs ?? []).map((p) => `${p.title} ${p.detail ?? ""} ${p.quote ?? ""}`),
  ].join("\n");
  return untracedNumbers(body, [{ id: 0, title: allowed }]);
}

const words = (s: string) => new Set(s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2));

/** True when the post's first line mostly restates the title: at least three
 * of its words and 70% of them. Exported for the tests. */
export function echoesTitle(body: string, title: string | null | undefined): boolean {
  const t = words(title ?? "");
  if (t.size < 3) return false;
  const first = words(body.split("\n").find((l) => l.trim()) ?? "");
  let shared = 0;
  for (const w of t) if (first.has(w)) shared++;
  return shared >= 3 && shared / t.size >= 0.7;
}

/** One editor's pass. Throws with the cause (CLI error, or JSON that didn't fit twice). */
export async function fixPost(input: FixInput): Promise<FixedPost> {
  const run = (retryNote: string) => runClaudeJson(
    // WebSearch only: strong posts on the same subject are the model, not his old ones.
    ["-p", "--tools", "WebSearch", "--allowedTools", "WebSearch", "--no-session-persistence", "--max-budget-usd", "1.50", buildFixPrompt(input, retryNote)],
    checkFixAnswer, 7 * 60 * 1000,
  );
  let a = await run("");
  // A first line that only repeats the title wastes the one line everyone sees: one more pass.
  if (echoesTitle(a.body, input.title)) {
    a = await run(`\nYOUR LAST VERSION OPENED WITH "${a.body.split("\n").find((l) => l.trim())}", which only restates his title. Open with something that goes further.`);
  }
  return { ...a, format: input.format ?? a.format ?? "story", warnings: [] };
}

// ── DB-bound wrapper for the cockpit ───────────────────────────────────────

const fixing = new Set<number>();
/** Drafts with a pass running (the editor's or chat's), for the panel to show. */
export const fixingIds = (): number[] => [...fixing];

export interface FixRequest {
  note?: string;
  answers?: Array<{ question: string; answer: string }>;
  vaultRoot: string; // where the playbook lives
}

/** Fix it on a saved draft's current text. Null when the draft is gone, "busy" while
 * a pass on it is running; throws with the cause. Saves nothing: the editor applies
 * the result, so Undo and autosave stay in one place. */
export async function fixDraft(login: string, draftId: number, req: FixRequest): Promise<FixedPost | "busy" | null> {
  if (fixing.has(draftId)) return "busy";
  const ctx = runAsUser(login, () => {
    const d = getPublisherDraft(draftId);
    if (!d) return null;
    // No saved work: Improve it works from the post, the playbook and the web.
    return { d, v: d.vertical_id != null ? getPublisherVertical(d.vertical_id) : null };
  });
  if (!ctx) return null;
  fixing.add(draftId);
  try {
    const { d, v } = ctx;
    const topic = v ?? { name: "General", language: d.language && d.language !== "de+en" ? d.language : "de", formality: "du" };
    const voice = v ? await voiceFor(login, v) : { profile: null, samples: [] };
    return await fixPost({
      body: d.body,
      title: d.source_note,
      note: req.note,
      answers: req.answers,
      topic,
      voice: voice.profile,
      samples: voice.profile ? [] : voice.samples,
      playbook: loadPlaybook(req.vaultRoot),
    });
  } finally {
    fixing.delete(draftId);
  }
}
