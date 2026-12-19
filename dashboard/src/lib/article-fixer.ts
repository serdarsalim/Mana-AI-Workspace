// Mana's article pass: Improve it for blog articles, the notes the owner writes
// for his blog. The same engine as Publisher's (publisher-fixer.ts): research
// on strong articles, a playbook, his voice once it exists, no facts about him he didn't give, sourced outside
// numbers, and an opening that goes further than the title. The difference is
// the format: a Markdown article with headings, from the article playbook.
//
// fixArticle() takes plain inputs and touches no files, so it can be tested
// against a stub CLI. Chat runs it on the open note (server.ts, improve-note).

import { runClaudeJson, type Checked } from "./ai";
import { echoesTitle, voiceLines } from "./publisher-fixer";
import type { VoiceProfile } from "./publisher-voice";
import { OWNER } from "./owner";

export interface ArticleInput {
  markdown: string; // the note as it is: the first line is the title
  note?: string; // his steer for this pass
  voice?: VoiceProfile | null;
  samples?: string[];
  playbook: string; // the article playbook
  postRules?: string; // the voice and never-say parts of the post playbook
  /** keep: his images stay where he put them. replace: take them out and plan new
   * ones ("images"). remove: take them out. */
  images?: "keep" | "replace" | "remove";
}

/** An image inside the article: the "## " heading it goes under, and what it shows. */
export interface SectionImage { heading: string; show: string }

export interface FixedArticle {
  markdown: string;
  reply: string;
  image: string; // what the header image should show
  images: SectionImage[]; // pictures inside the article, when images were replaced
  changes: string[];
  questions: string[];
}

