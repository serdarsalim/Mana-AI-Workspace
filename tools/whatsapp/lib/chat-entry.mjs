// A watched chat's entry in groups.json, as the watcher and the cockpit use it:
//
//   { "name", "title"?, "jid"?, "phone"?, "project"?, "paused"?, "timeZone"?,
//     "context": "<the owner's instructions for the chat, plain words, may be empty>",
//     "replies": "off" | "suggest" | "live",   what Mana does when someone needs an answer (lib/replies.mjs)
//     "voice": "me" | "everyone",              whether a voice note's text also goes back into the chat (lib/voice.mjs)
//     "does": { "of", "file", "tasks", "briefs", "notes" } }   what the cockpit understood of the instructions
//
// replies and voice decide what other people see, so only the owner's two choices on the page set them. does counts
// while its "of" is the instructions' own hash; without that, everything is "auto" (doesOf).
//
// foldEntry reads an entry written before that shape as one in it. The cockpit folds the same way when it reads the
// file (dashboard/src/lib/whatsapp-model.ts); test/fold-cases.json holds the cases both are tested on.
import { createHash } from "node:crypto";

export const REPLIES = ["off", "suggest", "live"];
export const VOICES = ["me", "everyone"];

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" ? v.trim() : "");

/** A Google Sheet's link, its spreadsheet's id in group 1. */
export const SHEET_URL = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/;
/** The tab a sheet's link names, or null. */
export const gidOf = (url) => /[#&?]gid=(\d+)/.exec(String(url ?? ""))?.[1] ?? null;

// The keys an older entry kept its sheet in, and every key today's shape doesn't have.
const SHEET_KEYS = ["spreadsheetId", "sheetUrl", "range", "columns", "dateFormat", "status"];
const OLD_KEYS = [...SHEET_KEYS, "sheetEnabled", "tasksEnabled", "notesEnabled", "draftAnswers", "manaAnswers", "transcribe", "model", "effort", "language", "businesses"];

// ```json, then a block, then ``` at the start of a line. The instructions may quote other code.
const FENCE = /^```json[^\S\r\n]*\r?\n([\s\S]*?)^```[^\S\r\n]*$/gim;

/** The instructions without their sheet blocks, and what the blocks held. A json block that doesn't parse, or that holds
 *  no sheet, is the text's own and stays. */
function takeBlocks(context) {
  const sheets = [];
  let words = "";
  let from = 0;
  for (const m of context.matchAll(FENCE)) {
    let data = null;
    try { data = JSON.parse(m[1]); } catch { /* stays as text */ }
    if (!isObject(data) || !("sheet" in data)) continue;
    sheets.push(isObject(data.sheet) ? data.sheet : {});
    words = join(words, context.slice(from, m.index));
    from = m.index + m[0].length;
  }
  return { sheets, words: join(words, context.slice(from)) };
}

const join = (a, b) => [a.trim(), b.trim()].filter(Boolean).join("\n\n");

// The lines the settings page once offered as a start, still empty: nobody's words.
const STARTER = [
  "What this chat is: …",
  "Who's who and where they're based: …",
  "What Claude should do with messages here: file each reported problem as a row in the sheet below; skip chit-chat.",
  "Language: …",
];
const plain = (l) => l.trim().replace(/\s+/g, " ").replace(/\.\.\.$/, "…").toLowerCase();
const EMPTY_LINES = new Set(STARTER.map(plain));

// The link an older entry's keys name: sheetUrl when it's for the same spreadsheet (it carries the tab), else the
// spreadsheet by its id, with the tab sheetUrl names.
function oldLink(g) {
  const id = text(g.spreadsheetId);
  const link = text(g.sheetUrl);
  if (!id || (/^https:\/\//i.test(link) && link.includes(`/d/${id}`))) return link;
  const gid = gidOf(link);
  return `https://docs.google.com/spreadsheets/d/${id}/edit${gid ? `#gid=${gid}` : ""}`;
}

// Whether voice notes went back into the chat on their own. An older entry said what went back, and whether it waited
// for the owner's yes: what waited isn't his word that everyone may see it.
function postsBack(t) {
  if (!isObject(t)) return false;
  const on = typeof t.transcript === "boolean" || t.enabled === true;
  if (t.postBack === "auto") return on;
  if (t.postBack !== "transcript" && t.postBack !== "summary") return false;
  return on && (t.approval === "auto" || (t.approval !== "ask" && t.postBack === "transcript"));
}

/**
 * An entry in today's shape → { entry, sheet }. sheet: the link { url, gid } an older entry had settled for the chat,
 * which goes into sheets.json (lib/sheet-links.mjs), or null; one whose sheet was switched off settles nothing. The
 * entry's other keys pass through. An entry in today's shape comes back equal, and the given one is never changed.
 */
export function foldEntry(g) {
  if (!isObject(g)) return { entry: g, sheet: null };
  const entry = Object.fromEntries(Object.entries(g).filter(([k]) => !OLD_KEYS.includes(k)));
  entry.replies = REPLIES.includes(g.replies) ? g.replies : g.manaAnswers === true ? "live" : g.draftAnswers === true ? "suggest" : "off";
  entry.voice = VOICES.includes(g.voice) ? g.voice : postsBack(g.transcribe) ? "everyone" : "me";

  let links = [oldLink(g)];
  if (g.context == null || typeof g.context === "string") {
    const { sheets, words } = takeBlocks(g.context ?? "");
    if (sheets.length) links = sheets.map((s) => text(s.url));
    const kept = words.split("\n").filter((l) => !EMPTY_LINES.has(plain(l))).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const has = (line) => kept.split("\n").some((l) => plain(l) === plain(line));
    const lines = [
      text(g.language) ? `Language: ${text(g.language)}` : "",
      isObject(g.businesses) ? codes(g.businesses) : "",
    ].filter((l) => l && !has(l));
    const rules = sheets.flatMap((s) => (Array.isArray(s.rules) ? s.rules : [s.rules])).map(text).filter((l) => l && !has(l));
    entry.context = [kept, ...lines, rules.join("\n")].filter(Boolean).join("\n\n");
  }
  const url = g.sheetEnabled === false ? "" : links.find((l) => SHEET_URL.test(l)) ?? "";
  return { entry, sheet: url ? { url, gid: gidOf(url) } : null };
}

function codes(businesses) {
  const pairs = Object.entries(businesses).map(([k, v]) => [k.trim(), text(v)]).filter(([k]) => k);
  return pairs.length ? `Business codes: ${pairs.map(([k, v]) => (v ? `${k} = ${v}` : k)).join("; ")}` : "";
}

/** What an entry's instructions hash to in does.of: sha256, the first 16 hex. */
export const contextHash = (context) => createHash("sha256").update(String(context ?? "")).digest("hex").slice(0, 16);

/** What Mana does in a chat → { file, tasks, briefs } as "auto" or "off". What was understood of other instructions than
 *  the entry has now doesn't count. */
export function doesOf(g) {
  const d = isObject(g?.does) && g.does.of === contextHash(g.context) ? g.does : {};
  const pick = (k) => (d[k] === "off" ? "off" : "auto");
  return { file: pick("file"), tasks: pick("tasks"), briefs: pick("briefs") };
}
