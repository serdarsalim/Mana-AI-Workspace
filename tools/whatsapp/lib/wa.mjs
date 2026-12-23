// WhatsApp Web, driven through the page. Everything here is page-side code as strings, run with
// Runtime.evaluate. The hooks it relies on have been stable for years: #pane-side (the chat list,
// only there when logged in), div[data-ref] (the QR payload on the login screen), the search box
// (contenteditable with data-tab="3"), #main (the open chat), its footer's composer (contenteditable,
// data-tab="10") and the message rows' data-id plus data-pre-plain-text ("[HH:MM, DD/MM/YYYY] Sender: ",
// parsed by lib/parse.mjs).
//
// Reading types only a chat's name, into the chat list's search box in #side, and never touches #main's
// composer. Listening (JS_WAIT_CHANGE, between reads) only looks. Sending (the scripts at the end) types
// into that composer and clicks its send button, only for a message the owner approved, to a chat in
// groups.json's sendTo or watched groups (watcher.mjs sendDraft), and each of those scripts first checks
// that the open chat's header names that chat.
//
// A chat's title is read with its emoji images' alt text and compared by lib/title.mjs (sameTitle), which
// each script that compares titles carries along as PAGE_TITLE.
import { PAGE_PARSE } from "./parse.mjs";
import { PAGE_TITLE, searchText } from "./title.mjs";
import { VOICE_ROW, VOICE_LENGTH } from "./voice.mjs";
import { PAGE_ATTACHMENT } from "./attachments.mjs";
import { normText } from "./drafts.mjs";
import { ACCOUNT } from "./env.mjs";

export const WA_URL = "https://web.whatsapp.com/";

export const JS_STATE = `(() => {
  if (document.querySelector("#pane-side")) return "linked";
  if (document.querySelector("div[data-ref], canvas[aria-label]")) return "qr";
  const t = document.body?.innerText || "";
  if (/Loading your chats|Yükleniyor|loading/i.test(t)) return "loading";
  if (/Use WhatsApp on your computer|Log into WhatsApp Web|Link with phone/i.test(t)) return "qr-wait";
  return "unknown";
})()`;

export const JS_QR_RECT = `(() => {
  const c = document.querySelector("canvas[aria-label], div[data-ref] canvas, canvas");
  if (!c) return null;
  const r = c.getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return null;
  return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: r.width + 16, height: r.height + 16, scale: 1 };
})()`;

// After a few minutes unscanned, WhatsApp Web stops rotating the code and shows a reload button over it.
// Only run on the login screen (state "qr").
export const JS_QR_RELOAD = `(() => {
  const icon = document.querySelector('[data-ref] [data-icon*="refresh"], [data-icon^="refresh"]');
  const btn = (icon && icon.closest("button, [role=button]")) ||
    [...document.querySelectorAll("[data-ref] button, [data-ref] [role=button]")].find((b) => /reload|yeniden/i.test((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")));
  if (!btn) return false;
  btn.click();
  return true;
})()`;

// True when the open chat's header names this group. The header holds the name and, for groups, a line of
// members; any span there whose title attribute or text is the name counts. The header draws emoji as
// images, so its text is read with their alt text (titleText) and compared by sameTitle.
const IS_OPEN = `(want) => {
  ${PAGE_TITLE}
  const h = document.querySelector("#main header");
  if (!h) return false;
  return [...h.querySelectorAll("span[title], span[dir='auto']")].some((el) => sameTitle(el.getAttribute("title"), want) || sameTitle(titleText(el), want));
}`;

export const JS_IS_OPEN = (name) => `(${IS_OPEN})(${JSON.stringify(String(name).trim())})`;

// The open chat's title as its header shows it: the first span there with any, emoji read as their alt text.
// "" without a chat open.
const HEADER_TITLE = `() => {
  ${PAGE_TITLE}
  const h = document.querySelector("#main header");
  if (!h) return "";
  const of = (el) => (el.getAttribute("title") || titleText(el) || "").trim();
  const span = [...h.querySelectorAll("span[title], span[dir='auto']")].find((el) => of(el));
  return span ? of(span) : "";
}`;

// The chat list's rows while a search shows its results, in order: { span (the one with the title, the thing
// to click), row, title, section } for each row that stands for a chat. WhatsApp heads its results with plain
// rows ("Chats", "Contacts", "Messages"); rows under "Messages" are messages that mention the words, in chats
// already listed, so they're left out (guessed: a heading is a row with no title span; the names below are
// English and Turkish). skipSelf leaves out the account's chat with itself ("Message yourself"): its row has the
// account's name as the title and "(You)" beside it, so it passes for another chat of that name. On Mana's own
// account nobody but Mana writes there; the owner may watch his.
export const chatResults = (skipSelf) => `() => {
  const pane = document.querySelector("#pane-side");
  if (!pane) return [];
  const ROW = '[role="listitem"], [role="row"]';
  const out = [];
  const seen = new Set();
  let section = "";
  for (const row of pane.querySelectorAll(ROW)) {
    const span = row.querySelector("span[title]");
    if (!span) {
      const t = (row.textContent || "").replace(/\\s+/g, " ").trim();
      if (t && t.length <= 40) section = t;
      continue;
    }
    const inner = span.closest(ROW);
    if (!inner || seen.has(inner)) continue;
    seen.add(inner);
    if (/^(messages|mesajlar)$/i.test(section)) continue;
    if (${skipSelf ? "true" : "false"} && [...inner.querySelectorAll("span")].some((el) => /^\\((you|siz|sen)\\)$/i.test((el.textContent || "").trim()))) continue;
    out.push({ span, row: inner, title: (span.getAttribute("title") || "").trim(), section });
  }
  return out;
}`;
const RESULTS = chatResults(ACCOUNT === "mana");

// The chat list's search box: inside #side, never in the open chat or its composer.
const SEARCH_BOX = `() => [...document.querySelectorAll('#side div[contenteditable="true"][data-tab="3"], #side div[contenteditable="true"], #side input[type="text"], #side input[type="search"]')]
  .find((el) => !el.closest("#main, footer"))`;

const TYPE_INTO = `(box, text) => {
  box.focus();
  if (box.tagName === "INPUT") {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    document.execCommand("selectAll", false, null);
    if (text) document.execCommand("insertText", false, text);
    else document.execCommand("delete", false, null);
  }
}`;

