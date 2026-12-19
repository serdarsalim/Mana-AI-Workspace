// Publisher draft checks: pure functions shared by the cockpit editor (live,
// via the client's @shared alias) and the server (the writer, the eval).
//
// Numbers come from research as of 2026-10: LinkedIn shows about 3 lines
// before "...more" (≈140 characters on a phone, ≈210-250 on desktop, each
// line break using a whole line); posts run 600-1,200 characters by
// The owner's choice (the research favours 1,300-1,900; image captions do best
// at 800-1,000); the hard cap is 3,000; a link in the body costs 11-36% reach
// depending on the study. Opening lines: in AuthoredUp's 310k posts (2026)
// engagement falls steadily with first-line length, best under 40 characters,
// so the hook check is 80. The playbook (50_Knowledge/publisher-playbook.md)
// has the rest.

export interface LintProof { id: number; title: string; detail?: string | null; quote?: string | null }
export type CheckLevel = "pass" | "warn" | "fail";
// "reach" checks are the few with evidence behind them (the editor shows
// them as Reach); "style" ones only feed the writer's eval.
export interface DraftCheck { key: string; level: CheckLevel; label: string; detail?: string; kind?: "reach" | "style" }
/** The judge's verdict on a draft's text. `confirmed`: the owner read the
 * unsupported sentences and vouched for them, for this exact text. */
export interface ClaimCheck { at: number; hash: string; unsupported: Array<{ sentence: string; why: string }>; confirmed?: boolean }

export const FOLD_LINES = 3;
export const LINE_CHARS = { mobile: 47, desktop: 75 } as const;
export const TARGET_MIN = 600; // the owner's call (2026-10-18): short posts; 1,500 read as too long
export const TARGET_MAX = 1200;
export const HARD_MAX = 3000;
export const HOOK_MAX = 80;
export const COMMENT_MAX = 1250; // LinkedIn's cap on a comment

/** What LinkedIn shows before "...see more". `cut` = there's more below. */
export function foldPreview(body: string, mode: keyof typeof LINE_CHARS = "mobile"): { shown: string; cut: boolean } {
  const per = LINE_CHARS[mode];
  const text = body.replace(/\s+$/, "");
  let used = 0;
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const need = Math.max(1, Math.ceil(line.length / per));
    if (used + need > FOLD_LINES) {
      const room = (FOLD_LINES - used) * per;
      if (room > 0) out.push(line.slice(0, room).replace(/\s+\S*$/, ""));
      return { shown: out.join("\n").trimEnd(), cut: true };
    }
    out.push(line);
    used += need;
  }
  return { shown: out.join("\n"), cut: false };
}

/** A stored claims verdict (the draft's claim_check JSON), or null when it's missing or malformed. */
export function parseClaimCheck(raw: string | null | undefined): ClaimCheck | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ClaimCheck> | null;
    return v && typeof v.hash === "string" && Array.isArray(v.unsupported) ? (v as ClaimCheck) : null;
  } catch { return null; }
}

/** Cheap stable hash (djb2) so a stored claims check knows if the text changed since. */
export function textHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const digitsOnly = (s: string) => s.replace(/[.,\s]/g, "");

/** Numbers in the post that no linked proof item contains. List markers ("1.")
 * at a line start are structure, not claims, so they're skipped. */
export function untracedNumbers(body: string, proofs: LintProof[]): string[] {
  const hay = proofs.map((p) => `${p.title} ${p.detail ?? ""} ${p.quote ?? ""}`).join(" ");
  const hayDigits = new Set((hay.match(/\d[\d.,]*/g) ?? []).map(digitsOnly));
  const found = new Set<string>();
  for (const line of body.split("\n")) {
    const text = line.replace(/^\s*\d{1,2}[.)]\s+/, "");
    // A digit right after a letter is part of a word (B2B, H2O), not a number.
    for (const m of text.match(/(?<!\p{L})(?:\d[\d.,]*\d|\d)/gu) ?? []) {
      if (!hayDigits.has(digitsOnly(m))) found.add(m);
    }
  }
  return [...found];
}

export function placeholders(body: string): string[] {
  return body.match(/\[NEEDS PROOF[^\]]*\]/gi) ?? [];
}