/** The note's title: its first line, without the heading marks. Exported for the tests. */
export function titleOf(markdown: string): string {
  return (markdown.split("\n").find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").trim();
}

/** The article's opening: the first paragraph after the title and an italic one-line summary. */
function openingOf(markdown: string): string {
  const paras = markdown.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).slice(1);
  return paras.find((p) => !/^(_[^_]+_|\*[^*]+\*|!\[|<img|#)/.test(p)) ?? "";
}

function imageRule(mode: "keep" | "replace" | "remove"): string {
  if (mode === "replace") return "IMAGES: he wants new ones. Remove every image in the note (Markdown images and <img> tags). In \"images\", plan two or three pictures inside the article, under the sections where a picture helps the reader most (a mechanism, a before and after, a moment): give the exact \"## \" heading and what it shows, drawn from that section's main point and any style or reasons he gave. Put the header image's idea in \"image\". Mana draws them all after your pass.";
  if (mode === "remove") return "IMAGES: remove every image in the note (Markdown images and <img> tags). Leave \"image\" empty.";
  return "IMAGES: keep every image he placed (Markdown images and <img> tags) exactly as written, in the section it belongs to.";
}

export function buildArticlePrompt(input: ArticleInput, retryNote = ""): string {
  return [
    `You are the editor of ${OWNER.name}'s blog. Make the NOTE into the strongest article it can be, using the ARTICLE PLAYBOOK, while it stays his: his point, his opinions, and only the facts about him that the note holds. He reads your version next and can undo it.`,
    "",
    "FIRST, RESEARCH. Search the web for three to five recent articles on this same subject that clearly did well (widely shared, ranking high, from writers known for depth). Study their titles, openings, headings and endings. Never copy their words; use what makes them work. While you search, you may also find one to three solid outside numbers that back the article's point (see rule 1).",
    "",
    "ARTICLE PLAYBOOK. Apply it together with what the examples show:",
    input.playbook,
    "",
    input.postRules ? `VOICE AND WHAT NEVER TO SAY (from his post playbook, they apply to articles too):\n${input.postRules}\n` : "",
    voiceLines(input),
    "",
    "THE NOTE, in Markdown; the first line is the title. It may be a finished article, a rough draft, notes, or just a title and a few lines. Either way, hand back an article worth reading. If he wrote instructions to you in it, follow them and leave them out of the article. If he asks you something, answer it in your reply. If he says what the image should show, put that in \"image\":",
    "<<<",
    input.markdown.trim(),
    ">>>",
    input.note?.trim() ? `\nHIS NOTE FOR THIS PASS. Do it: ${input.note.trim()}` : "",
    "",
    "RULES.",
    "1. Keep the numbers and names he wrote as he wrote them. You may add an outside number you found when it makes the point land harder, only from an independent study, survey, official statistic or reputable publication, named in the sentence and linked. No vendor marketing claims, no number whose source you can't name, never an invented, rounded-up or blended figure.",
    "2. Keep his opinions. You may say them more sharply.",
    "3. No placeholders or brackets. Where a missing specific matters, write so the article works without it and ask for it in questions.",
    "4. Keep the note's language. He must still sound like himself.",
    "5. Markdown only: the first line is \"# \" and the title; then the one-line summary in italics; then the body with \"## \" headings. Keep his links.",
    imageRule(input.images ?? "keep"),
    "6. 800 to 1,800 words unless his note asks otherwise or the material only supports less; never pad. If the note is only an idea or a title, write the full article from it.",
    "7. No em dashes.",
    "8. The opening paragraph goes further than the title: never restate the title in other words.",
    "",
    "QUESTIONS. Ask only for specifics that would clearly make this article stronger and that only he knows. One line each, three at most. None when the article is already specific.",
    retryNote,
    "",
    `Answer with JSON only: {"markdown":"the full article","reply":"two to four plain sentences to him: answer anything he asked, your honest take on whether this article will get read and why, and the one or two things only he can add that would make it stronger","image":"what the header image should show: for a text card, the exact line from your article to quote (its title or its one-sentence answer); otherwise the scene or diagram",${input.images === "replace" ? '"images":[{"heading":"the exact ## heading the picture goes under","show":"what it shows, from that section\'s point"}],' : ""}"changes":["up to five short notes on what you changed and why"],"questions":["..."]}`,
  ].filter((l) => l !== "").join("\n");
}

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean) : [];

/** The editor's answer. Exported for the tests. */
export function checkArticleAnswer(v: Record<string, unknown>): Checked<FixedArticle> {
  if (typeof v.markdown !== "string" || !v.markdown.trim()) return { problem: "markdown is missing or empty" };
  if (!/^#\s+\S/.test(v.markdown.trim())) return { problem: "markdown must start with \"# \" and the title" };
  return {
    value: {
      markdown: v.markdown.trim(),
      reply: typeof v.reply === "string" ? v.reply.trim() : "",
      image: typeof v.image === "string" ? v.image.trim().slice(0, 500) : "",
      images: (Array.isArray(v.images) ? v.images : []).flatMap((x): SectionImage[] => {
        const o = x && typeof x === "object" ? (x as { heading?: unknown; show?: unknown }) : null;
        return o && typeof o.heading === "string" && typeof o.show === "string" && o.heading.trim() && o.show.trim()
          ? [{ heading: o.heading.replace(/^#+\s*/, "").trim().slice(0, 200), show: o.show.trim().slice(0, 500) }] : [];
      }).slice(0, 3),
      changes: strings(v.changes).slice(0, 5),
      questions: strings(v.questions).slice(0, 3),
    },
  };
}

/** One article pass. Throws with the cause (CLI error, or JSON that didn't fit twice). */
export async function fixArticle(input: ArticleInput): Promise<FixedArticle> {
  const run = (retryNote: string) => runClaudeJson(
    ["-p", "--tools", "WebSearch", "--allowedTools", "WebSearch", "--no-session-persistence", "--max-budget-usd", "2.50", buildArticlePrompt(input, retryNote)],
    checkArticleAnswer, 10 * 60 * 1000,
  );
  let a = await run("");
  // An opening that only repeats the title wastes the paragraph that decides whether they read on.
  const title = titleOf(a.markdown);
  if (echoesTitle(openingOf(a.markdown), title)) {
    a = await run(`\nYOUR LAST VERSION OPENED WITH "${openingOf(a.markdown).slice(0, 200)}", which only restates the title. Open with something that goes further.`);
  }
  return a;
}
