// A chat's title as WhatsApp Web shows it in two places, and when two are the same (README "Which chat is which").
// The chat list keeps a title as text in its span's title attribute ("Sam ❤️", which Add chat's results show). The
// open chat's header draws it as text with each emoji as an image (<img alt="❤️">), and an image's alt may lack the
// emoji's variation selector ("❤"). That markup is guessed: it explains why Add chat's pick of "Sam ❤️" failed every
// time in December 2026 ("WhatsApp didn't open that chat"), since a header read with textContent says "Sam", which
// never matched. So the page reads a title with its images' alt text (titleText), and two titles are compared by
// titleKey on both sides.
//
// wa.mjs sends titleKey, sameTitle and titleText into the page as source text (PAGE_TITLE), so each may use only its
// arguments, the other two and JavaScript built-ins. test/title.test.mjs runs the very same code.

// The title as two of them are compared: NFC, without variation selectors, joiners, zero-width spaces and
// direction marks, whitespace collapsed. "Sam ❤️" and "Sam ❤" are one key, and so are a family emoji with and
// without its joiners; "Sam ❤️" and "Sam" are not.
export function titleKey(s) {
  return String(s ?? "")
    .normalize("NFC")
    .replace(/[​-‏‪-‮⁠-⁤⁦-⁩︎️﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Whether two titles are one chat's: the same key, or for an unsaved contact, whose title is its number, the same
// digits however the number is spaced.
export function sameTitle(a, b) {
  const x = titleKey(a);
  const y = titleKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const digits = (s) => (/^\+?[\d\s().-]+$/.test(s) ? s.replace(/\D/g, "") : "");
  const d = digits(x);
  return d.length >= 6 && d === digits(y);
}

// An element's text as the page draws it: its text nodes, and each image as its alt text (data-plain-text when it
// has no alt), which is how WhatsApp Web draws emoji. Icons drawn as SVG are left out: their titles aren't the name.
export function titleText(el) {
  let s = "";
  const walk = (n) => {
    for (const c of (n && n.childNodes) || []) {
      if (c.nodeType === 3) s += c.nodeValue;
      else if (c.nodeType === 1) {
        const tag = String(c.tagName || "").toUpperCase();
        if (tag === "IMG") s += c.getAttribute("alt") || c.getAttribute("data-plain-text") || "";
        else if (tag !== "SVG" && tag !== "STYLE" && tag !== "SCRIPT") walk(c);
      }
    }
  };
  walk(el);
  return s;
}

export const PAGE_TITLE = [titleKey, sameTitle, titleText].map((f) => f.toString()).join("\n");

// An emoji in a title: a pictograph or a flag's letter, then the skin tones, selectors, joiners and pictographs that
// make one emoji with it. A joiner inside a word (as Indic scripts use one) isn't an emoji.
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}][\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}‍︎️⃣\u{e0020}-\u{e007f}]*/gu;

// What to type into WhatsApp's search to find a title: its longest stretch without emoji ("Sam" for "Sam ❤️"), the
// way the owner's "Sam" found "Sam ❤️"; a title without emoji, or one that is only emoji, as it is. The results are
// then matched on the whole title (sameTitle), so "Sam" and "Sam ❤️" stay two chats.
export function searchText(title) {
  const t = String(title ?? "").trim();
  const words = t.split(EMOJI).map((w) => w.trim()).filter(Boolean);
  return words.length ? words.reduce((a, b) => (b.length > a.length ? b : a)) : t;
}