const RESULT_CARD = `(r, index) => {
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const texts = [...r.row.querySelectorAll("span[title], span[dir='auto'], span")]
    .filter((el) => el !== r.span && !r.span.contains(el) && ![...(el.childNodes || [])].some((c) => c.nodeType === 1))
    .map((el) => clean(el.getAttribute("title") || el.textContent))
    .filter((t) => t && t !== r.title);
  const time = texts.find((t) => /^(\\d{1,2}[:.]\\d{2}(\\s?[ap]\\.?m\\.?)?|yesterday|dün|today|bugün|\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(t)) || "";
  const preview = texts.find((t) => t !== time && !/^\\d{1,3}$/.test(t)) || "";
  const group = r.row.querySelector("[data-icon='default-group'], [data-icon*='default-group']") ? true : r.row.querySelector("[data-icon='default-user'], [data-icon*='default-contact'], [data-icon*='default-user']") ? false : null;
  return { index, name: r.title, preview: preview.slice(0, 120), time, group };
}`;

// The chat list is virtualised. Use only its rendered rows, and give each a key tied to its DOM node and
// visible content. A replacement or recycled row must never stand in for the chat the user picked.
const RECENT = `(max) => {
  const box = (${SEARCH_BOX})();
  if (!document.querySelector("#pane-side") || String(box?.value ?? box?.textContent ?? "").trim()) return null;
  const slot = Symbol.for("mana.recent-chat-rows");
  const keys = window[slot] ??= new WeakMap();
  const card = ${RESULT_CARD};
  const counts = new Map();
  const rows = (${RESULTS})().filter((r) => r.title).map((hit, index) => {
    const result = card(hit, index);
    const signature = JSON.stringify([result.name, hit.row.getAttribute("data-id"), hit.row.textContent, result.group]);
    counts.set(signature, (counts.get(signature) || 0) + 1);
    const old = keys.get(hit.row);
    const key = old?.signature === signature ? old.key : crypto.randomUUID();
    keys.set(hit.row, { signature, key });
    return { hit, signature, result: { ...result, browseKey: key } };
  });
  return rows.slice(0, max).map((row) => ({ ...row, ambiguous: counts.get(row.signature) > 1 }));
}`;

export const RECENT_LIMIT = 20;
export const JS_RECENT_CHATS = `(() => {
  const rows = (${RECENT})(${RECENT_LIMIT});
  return rows ? { result: "ok", results: rows.map(({ result }) => result) } : { result: "no-recent", results: [] };
})()`;

export const JS_OPEN_RECENT_CHAT = (name, index, browseKey, { tick = 250 } = {}) => `(async () => {
  ${PAGE_TITLE}
  const want = ${JSON.stringify(name)};
  const key = ${JSON.stringify(browseKey)};
  const rows = (${RECENT})(${RECENT_LIMIT});
  const picked = rows?.[${Math.max(0, Math.floor(Number(index) || 0))}];
  if (!picked || picked.result.browseKey !== key || !sameTitle(picked.result.name, want)) return { result: "no-candidate" };
  if (picked.ambiguous) return { result: "ambiguous" };
  const { hit } = picked;
  const header = ${HEADER_TITLE};
  const titleAlreadyOpen = sameTitle(header(), want);
  const selected = () => hit.row.getAttribute("aria-selected") === "true" || !!hit.row.querySelector('[aria-selected="true"]');
  hit.span.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  hit.span.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  hit.span.click();
  for (let j = 0; j < 40; j++) {
    await new Promise((r) => setTimeout(r, ${Math.max(1, Math.floor(Number(tick) || 250))}));
    // A matching header may already have named another chat. In that case require the picked row's selection.
    if (sameTitle(header(), want) && (!titleAlreadyOpen || selected())) return { result: "opened", title: picked.result.name };
  }
  return { result: "clicked-no-title", title: picked.result.name, shown: header() };
})()`;

// Opens a chat by typing into the chat list's search: the index-th result whose title is name (sameTitle, so
// emoji count however the page draws them), or with any the index-th result whatever its title (a contact
// found by its number). A title is typed without its emoji first (lib/title.mjs searchText: "Sam" for
// "Sam ❤️"), and as it is when that finds nothing; a number as it is. → { result, count, title, typed, shown }:
// result "opened", "already" (its header already showed name; only without force and any), "clicked-no-title",
// "not-found", "no-candidate" (fewer results than index) or "no-search"; count: how many results matched (null
// with "already"), so the watcher can try the next one when this isn't the chat it wants (lib/open.mjs);
// typed: what was typed last; shown: with "clicked-no-title", what the header showed instead, for the log.
// The results are read once they stop changing, since WhatsApp fills them in steps; tick is how often the
// page is looked at, in ms (the tests shorten it).
export const JS_OPEN_CHAT = (name, { index = 0, force = false, any = false, tick = 250 } = {}) => {
  const want = String(name).trim();
  const texts = any ? [want] : [...new Set([searchText(want), want])];
  return `(async () => {
  ${PAGE_TITLE}
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const want = ${JSON.stringify(want)};
  const texts = ${JSON.stringify(texts)};
  const index = ${Math.max(0, Math.floor(Number(index) || 0))};
  const any = ${any ? "true" : "false"};
  const tick = ${Math.max(1, Math.floor(Number(tick) || 250))};
  const isOpen = ${IS_OPEN};
  const results = ${RESULTS};
  const header = ${HEADER_TITLE};
  if (!${force || any ? "true" : "false"} && isOpen(want)) return { result: "already", count: null, title: want, typed: "" };
  const box = (${SEARCH_BOX})();
  if (!box) return { result: "no-search", count: 0, title: "", typed: "" };
  const type = (text) => (${TYPE_INTO})(box, text);
  let typed = "";
  try {
    let hits = [];
    for (const text of texts) {
      type(text);
      typed = text;
      hits = [];
      let same = 0;
      for (let i = 0; i < 40; i++) {
        await sleep(tick);
        const now = results().filter((r) => any || sameTitle(r.title, want));
        if (now.length && now.length === hits.length) { if (++same >= 2) break; }
        else same = 0;
        hits = now;
      }
      if (hits.length) break;
    }
    if (!hits.length) return { result: "not-found", count: 0, title: "", typed };
    const hit = hits[index];
    if (!hit) return { result: "no-candidate", count: hits.length, title: "", typed };
    hit.span.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    hit.span.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    hit.span.click();
    for (let j = 0; j < 40; j++) { await sleep(tick); if (isOpen(hit.title)) break; }
    if (isOpen(hit.title)) return { result: "opened", count: hits.length, title: hit.title, typed };
    return { result: "clicked-no-title", count: hits.length, title: hit.title, typed, shown: header() };
  } finally {
    try { type(""); } catch { /* the box went away with the chat list redraw */ }
  }
})()`;
};