// Words and moves that make a post read as machine-written (from the
// humanizer rules), English and German. Since mid-2026 LinkedIn flags generic
// templated posts as "AI slop" and within-author data puts each template
// phrase at 3-7% less reach, so the openers and endings the 2026 research
// lists are here too.
const AI_PHRASES: RegExp[] = [
  /\bdelv(e|es|ing)\b/i, /\btapestry\b/i, /\btestament to\b/i, /\b(ever-evolving|fast-paced)\b/i, /\bin today'?s\b/i,
  /\bgame[- ]?changer\b/i, /\bunlock(s|ing)?\b/i, /\bunleash/i, /\belevate(s|d)?\b/i, /\bseamless(ly)?\b/i, /\brobust\b/i,
  /\bleverag(e|es|ing)\b/i, /\bharness(es|ing)?\b/i, /\bpivotal\b/i, /\bembark/i, /\brevolutioni[sz]e/i, /\bcutting-edge\b/i,
  /\bsynerg/i, /\bsupercharge/i, /\bnavigat(e|ing) the\b/i, /\brealm\b/i, /\bhere'?s the thing\b/i, /\blet that sink in\b/i,
  /\b(it'?s|this is|that'?s) not (just|only|about) [^.\n]{1,50}[,;:]\s*(it'?s|but|this is)\b/i,
  /\bunpopular opinion\b/i, /\bhot take\b/i, /\bplot twist\b/i, /^the result\?/im, /\bnobody (talks|tells you) about\b/i,
  /\bwhat nobody tells you\b/i, /\btoday years old\b/i, /\b(thrilled|humbled) to (announce|share)\b/i, /\bread that again\b/i,
  /\bbuckle up\b/i, /\blet me explain\b/i, /\bthat'?s it\. that'?s the post\b/i, /(^|\n)\s*(agree|thoughts)\?\s*$/i,
  /\brepost\s*♻/i, /\bfollow me for more\b/i,
  /\bin der heutigen\b/i, /\bnahtlos/i, /\bbahnbrechend/i, /\brevolutionier/i, /\bgamechanger\b/i,
];

export function aiTells(body: string): string[] {
  const hits: string[] = [];
  for (const re of AI_PHRASES) {
    const m = body.match(re);
    if (m) hits.push(m[0]);
  }
  return hits;
}

export interface LintInput {
  body: string;
  proofs: LintProof[]; // the proof items linked to this draft
  claimCheck?: ClaimCheck | null;
  firstComment?: string | null; // posted right after the post; where links belong
  hasImage?: boolean; // known in the editor; left out, no image check
}

const LINK = /https?:\/\/|\bwww\.[a-z]/i;

export function lintDraft({ body, firstComment, hasImage }: LintInput): DraftCheck[] {
  const checks: DraftCheck[] = [];
  const text = body.trim();
  const chars = text.length;
  const hook = text.split("\n").find((l) => l.trim()) ?? "";

  checks.push(hook.length <= HOOK_MAX
    ? { key: "hook", kind: "reach", level: "pass", label: "Opening line lands before \"see more\"" }
    : { key: "hook", kind: "reach", level: "warn", label: `Opening line is ${hook.length} characters`, detail: `Under ${HOOK_MAX} so it lands before "see more" on a phone.` });

  if (chars > HARD_MAX) checks.push({ key: "length", level: "fail", label: `${chars} characters, over LinkedIn's ${HARD_MAX}` });
  else if (chars < TARGET_MIN) checks.push({ key: "length", kind: "style", level: "warn", label: `${chars} characters, on the short side`, detail: `Posts that do well run ${TARGET_MIN}-${TARGET_MAX}.` });
  else if (chars > TARGET_MAX) checks.push({ key: "length", kind: "style", level: "warn", label: `${chars} characters, on the long side`, detail: `Posts that do well run ${TARGET_MIN}-${TARGET_MAX}.` });
  else checks.push({ key: "length", kind: "style", level: "pass", label: `${chars} characters` });


  // No claims or number checks: the writer is told not to invent facts, and
  // The owner reads every post before it goes out (dropped 2026-10-31).

  const comment = (firstComment ?? "").trim();
  if (LINK.test(text)) checks.push({ key: "link", kind: "reach", level: "warn", label: "Link in the post", detail: "A link in the body costs 11-36% of reach. Move it to the first comment." });
  else checks.push({ key: "link", kind: "reach", level: "pass", label: LINK.test(comment) ? "The link goes in the first comment" : "No link in the post" });
  if (hasImage !== undefined) checks.push(hasImage
    ? { key: "image", kind: "reach", level: "pass", label: "Has an image" }
    : { key: "image", kind: "reach", level: "warn", label: "No image", detail: "Posts with an image stop the scroll more often than text alone." });
  if (comment.length > COMMENT_MAX) checks.push({ key: "comment", level: "fail", label: `First comment is ${comment.length} characters, over LinkedIn's ${COMMENT_MAX}` });
  const tags = text.match(/(^|\s)#[\p{L}\d_]+/gu) ?? [];
  if (tags.length > 3) checks.push({ key: "hashtags", kind: "style", level: "warn", label: `${tags.length} hashtags`, detail: "Three at most; LinkedIn treats them as a nice-to-have." });
  const dashes = (text.match(/—| – /g) ?? []).length;
  if (dashes) checks.push({ key: "dashes", kind: "style", level: "warn", label: `${dashes} em dash${dashes === 1 ? "" : "es"}`, detail: "A strong AI tell. Use a full stop or a comma." });
  const tells = aiTells(text);
  if (tells.length) checks.push({ key: "ai", kind: "style", level: "warn", label: "Sounds machine-written in places", detail: tells.join(", ") });
  return checks;
}

/**
 * Why a post can't go out yet; empty means clear to post. The server refuses
 * to post while this lists anything (Post now, the scheduler and the chat verb
 * all pass through it), and the editor shows the same list before it asks.
 * Every failing check blocks.
 */
export function publishBlockers(body: string, firstComment?: string | null): string[] {
  const reasons = lintDraft({ body, proofs: [], firstComment })
    .filter((c) => c.level === "fail")
    .map((c) => (c.key === "numbers" && c.detail ? `${c.label}: ${c.detail}` : c.label));
  return reasons;
}
