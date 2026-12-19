// What a line says, decided by rules rather than a model, so the room's
// rules can be enforced on the server and audited the same way every week:
//
//   about his message   is it about his goals or tasks, does it ask for an
//                       action or a review, is it a yes, a skip, explicit
//                       about deleting
//   about a reply       sentences, offers to help, claims of having done
//                       something, tallies, mentions of his planner
//
// They're deliberately plain. A false "this asked for an action" lets a
// requested action through; a false "no" makes it say it didn't act, which
// is honest. Both are visible in the turn log.

// Hyphenated words stay whole: "pre-orders" is one word, not "pre" and "orders".
const words = (s: string) => s.toLowerCase().match(/[a-z0-9']+(?:-[a-z0-9']+)*/g) ?? [];

/** Sentences in a reply. Abbreviations and decimals don't end one; a
 * proposal like "So: *Acme: ship reporting*?" is one sentence. */
export function sentences(text: string): string[] {
  const clean = text
    .replace(/\[\[[^\]]*\]\]/g, " ")
    .replace(/\b(e\.g|i\.e|etc|vs|approx|incl)\./gi, "$1")
    .replace(/(\d)\.(\d)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return [];
  return clean.split(/(?<=[.!?])["'*)\]]*\s+(?=["'*(]*[A-Z0-9])/).map(s => s.trim()).filter(s => /[a-z0-9]/i.test(s));
}

export const sentenceCount = (text: string) => sentences(text).length;

const PLANNER_WORDS = /\b(goals?|tasks?|to-?dos?|todo list|weekly|this week'?s (list|tasks)|the week|parked|parking lot|backlog|commitments?|key results?|krs?|deadlines?|planner|ideas list)\b/i;

const VERBS = "add|adding|put|park|parking|unpark|rename|renaming|retitle|reword|call it|change|set|mark|tick|check off|cross off|finish(?:ed)?|complete(?:d)?|done|remove|delete|drop|archive|kill|hide|unhide|show|promote|move|carry|push|bump|load|open|undo|restore|clear|scrap|ditch|get rid of|make it|swap|link|attach|reorder|split|merge";
const ACTION_VERBS = new RegExp(`\\b(${VERBS})\\b`, "i");
// The verb's object is a row on his screen: "rename this", "park those two",
// "delete the Acme one". Not "I finished my run this morning".
const ON_SCREEN = new RegExp(`\\b(${VERBS})\\b(?:\\s+\\S+){0,2}?\\s+(this|that|these|those|it|them)\\b(?!\\s+(morning|afternoon|evening|night|weekend|week|year|month|time)\\b)|\\b(${VERBS})\\b\\s+the\\s+(?:\\S+\\s+){0,4}?(one|ones)\\b`, "i");

/** He talks about his goals, tasks or parked items: the words, a row by
 * name, or an action on "this" / "that one" (a row on his screen). */
export function isTaskMessage(message: string, rowTitles: string[] = []): boolean {
  if (PLANNER_WORDS.test(message) || isReviewRequest(message) || ON_SCREEN.test(message)) return true;
  return rowTitles.some(t => mentionsTitle(message, t));
}

/** He points at something on his screen: "this one", "those two", "the Acme one", "this task". */
export function refersToScreen(message: string): boolean {
  return /\b(this|that) (one|task|goal|idea|item|row|key result)\b|\b(these|those)\b|\bthe [\w'-]+ ones?\b|\b(this|that)\s*\?/i.test(message) || ON_SCREEN.test(message);
}

/** "review my goals", "how's my week looking", "what's left this week". */
export function isReviewRequest(message: string): boolean {
  const m = message.toLowerCase();
  if (/\b(review|go over|look over|look at|check|sanity[- ]check|audit)\b.{0,30}\b(goals?|week|tasks?|list|planner|priorities)\b/.test(m)) return true;
  if (/\bhow('?s| is| does)\b.{0,20}\b(my )?(week|goals?|list|planner)\b.{0,20}\b(look|looking|going|shaping)\b/.test(m)) return true;
  if (/\bwhat('?s| is) (left|still open|on my plate)\b/.test(m)) return true;
  if (/\b(what would you|what should i) (cut|drop|park)\b/.test(m)) return true;
  return false;
}

/** The message asks for something to be done in the app. */
export function isActionRequest(message: string): boolean {
  return ACTION_VERBS.test(message) || isYes(message);
}

/** Explicit enough to delete, remove or archive without asking first. */
export function isExplicitDestroy(message: string): boolean {
  return /\b(delete|remove|archive|kill)\b/i.test(message);
}

/** A short yes: confirms the question or proposal it just made. */
export function isYes(message: string): boolean {
  const w = words(message);
  if (!w.length || w.length > 8) return false;
  return /^(yes|yep|yeah|yup|ya|sure|ok|okay|k|do it|go ahead|go for it|please do|please|correct|right|exactly|perfect|that works|sounds good|good|great|nice|agreed|y)\b/i.test(message.trim());
}

/** He's waving off a question rather than answering it. */
export function isSkip(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(skip|pass|not now|later|never ?mind|nvm|forget it|leave it|no idea|dunno|don'?t know|idk|not sure)\b/.test(m) || /^(no|nah|nope)[.!]?$/.test(m);
}

/** A plain greeting with nothing else in it. */
export function isGreeting(message: string): boolean {
  return /^\s*(hey|hi|hello|yo|salam|selam|good (morning|afternoon|evening)|morning|evening|sup|hiya)\b[\s\w!,.']{0,20}$/i.test(message) && words(message).length <= 4;
}

const OFFERS = [
  /\b(want|would you like|do you want|shall|should) (me to|I)\b/i,
  /\blet me know if\b/i,
  // Only the asking form: "anything else in Loaf" isn't an offer.
  /\banything else(?: (?:I can|you need|you'd like|you want)\b[^.!?]*)?\?|\banything else I can\b/i,
  /\bhappy to help\b/i,
  /\bI can also\b/i,
  /\bif you('d| would) like,? I\b/i,
  /\bneed (anything|help with)\b/i,
  /\bhere are (a few|some) options\b/i,
  /\byou could (either|also)\b.{0,60}\bor\b/i,
];

/** Offers to help or menus of options: what the room forbids. Returns the matches. */
export function offers(reply: string): string[] {
  return OFFERS.map(re => reply.match(re)?.[0]).filter((x): x is string => !!x);
}

// A claim is an app verb in its own words. The verbs that are also ordinary
// speech ("I moved off Postgres", "so I moved", "I put it too flatly", "I
// added a caveat", "I changed my mind") count only with an app object (it,
// the task, a quoted title) or an app destination (to this week, to Parked).
// The server adds "Nothing changed in the app." on a claim, so a misread is
// visible to him, not just to the audit.
const STRONG = "parked|renamed|deleted|archived|hid|hidden|promoted|ticked|undid";
const WEAK = "moved|added|removed|marked|carried|restored|updated|changed";
const OBJ = `(?:it|that|them|this|those|these|(?:the|your) (?:\\w+ )?(?:tasks?|goals?|ideas?|rows?|titles?|weeks?|key results?|dates?|lists?)|"[^"]+"|\\*[^*]+\\*)(?!\\w)`;
const PLACE = "(?:to|into|in|on|under|back to) (?:(?:this|next|last|the|your) )?(?:week|parked|ideas|list|goals?)\\b";
const I = "\\bI(?:'ve| have)? (?:just )?";
const MOVED = "moved(?! (?:off|on|away|past|beyond)\\b)";
const CLAIM = new RegExp([
  `(?:^|[.!?]\\s+|\\n)\\s*(?:done|all done|parked|added|renamed|deleted|removed|archived|${MOVED}|marked|carried|hidden|promoted|ticked|restored|undone)\\b`,
  `${I}(?:${STRONG})\\b`,
  `${I}(?:${WEAK}) ${OBJ}`,
  `${I}put ${OBJ} ${PLACE}`,
  `${I}(?:added|moved|put) [^.!?]{0,60}?\\b${PLACE}`,
].join("|"), "i");

/** The reply says it did something in the app. */
export function claimsAction(reply: string): boolean {
  return CLAIM.test(reply.replace(/\[\[[^\]]*\]\]/g, " "));
}

const NUM = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const TALLY = new RegExp(`\\b\\d+\\s*(?:of|/|out of)\\s*\\d+\\b|\\b${NUM}\\s+(?:of (?:your|the|them|those)\\s+)?(?:tasks?|goals?|items?|things|commitments?)?\\s*(?:are\\s+|is\\s+)?(?:still\\s+|already\\s+)?(?:done|left|open|remaining|undone|unfinished|to go|outstanding|overdue)\\b|\\boverdue\\b|\\b(?:you have|there are|you've got)\\s+${NUM}\\s+(?:open |undone |unfinished )?(?:tasks?|goals?|items?|commitments?)\\b`, "i");

/** A done/undone count, "overdue", or "you have N tasks". */
export function hasTally(reply: string): boolean {
  return TALLY.test(reply);
}

const STOP = new Set("a about also an and are as at be but by for from has have he him his i in into is it its just me more my of on or our over really so some than that the their them then there thing they this to very was we were what when which who will with you your".split(" "));
// Light stemming, so "bakeries" meets "bakery" and "tasks" meets "task".
const stem = (w: string) => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);
const content = (s: string) => words(s).filter(w => w.length > 2 && !STOP.has(w)).map(stem);

/** Content words, lowercased and lightly stemmed, without everyday filler. */
export function contentWords(s: string): string[] {
  return content(s).filter(w => !COMMON.has(w));
}

/** The text names this row: a name from its title (a capitalised word after
 * the first, like "Jordan" or "Stripe"), or most of its content words. */
export function mentionsTitle(text: string, title: string): boolean {
  const need = [...new Set(content(title))];
  if (!need.length) return false;
  const have = new Set(content(text));
  const names = title.split(/\s+/).slice(1).map(w => w.replace(/[^A-Za-z0-9']/g, "")).filter(w => /^[A-Z][a-z]{2,}/.test(w)).map(w => w.toLowerCase());
  if (names.some(n => have.has(n))) return true;
  const hits = need.filter(w => have.has(w) || have.has(w.replace(/s$/, "")) || have.has(`${w}s`)).length;
  return need.length <= 2 ? hits === need.length : hits / need.length >= 0.6;
}

// Everyday words that appear in row titles but say little about which row:
// they count half when matching a reply against a title.
const COMMON = new Set("first last new next test run fix call ship live set get make check add review plan week day time good big small start finish done email write read build launch".split(" "));

// Narrower than PLANNER_WORDS: "a big goal" or "the task at hand" in
// ordinary talk isn't his planner; "your goals" and "parked" are.
const REPLY_PLANNER = /\b(your|his) (goals?|tasks?|to-?dos?|to-?do list|list|week'?s? (list|tasks)|weekly( tasks)?|parked( items| list)?|commitments?|key results?|backlog|planner|priorities)\b|\bparked (items?|list|tab)\b|\bthis week'?s (list|tasks|commitments)\b|\bweekly tasks?\b|\b(what'?s|still) (left|open|waiting) (on|in) (your|the) (list|week)\b|\bstill waiting for you\b/i;

/** The reply brings up his planner: the words, or a row by name. A row
 * counts as named by its proper names ("Jordan") or by most of its words,
 * where words he said himself don't count and words many rows share
 * ("bakery", "Loaf") count less than the ones that pick out this row. */
export function mentionsPlanner(reply: string, rowTitles: string[] = [], message = ""): boolean {
  if (REPLY_PLANNER.test(reply)) return true;
  if (!rowTitles.length) return false;
  const said = new Set(content(message));
  const have = new Set(content(reply));
  const hit = (w: string) => have.has(w) || have.has(w.replace(/s$/, "")) || have.has(`${w}s`);
  const df = new Map<string, number>();
  for (const t of rowTitles) for (const w of new Set(content(t))) df.set(w, (df.get(w) ?? 0) + 1);
  return rowTitles.some(title => {
    const names = title.split(/\s+/).slice(1).map(w => w.replace(/[^A-Za-z0-9']/g, "")).filter(w => /^[A-Z][a-z]{2,}/.test(w)).map(w => w.toLowerCase()).filter(n => !said.has(n));
    if (names.some(n => have.has(n))) return true;
    const need = [...new Set(content(title))].filter(w => !said.has(w));
    const got = need.filter(hit);
    if (got.length < 2) return false;
    const weight = (w: string) => (COMMON.has(w) ? 0.5 : 1) / (df.get(w) ?? 1);
    return got.reduce((n, w) => n + weight(w), 0) / need.reduce((n, w) => n + weight(w), 0) >= 0.6;
  });
}

/** The exact new wording in a proposal it showed: "So: *Acme: ship reporting*?". */
export function proposedText(reply: string): string | null {
  const m = reply.match(/\*([^*\n]{2,160})\*\s*\?/) ?? reply.match(/[“"]([^”"\n]{2,160})[”"]\s*\?/);
  return m?.[1]?.trim() ?? null;
}

/** It asked him a yes/no question that a bare "yes" can answer. */
export function askedQuestion(reply: string): boolean {
  return /\?\s*$/.test(reply.trim());
}

export const squash = (s: string) => s.toLowerCase().replace(/[“”"*]/g, "").replace(/\s+/g, " ").trim();