// What the open chat shows about who it is, clicking nothing: { title (its header, emoji as their alt text), jid,
// via }. jid comes from a message row's data-id as older builds wrote it (via "data-id"; today's build writes bare
// ids), else null, and lib/open.mjs then asks the contact info for a contact's number. WhatsApp Web's internal
// modules (its require, its store) stay off limits here as for voice notes and listening (docs/decisions/0024, 0025).
export const JS_CHAT_FACTS = `(() => {
  const h = document.querySelector("#main header");
  if (!h) return { title: "", jid: null, via: "" };
  const title = (${HEADER_TITLE})();
  let jid = null;
  let via = "";
  for (const row of document.querySelectorAll("#main div[data-id]")) {
    const m = /^(?:true|false)_([^_\\s]+@[a-z.]+)_/.exec(row.getAttribute("data-id") || "");
    if (m) { jid = m[1]; via = "data-id"; break; }
  }
  return { title, jid, via };
})()`;

// The open chat's info panel, for what its header doesn't say: a contact's number, and whether it's a group.
// Two steps, because WhatsApp Web ignores a click made by a page script on the header (checked on the Pro,
// December 2026): JS_CONTACT_INFO_TARGET closes a panel left open from before and says where the header's
// title is; the watcher clicks there as a mouse does (lib/chrome.mjs click); JS_CONTACT_INFO then reads the
// panel and closes it with its own close button (never Escape, which closes the chat). → { result: "read" or
// "nothing", phone, group, sure, closed }. Seen on the Pro: the title is data-testid
// conversation-info-header-chat-title, the panel says "Contact info" and puts the number under "Phone
// number" ("+353 83 …"). Guessed: a group's "N members" line, "N groups in common" and Turkish labels.
//
// sure: the number is WhatsApp's own word for who this is. People write parts of the panel themselves (a name, an about
// line, what a group they share is called), a business most of it (its description, its address), and WhatsApp may show
// no number for someone who hides his. So a number counts as sure only under the one "Phone number" label, when that
// isn't the chat's own name, in a person's panel and not a group's or a business's, with no other number in it, nothing
// read below the groups in common, and two looks in a row that agree, since the panel draws in steps. The target says
// stale when a panel from before stayed open: it may be another chat's, and nothing read then proves anything. The
// owner's own chat with Mana is read and answered only on a sure number (lib/open.mjs prove).
const INFO_PANEL = `() => {
  const outside = (el) => !el.closest("#main") && !el.closest("#side");
  const leaf = (el) => ![...(el.childNodes || [])].some((c) => c.nodeType === 1);
  const LABEL = /^(contact info|group info|business info|kişi bilgisi|grup bilgisi|işletme bilgisi)$/i;
  const label = [...document.querySelectorAll("#app span, #app div, #app h1, #app h2")].find((el) => leaf(el) && outside(el) && LABEL.test((el.textContent || "").trim()));
  if (!label) return null;
  // The panel: the largest box around its title that holds no more than one close button and neither the chat
  // nor the chat list (a notification banner elsewhere on the page has its own Close).
  const CLOSE = "[data-icon='x'], [data-icon='close'], [data-icon='x-alt'], [aria-label='Close'], [aria-label='Kapat']";
  const fits = (el) => el && el.id !== "app" && !el.querySelector("#main, #side") && !el.closest("#main, #side") && el.querySelectorAll(CLOSE).length <= 1;
  let box = label.parentElement;
  while (fits(box.parentElement)) box = box.parentElement;
  return { box, close: box.querySelector(CLOSE) };
}`;

export const JS_CONTACT_INFO_TARGET = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const h = document.querySelector("#main header");
  if (!h) return null;
  const old = (${INFO_PANEL})();
  if (old && old.close) { (old.close.closest("button, [role='button']") || old.close).click(); await sleep(400); }
  const stale = !!old && !!(${INFO_PANEL})();
  const el = h.querySelector("[data-testid='conversation-info-header-chat-title']") || h.querySelector("span[title]") || h.querySelector("[data-testid='conversation-info-header']");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width && r.height ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), stale } : null;
})()`;

export const JS_CONTACT_INFO = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const leaf = (el) => ![...(el.childNodes || [])].some((c) => c.nodeType === 1);
  const header = ${HEADER_TITLE};
  const PHONE = /^\\+[\\d\\s().-]{6,24}$/;
  const LABEL = /^(phone number|telefon numarası)$/i;
  // For a sure number: a text's digits when it's a number and nothing else, however WhatsApp dressed it (direction
  // marks around it, no-break hyphens in it), else "".
  const digitsOf = (t) => {
    const s = t.replace(/[\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff]/g, "").replace(/[\\u2010-\\u2015\\u2212]/g, "-").trim();
    const d = s.replace(/\\D/g, "");
    return /^\\+[\\d\\s().-]+$/.test(s) && d.length >= 6 ? d : "";
  };
  const sureOf = (texts) => {
    const end = texts.findIndex((t) => /\\bgroups? in common\\b|\\bortak grup/i.test(t));
    const own = end < 0 ? texts : texts.slice(0, end);
    // The chat's name is no word of WhatsApp's: it can't be the label, and "Alex Business" is no business for that.
    const name = header().replace(/^~\\s*/, "");
    const named = own.indexOf(name);
    if (LABEL.test(name) || own.some((t, i) => i !== named && /\\bbusiness\\b|[iİ]şletme/i.test(t))) return null;
    const labels = own.filter((t) => LABEL.test(t)).length;
    const under = own.slice(own.findIndex((t) => LABEL.test(t)) + 1).slice(0, 3).map(digitsOf).find(Boolean);
    return labels === 1 && !!under && own.map(digitsOf).every((d) => !d || d === under) ? "+" + under : null;
  };
  let panel = null;
  let got = { phone: null, group: null, sure: false };
  let before = null;
  for (let i = 0; i < 25; i++) {
    await sleep(200);
    panel = (${INFO_PANEL})();
    if (!panel) continue;
    got = { phone: null, group: null, sure: false };
    const texts = [...panel.box.querySelectorAll("span, div")].filter(leaf).map((el) => (el.textContent || "").trim()).filter(Boolean);
    const at = texts.findIndex((t) => LABEL.test(t));
    const near = at >= 0 ? texts.slice(at + 1, at + 4).find((t) => PHONE.test(t)) : null;
    const any = texts.find((t) => PHONE.test(t) && t.replace(/\\D/g, "").length >= 6);
    got.phone = near || any || null;
    if (texts.some((t) => /^group info|^grup bilgisi/i.test(t) || /\\b\\d+\\s+(members|participants|üye|katılımcı)\\b/i.test(t))) got.group = true;
    const sure = got.group ? null : sureOf(texts);
    if (sure) Object.assign(got, { phone: sure, sure: sure === before });
    before = sure;
    if (got.group || got.sure || (near && !sure)) break;
    if (got.phone && !sure && i >= 10) break;
  }
  // A group's info lists its members' numbers: none of them is the group's.
  if (got.group) got.phone = null;
  let closed = false;
  if (panel && panel.close) { (panel.close.closest("button, [role='button']") || panel.close).click(); closed = true; }
  return { result: got.phone || got.group ? "read" : "nothing", phone: got.phone, group: got.group, sure: got.sure, closed };
})()`;

// The search results for text, as the cockpit's Add chat shows them, without opening any (watcher.mjs GET
// /search): [{ index, name, preview, time, group }] after the results stop changing, then the box is emptied.
// group: true when the row shows WhatsApp's default group picture, false for the default contact one, null
// when the row has a photo (guessed: data-icon "default-group" and "default-user"). preview: the row's last
// message or about line; time: the time label as WhatsApp shows it ("10:42", "Yesterday").
export const JS_SEARCH = (text, { max = 20 } = {}) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const want = ${JSON.stringify(String(text).trim())};
  const results = ${RESULTS};
  const box = (${SEARCH_BOX})();
  if (!box) return { result: "no-search", results: [] };
  const type = (t) => (${TYPE_INTO})(box, t);
  type(want);
  try {
    let rows = [];
    let same = 0;
    let sig = "";
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      rows = results();
      const now = rows.map((r) => r.title).join("\\n");
      if (rows.length && now === sig) { if (++same >= 2) break; }
      else same = 0;
      sig = now;
    }
    const out = rows.slice(0, ${Math.max(1, Math.floor(Number(max) || 20))}).map(${RESULT_CARD});
    return { result: "ok", results: out };
  } finally {
    try { type(""); } catch { /* the box went away with the chat list redraw */ }
  }
})()`;

// WhatsApp Web shows the first 770 or so characters of a long message, then "Read more". This presses that button on every
// message on screen, known by its name in the page and not by its word, which is in WhatsApp's language, until none is left:
// a very long message opens in steps. It changes only what this page shows. → { pressed, left }: left, the messages still
// cut after MORE_STEPS.
const MORE_STEPS = 20;
export const JS_READ_MORE = `(async () => {
  const buttons = () => [...document.querySelectorAll("#main div[data-id] [data-testid='caption-read-more-button']")];
  let pressed = 0;
  for (let i = 0; i < ${MORE_STEPS}; i++) {
    const list = buttons();
    if (!list.length) break;
    for (const b of list) { b.click(); pressed++; }
    await new Promise((r) => setTimeout(r, 150));
  }
  return { pressed, left: buttons().length };
})()`;

// Messages of the open chat, oldest first, long ones as far as they are open (JS_READ_MORE): { id, ts, sender, text, links, out }, plus voice: true and
// duration ("2:48") for a voice note (lib/voice.mjs), and forwarded: true for one WhatsApp marks as passed
// on from another chat. ts comes from data-pre-plain-text (0 when it doesn't
// parse). A row without that header (a voice note, a photo with no caption) takes the time in its bubble's
// corner as a time today on the page's clock (yesterday when today's would be ahead of now), else the time
// of the row before it; and the name label its bubble shows, else the sender of the row before when that
// one came from the same side. out is a message the owner sent himself: an id starting "true_" (older
// builds) or a delivery mark in the bubble's corner (today's build has bare ids).
export const JS_READ_MESSAGES = `(() => {
  ${PAGE_PARSE}
  const isVoice = ${VOICE_ROW};
  const voiceLength = ${VOICE_LENGTH};
  const attachment = ${PAGE_ATTACHMENT};
  // The line WhatsApp draws above a forwarded text, photo or voice note, or that line's icon, by their names in the page:
  // the word in it is in WhatsApp's language. The button that forwards a photo has other names.
  const isForwarded = (row) => !!row.querySelector("[data-testid='forwarded-header']") ||
    [...row.querySelectorAll("svg title")].some((el) => /^(wds-)?ic-fast-forward$/.test((el.textContent || "").trim()));
  const corner = (row) => row.querySelector("[data-testid='msg-meta']");
  const sentByMe = (row) => {
    const c = corner(row) || row;
    return [...c.querySelectorAll("[aria-label]")].some((el) => /^\\s*(sent|delivered|read|played|pending)\\s*$/i.test(el.getAttribute("aria-label") || "")) ||
      !!c.querySelector("[data-icon^='msg-check'], [data-icon^='msg-dblcheck'], [data-icon='msg-time']");
  };
  const ownTime = (row) => {
    const c = corner(row);
    const m = c && /(\\d{1,2}):(\\d{2})(?:\\s*([AaPp])\\.?\\s*[Mm]\\.?)?/.exec(c.textContent || "");
    if (!m) return 0;
    let h = Number(m[1]);
    const min = Number(m[2]);
    if (m[3] && /p/i.test(m[3]) && h < 12) h += 12;
    if (m[3] && /a/i.test(m[3]) && h === 12) h = 0;
    if (h > 23 || min > 59) return 0;
    const d = new Date();
    d.setHours(h, min, 0, 0);
    if (d.getTime() > Date.now() + 60000) d.setDate(d.getDate() - 1);
    return d.getTime();
  };
  // innerText drops emoji, which WhatsApp Web draws as <img alt="😀">; this keeps them. skip: a quoted
  // message inside el, left out.
  const textOf = (el, skip) => {
    let s = "";
    const walk = (n) => {
      for (const c of n.childNodes || []) {
        if (c === skip) continue;
        if (c.nodeType === 3) s += c.nodeValue;
        else if (c.nodeType === 1) {
          if (c.tagName === "IMG") s += c.getAttribute("alt") || "";
          else if (c.tagName === "BR") s += "\\n";
          else walk(c);
        }
      }
    };
    walk(el);
    return s;
  };
  const rows = [...document.querySelectorAll("#main div[data-id]")];
  const metas = rows.map((row) => row.querySelector("[data-pre-plain-text]"));
  const pres = metas.filter(Boolean).map((m) => m.getAttribute("data-pre-plain-text") || "");
  const order = detectDateOrder(pres, Date.now()) || (/^en-US/i.test((navigator && navigator.language) || "") ? "mdy" : "dmy");
  const out = [];
  let lastTs = 0;
  let prev = null;
  rows.forEach((row, i) => {
    const id = row.getAttribute("data-id");
    if (!id) return;
    const meta = metas[i];
    const mine = id.startsWith("true_") || sentByMe(row);
    let ts = 0;
    let sender = "";
    let text = "";
    if (meta) {
      ({ ts, sender } = parsePrePlain(meta.getAttribute("data-pre-plain-text") || "", order));
      const quoted = row.querySelector('[aria-label*="uoted"], [class*="quoted"]');
      let parts = [...meta.querySelectorAll(".selectable-text")].filter((el) => !(quoted && quoted.contains(el)));
      parts = parts.filter((el) => !parts.some((o) => o !== el && o.contains(el)));
      text = (parts.length ? parts.map((el) => textOf(el)).join("\\n") : textOf(meta, quoted)).trim();
      if (quoted) {
        const q = textOf(quoted).trim().replace(/\\s+/g, " ").slice(0, 200);
        if (q) text = "(reply to: " + q + ") " + text;
      }
    }
    if (!meta) {
      ts = ownTime(row);
      const quoted = row.querySelector('[aria-label*="uoted"], [class*="quoted"]');
      const label = [...row.querySelectorAll("[aria-label$=':']")].filter((el) => !(quoted && quoted.contains(el)))
        .map((el) => (el.getAttribute("aria-label") || "").slice(0, -1).trim()).find(Boolean);
      sender = label && label !== "You" ? label : prev && prev.out === mine ? prev.sender : "";
    }
    if (ts) lastTs = ts;
    else ts = lastTs;
    const links = [...new Set([...row.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") || "").filter((h) => /^https?:/i.test(h)))];
    const voice = isVoice(row);
    const file = attachment(row);
    const media = file?.kind || (row.querySelector("[data-icon='document']") ? "file" : "");
    const hasMedia = voice || !!media || !!row.querySelector("audio, video");
    if (!meta && !hasMedia) return;
    if (!text && !links.length && !hasMedia) return;
    const msg = { id, ts, sender, text: text || (voice ? "[voice note]" : "[media]"), links, out: mine };
    if (media) msg.attachment = { kind: media, ...(file?.name ? { name: file.name.slice(0, 180) } : {}) };
    const bar = row.querySelector('[data-testid="reactions"], [data-testid="reactions-container"], [data-testid="reactions-bar"], [data-testid="reaction-pill"]');
    const reactions = bar ? [...new Set([...bar.querySelectorAll("img[alt], [data-emoji]")]
      .map((el) => el.getAttribute("data-emoji") || el.getAttribute("alt"))
      .filter((value) => value && /^\\p{Extended_Pictographic}/u.test(value)))].slice(0, 12) : [];
    if (reactions.length) msg.reactions = reactions;
    if (isForwarded(row)) msg.forwarded = true;
    if (voice) {
      msg.voice = true;
      const length = voiceLength(row);
      if (length) msg.duration = length;
    }
    out.push(msg);
    prev = { sender, out: mine };
  });
  return out;
})()`;

// --- Listening -------------------------------------------------------------------------------------
// Between reads the watcher waits in the page for a new message in a watched chat (lib/listen.mjs): the wait
// ends when a watched chat's row in the chat list changes, and the next read starts then. It types nothing
// and clicks nothing.

// The chat list's row for each name, as the text it shows: the last message's preview, its time and the
// unread count. Icons (WhatsApp draws them as SVG with a title) are left out; emoji drawn as images count as
// their alt text. A row is the [role=listitem] or [role=row] around the span whose title is the chat's
// name (sameTitle), the span JS_OPEN_CHAT clicks. null for a chat whose row isn't drawn (the list draws only
// the rows in view); null overall without a chat list.
const CHAT_ROWS = `(names) => {
  ${PAGE_TITLE}
  const pane = document.querySelector("#pane-side");
  if (!pane) return null;
  const ROW = '[role="listitem"], [role="row"]';
  const textOf = (el) => {
    let s = "";
    const walk = (n) => {
      for (const c of n.childNodes || []) {
        if (c.nodeType === 3) s += c.nodeValue;
        else if (c.nodeType === 1) {
          const tag = String(c.tagName || "").toUpperCase();
          if (tag === "SVG" || tag === "STYLE" || tag === "SCRIPT") continue;
          if (tag === "IMG") s += " " + (c.getAttribute("alt") || "") + " ";
          else { s += " "; walk(c); s += " "; }
        }
      }
    };
    walk(el);
    return s.replace(/\\s+/g, " ").trim();
  };
  const spans = [...pane.querySelectorAll("span[title]")];
  const out = {};
  for (const name of names) {
    // Two chats with one title (two contacts called Ahmet) are one entry here: their rows joined, so a new
    // message in either counts as a change, and the read finds which chat it was (lib/open.mjs).
    const texts = [];
    const rows = new Set();
    for (const s of spans) {
      if (!sameTitle(s.getAttribute("title") || titleText(s), name)) continue;
      const row = s.closest(ROW);
      if (!row || !pane.contains(row) || rows.has(row)) continue;
      rows.add(row);
      texts.push(textOf(row));
    }
    out[name] = texts.length ? texts.join(" | ") : null;
  }
  return out;
}`;

/** The chat list as drawn, [{ title, text }]: what each row shows, opening nothing (lib/renames.mjs). null without one. */
export const JS_LIST_ROWS = `(() => {
  const box = (${SEARCH_BOX})();
  if (!document.querySelector("#pane-side") || String(box?.value ?? box?.textContent ?? "").trim()) return null;
  return (${RESULTS})().filter((r) => r.title).map((r) => ({ title: r.title, text: String(r.row.textContent || "").replace(/\\s+/g, " ").slice(0, 400) }));
})()`;

export const JS_CHAT_ROWS = (names) => `(${CHAT_ROWS})(${JSON.stringify(names.map((n) => String(n).trim()))})`;

// Waits until a watched chat changes, then resolves { result: "change", names }. A chat counts as changed when
// its row shows something other than its baseline: the row as the watcher's last read of the chat left it
// (baseline, from JS_CHAT_ROWS; null when the row wasn't drawn), else the row when the wait began. A row that
// was there and is gone (scrolled out, or hidden by a search) doesn't count; one that wasn't drawn and now is
// does, since a new message moves its chat to the top. The open chat, when it's a watched one, also counts
// when a message row is added below its last. The first change is checked again settleMs later and the
// names that still differ come back, so a burst of messages lands in one read and a "typing…" that comes and
// goes does nothing.
//
// It also resolves { result: "timeout" } after timeoutMs, "stopped" from JS_WAIT_STOP, "replaced" when
// another wait starts, "gone" when #pane-side has been missing on two checks in a row (logged out, or the
// page changed under it), and "no-rows" at once when the chat list has names but none of them sits in a row
// it can tell apart, which means WhatsApp Web changed its markup. While it runs, window[Symbol.for("mana.wait")]
// holds it, with beat: when its tick last ran (JS_LISTEN_CHECK reads both).
export const JS_WAIT_CHANGE = ({ names, baseline = {}, timeoutMs, settleMs = 1500, checkMs = 150, tickMs = 2000 }) => `(() => {
  const names = ${JSON.stringify(names.map((n) => String(n).trim()))};
  const given = ${JSON.stringify(baseline || {})};
  const chatRows = ${CHAT_ROWS};
  const isOpen = ${IS_OPEN};
  const lastId = () => {
    const rows = document.querySelectorAll("#main div[data-id]");
    return rows.length ? rows[rows.length - 1].getAttribute("data-id") || "" : "";
  };
  // A page in the middle of redrawing may throw from a query; that's no change, and the wait goes on.
  const safe = (f, fallback) => { try { return f(); } catch { return fallback; } };
  const KEY = Symbol.for("mana.wait");
  if (window[KEY]) window[KEY].stop("replaced");
  return new Promise((resolve) => {
    const pane = document.querySelector("#pane-side");
    if (!pane) return resolve({ result: "gone" });
    if (pane.querySelector("span[title]") && !pane.querySelector('[role="listitem"], [role="row"]')) return resolve({ result: "no-rows" });
    const first = safe(() => chatRows(names), null) || {};
    const base = {};
    for (const n of names) base[n] = Object.prototype.hasOwnProperty.call(given, n) ? given[n] : first[n] ?? null;
    const open = safe(() => names.find((n) => isOpen(n)), "") || "";
    const openId = open ? safe(lastId, "") : "";
    const changed = () => safe(() => {
      const now = chatRows(names);
      if (!now) return [];
      const out = names.filter((n) => now[n] != null && now[n] !== base[n]);
      if (open && !out.includes(open) && isOpen(open)) {
        const id = lastId();
        if (id && id !== openId) out.push(open);
      }
      return out;
    }, []);
    let checkT = 0;
    let settleT = 0;
    let missing = 0;
    const me = { done: false, beat: Date.now() };
    const finish = (value) => {
      if (me.done) return;
      me.done = true;
      obs.disconnect();
      clearTimeout(checkT);
      clearTimeout(settleT);
      clearTimeout(deadline);
      clearInterval(tick);
      if (window[KEY] === me) window[KEY] = null;
      resolve(value);
    };
    me.stop = (why) => finish({ result: why || "stopped" });
    const settle = () => {
      settleT = 0;
      const c = changed();
      if (c.length) finish({ result: "change", names: c });
    };
    const check = () => {
      checkT = 0;
      if (me.done || settleT) return;
      if (changed().length) settleT = setTimeout(settle, ${Number(settleMs) || 0});
    };
    const obs = new MutationObserver(() => { if (!checkT && !settleT) checkT = setTimeout(check, ${Number(checkMs) || 0}); });
    obs.observe(document.body, { subtree: true, childList: true, characterData: true });
    const tick = setInterval(() => {
      me.beat = Date.now();
      if (document.querySelector("#pane-side")) missing = 0;
      else if (++missing >= 2) return finish({ result: "gone" });
      check();
    }, ${Number(tickMs) || 2000});
    const deadline = setTimeout(() => finish({ result: "timeout" }), ${Math.max(0, Number(timeoutMs) || 0)});
    window[KEY] = me;
    check();
  });
})()`;

// Ends the wait in the page, if one is running: a read is about to change the chat list.
export const JS_WAIT_STOP = `(() => {
  const w = window[Symbol.for("mana.wait")];
  if (w) w.stop("stopped");
  return !!w;
})()`;

// The liveness check (lib/listen.mjs): it only looks, and opens nothing. "" when the chat list is there,
// its rows can be told apart and every watched chat it draws sits in a row; with running, also when the
// wait runs and its tick ran in the last staleMs. Else "gone", "no-rows", "lost" (a watched chat's name
// drawn outside any row), "not-running" or "stalled". A watched chat the list doesn't draw (scrolled out of
// view) can't be checked, and that's normal: a new message brings it to the top.
export const JS_LISTEN_CHECK = ({ names, running = false, staleMs = 10_000 }) => `(() => {
  ${PAGE_TITLE}
  const names = ${JSON.stringify(names.map((n) => String(n).trim()))};
  const pane = document.querySelector("#pane-side");
  if (!pane) return "gone";
  const ROW = '[role="listitem"], [role="row"]';
  if (pane.querySelector("span[title]") && !pane.querySelector(ROW)) return "no-rows";
  const drawn = new Map();
  for (const s of pane.querySelectorAll("span[title]")) {
    const t = s.getAttribute("title") || titleText(s);
    const name = names.find((n) => sameTitle(n, t));
    if (!name) continue;
    const row = s.closest(ROW);
    drawn.set(name, drawn.get(name) || !!(row && pane.contains(row)));
  }
  for (const inRow of drawn.values()) if (!inRow) return "lost";
  if (${running ? "true" : "false"}) {
    const w = window[Symbol.for("mana.wait")];
    if (!w || w.done) return "not-running";
    if (!(Date.now() - Number(w.beat || 0) <= ${Math.max(0, Number(staleMs) || 0)})) return "stalled";
  }
  return "";
})()`;

// --- Sending ---------------------------------------------------------------------------------------
// Only for a draft the owner approved (watcher.mjs sendDraft). Each script checks the open chat's header
// first and works inside #main footer only: the chat list and its search box in #side are never touched.

// The open chat's composer: the footer's contenteditable, the one marked data-tab="10" when there is one.
const COMPOSER = `() => {
  const footer = document.querySelector("#main footer");
  if (!footer) return null;
  const box = footer.querySelector('div[contenteditable="true"][data-tab="10"]') || footer.querySelector('[contenteditable="true"]');
  return box && !box.closest("#side") ? box : null;
}`;

// What the composer holds: emoji drawn as images count as their alt text, <br> and paragraphs as line breaks.
const COMPOSER_TEXT = `(box) => {
  let s = "";
  const walk = (n) => {
    for (const c of n.childNodes || []) {
      if (c.nodeType === 3) s += c.nodeValue;
      else if (c.nodeType === 1) {
        if (c.tagName === "IMG") s += c.getAttribute("alt") || "";
        else if (c.tagName === "BR") s += "\\n";
        else {
          if ((c.tagName === "P" || c.tagName === "DIV") && s && !s.endsWith("\\n")) s += "\\n";
          walk(c);
        }
      }
    }
  };
  walk(box);
  return s;
}`;

// Text typed with nothing focused, or the wrong thing focused, would land wherever the caret is.
const FOCUS = `(box) => {
  box.focus();
  return document.activeElement === box || box.contains(document.activeElement);
}`;

// Types text into the open chat's composer, after emptying it, when the header names chat. Line by line
// with line breaks (Shift+Enter's) in between, so a multi-line draft stays one message; nothing here
// presses Enter or sends. Returns "typed:<length of what the composer then holds>", or why it typed nothing.
export const JS_COMPOSER_TYPE = (chat, text) => `(() => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  const box = (${COMPOSER})();
  if (!box) return "no-composer";
  if (!(${FOCUS})(box)) return "no-focus";
  document.execCommand("selectAll", false, null);
  document.execCommand("delete", false, null);
  ${JSON.stringify(String(text))}.split("\\n").forEach((line, i) => {
    if (i > 0 && !document.execCommand("insertLineBreak", false, null)) document.execCommand("insertParagraph", false, null);
    if (line) document.execCommand("insertText", false, line);
  });
  return "typed:" + (${COMPOSER_TEXT})(box).trim().length;
})()`;

// The composer's text (to check it before sending, and that it's empty after), or null without one.
export const JS_COMPOSER_READ = `(() => {
  const box = (${COMPOSER})();
  return box ? (${COMPOSER_TEXT})(box) : null;
})()`;

// Empties the composer when the header names chat: a draft that didn't go out mustn't wait in it.
export const JS_COMPOSER_CLEAR = (chat) => `(() => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  const box = (${COMPOSER})();
  if (!box) return "no-composer";
  if (!(${FOCUS})(box)) return "no-focus";
  document.execCommand("selectAll", false, null);
  document.execCommand("delete", false, null);
  return "cleared";
})()`;

// Let the editor insert the whole draft in one operation when typing didn't round-trip.
// The clipboard data lives only on the event, dispatched directly to the guarded editor.
export const JS_COMPOSER_PASTE = (chat, text) => `(() => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  const box = (${COMPOSER})();
  if (!box) return "no-composer";
  if (!(${FOCUS})(box)) return "no-focus";
  document.execCommand("selectAll", false, null);
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", ${JSON.stringify(String(text))});
  box.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  return "pasted";
})()`;

const composerCheck = (text) => text === undefined ? "" : `
  const current = (${COMPOSER})();
  const normalize = ${normText};
  if (!current || normalize((${COMPOSER_TEXT})(current)) !== normalize(${JSON.stringify(text)})) return "wrong-text";`;

// Focuses the composer when the header names chat, for the Enter fallback (pressed through CDP).
export const JS_COMPOSER_FOCUS = (chat, text) => `(() => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  const box = (${COMPOSER})();
  if (!box) return "no-composer";
  ${composerCheck(text)}
  return (${FOCUS})(box) ? "focused" : "no-focus";
})()`;

// Clicks the footer's send button when the header names chat: the send icon's button, or the button
// labelled Send. "no-button" sends the caller to the Enter fallback.
export const JS_SEND_BUTTON = (chat, text) => `(() => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  const footer = document.querySelector("#main footer");
  if (!footer) return "no-button";
  const icon = footer.querySelector('[data-icon="send"], [data-icon="wds-ic-send-filled"]');
  const btn = (icon && icon.closest("button, [role=button]")) || footer.querySelector('button[aria-label="Send"], [role=button][aria-label="Send"]');
  if (!btn || !footer.contains(btn) || btn.closest("#side")) return "no-button";
  ${composerCheck(text)}
  btn.click();
  return "clicked";
})()`;

// --- Quoted replies --------------------------------------------------------------------------------
// A voice note's reply goes back quoting the note (watcher.mjs deliver): the note's row has a Reply action
// (on hover, or in its menu), which puts a banner with the quoted note above the composer. Unlike the hooks
// above, these selectors are a best guess at WhatsApp Web's markup, not tried on the Pro yet: the row's menu
// button (data-icon down-context or a chevron, or an aria-label like "Context menu"), a right-click when there
// is none, the Reply item (by its label), the banner (a "Quoted message" outside every row) and its close
// button. So the watcher checks the banner right before it sends, and without one sends a plain message
// starting "Re voice note HH:MM:".

// The quote banner: a quoted message in #main outside every message row and the header, or null.
const QUOTE_BANNER = `() => {
  const main = document.querySelector("#main");
  if (!main) return null;
  return [...main.querySelectorAll('[aria-label*="uoted"], [data-testid*="quoted"], [class*="quoted"]')]
    .find((el) => !el.closest("div[data-id]") && !el.closest("header") && !el.closest("#side")) || null;
}`;

// Presses an element the way a mouse does: down, up, click, on its button when it sits in one.
const PRESS = `(el) => {
  const b = el.closest("button, [role=button], [role=menuitem], li") || el;
  for (const type of ["mousedown", "mouseup"]) b.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  b.click();
}`;

// Waits up to ms for find() to give something, looking every 100 ms.
const UNTIL = `async (find, ms) => {
  for (const end = Date.now() + ms; ;) {
    const v = find();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}`;

const REPLY_LABEL = /^(?:reply|yanıtla|cevapla|antworten|responder|répondre|rispondi|balas|beantwoorden)$/i;

// Starts a quoted reply to the message with this data-id, when the header names chat. Returns "quoted" (the
// banner is there), "already" (a banner was there before: the caller clears it or gives up), or why not:
// "wrong-chat", "no-row" (the note isn't on screen), "no-menu", "no-reply-item", "no-banner". Nothing is typed
// and nothing is sent. A menu it opened without a Reply in it is closed by its own button, or by an Escape sent to
// the menu itself; with no menu open nothing is pressed, since WhatsApp Web closes the open chat on an Escape no menu
// takes (seen on the Pro, December 2026: a voice note's reply found no chat open to type into). wait: how long each
// step waits for the page, in ms (the tests shorten them).
export const JS_QUOTE_REPLY = (chat, id, wait = {}) => {
  const w = { quick: 600, trigger: 1500, item: 2000, banner: 2000, close: 600, ...wait };
  return `(async () => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  const banner = ${QUOTE_BANNER};
  if (banner()) return "already";
  const want = ${JSON.stringify(String(id))};
  const row = [...document.querySelectorAll("#main div[data-id]")].find((r) => r.getAttribute("data-id") === want);
  if (!row) return "no-row";
  // The menus on the page before this asks for one: only a menu that comes after counts as the row's.
  const menus = () => [...document.querySelectorAll('[role="menu"], [role="application"]')].filter((el) => !el.closest("#side") && !el.closest("div[data-id]"));
  const had = new Set(menus());
  const opened = () => menus().find((el) => !had.has(el));
  const press = ${PRESS};
  const until = ${UNTIL};
  const label = ${REPLY_LABEL};
  const named = (el) => label.test((el.getAttribute("aria-label") || el.textContent || "").trim());
  const fire = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: type === "contextmenu" ? 2 : 0 }));
  if (row.scrollIntoView) row.scrollIntoView({ block: "center" });
  const bubble = row.querySelector("[data-pre-plain-text], .message-in, .message-out") || row;
  for (const type of ["mouseover", "mouseenter", "mousemove"]) { fire(row, type); if (bubble !== row) fire(bubble, type); }
  // A Reply button on the row itself, where the hover shows one.
  const quick = await until(() => [...row.querySelectorAll("[aria-label], [role=button]")].find(named), ${Number(w.quick)});
  if (quick) {
    press(quick);
    if (await until(banner, ${Number(w.banner)})) return "quoted";
  }
  const trigger = await until(() => row.querySelector('[data-icon="down-context"], [data-icon*="chevron-down"], [aria-label="Context menu"], [aria-label="Context Menu"], [aria-label="Message options"], [aria-label="Menu"]'), ${Number(w.trigger)});
  if (trigger) press(trigger);
  else fire(bubble, "contextmenu");
  const item = await until(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="application"] li, li[role="button"], div[role="button"], [aria-label]')]
    .find((el) => !el.closest("#side") && !el.closest("div[data-id]") && named(el)), ${Number(w.item)});
  if (!item) {
    if (trigger && opened()) { press(trigger); await until(() => !opened(), ${Number(w.close)}); }
    const left = opened();
    if (left) {
      try { left.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true })); } catch { /* it closes on the next click */ }
    }
    return trigger ? "no-reply-item" : "no-menu";
  }
  press(item);
  return (await until(banner, ${Number(w.banner)})) ? "quoted" : "no-banner";
})()`;
};

// "quoted" when the quote banner is there, "none" when it isn't, "wrong-chat" unless the header names chat.
export const JS_QUOTE_PRESENT = (chat) => `(() => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  return (${QUOTE_BANNER})() ? "quoted" : "none";
})()`;

// Closes the quote banner with its close button, when the header names chat: "cleared", "none" (no banner),
// "no-button", "still-there", "wrong-chat". A reply that didn't go out mustn't leave its quote for a later send.
// The button is looked for next to the banner only: up to four levels above it, never past the footer or into
// #main as a whole, where another panel's close button could be.
export const JS_QUOTE_CLEAR = (chat, wait = 1500) => `(async () => {
  if (!(${IS_OPEN})(${JSON.stringify(String(chat).trim())})) return "wrong-chat";
  const banner = ${QUOTE_BANNER};
  const until = ${UNTIL};
  const b = banner();
  if (!b) return "none";
  const sel = '[data-icon="x"], [data-icon="x-alt"], [data-icon*="close"], [aria-label="Cancel reply"], [aria-label*="ancel"], [aria-label="Close"]';
  let close = null;
  let scope = b;
  for (let up = 0; up <= 4 && scope && scope.nodeType === 1 && scope.id !== "main" && !close; up++) {
    close = [...scope.querySelectorAll(sel)].find((el) => !el.closest("div[data-id]") && !el.closest("header") && !el.closest("#side")) || null;
    if (scope.tagName === "FOOTER") break;
    scope = scope.parentNode;
  }
  if (!close) return "no-button";
  (${PRESS})(close);
  return (await until(() => !banner(), ${Number(wait)})) ? "cleared" : "still-there";
})()`;
