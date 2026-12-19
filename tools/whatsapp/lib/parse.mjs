// The header WhatsApp Web writes on every message, in the attribute data-pre-plain-text:
//   "[14:05, 07/12/2026] Elif Bilir: "      en-GB, what the watcher asks Chrome for
//   "[2:05 PM, 12/7/2026] Elif Bilir: "     en-US (month first, 12-hour clock)
//   "[14:05, 07.12.2026] Elif Bilir: "      Turkish and other dotted locales
//   "[14:05, 2026-12-07] Elif Bilir: "      ISO locales
// The watcher pins Chrome to en-GB; these cope with the others in case WhatsApp follows another setting.
//
// wa.mjs sends these three functions into the page as source text (PAGE_PARSE), so each may use only its
// arguments, the other two and JavaScript built-ins. test/parse.test.mjs runs the very same code.

export function splitPrePlain(pre) {
  // Drop the direction marks some locales put around numbers.
  const s = String(pre || "").replace(/[‎‏‪-‮⁦-⁩]/g, "");
  const m = /^\s*\[\s*(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?(?:\s*([AaPp])\.?\s*[Mm]\.?)?\s*,\s*(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4})\.?\s*\]\s*([\s\S]*?)\s*:\s*$/.exec(s);
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]), ampm: m[3] ? m[3].toLowerCase() : "", a: Number(m[4]), b: Number(m[5]), c: Number(m[6]), yearFirst: m[4].length > 2, unpadded: m[4].length === 1 || m[5].length === 1, slash: s.includes("/"), sender: m[7] };
}

// "dmy" or "mdy" from the dates on the page that only read one way (a first number over 12 is a day,
// a second number over 12 is a day too). When every date could be either (a chat with only today's
// messages on 12/7), two tells break the tie: en-US writes 12/7/2026 without zero-padding, en-GB always
// 07/12/2026; and the clock (now): an order that dates a message in the future is wrong, and the order
// that puts the newest message closest to now is right. "" when nothing tells.
export function detectDateOrder(pres, now) {
  let dmy = 0;
  let mdy = 0;
  let unpaddedSlash = false;
  const parsed = [];
  for (const pre of pres || []) {
    const p = splitPrePlain(pre);
    if (!p || p.yearFirst) continue;
    parsed.push(pre);
    if (p.slash && p.unpadded) unpaddedSlash = true;
    if (p.a > 12 && p.b <= 12) dmy++;
    else if (p.b > 12 && p.a <= 12) mdy++;
  }
  if (dmy !== mdy) return dmy > mdy ? "dmy" : "mdy";
  if (unpaddedSlash) return "mdy";
  const t = Number(now);
  if (!(t > 0) || !parsed.length) return "";
  const latest = (order) => Math.max(0, ...parsed.map((pre) => parsePrePlain(pre, order).ts));
  const future = t + 24 * 60 * 60 * 1000;
  const d = latest("dmy");
  const m = latest("mdy");
  if (d > future && m <= future) return "mdy";
  if (m > future && d <= future) return "dmy";
  if (d === m) return "";
  return d > m ? "dmy" : "mdy";
}

// { ts, sender } from one header. ts reads the time on the clock of the browser that showed it (the same
// clock WhatsApp Web wrote it with), 0 when the header doesn't parse or names an impossible date. The day
// comes first, unless the second number is over 12 (so it must be the day) or the page reads month first.
export function parsePrePlain(pre, order) {
  const p = splitPrePlain(pre);
  if (!p) return { ts: 0, sender: "" };
  let year;
  let month;
  let day;
  if (p.yearFirst) {
    year = p.a; month = p.b; day = p.c;
  } else {
    const monthFirst = p.a > 12 ? false : p.b > 12 ? true : order === "mdy";
    day = monthFirst ? p.b : p.a;
    month = monthFirst ? p.a : p.b;
    year = p.c < 100 ? 2000 + p.c : p.c;
  }
  let hour = p.hour;
  if (p.ampm === "p" && hour < 12) hour += 12;
  if (p.ampm === "a" && hour === 12) hour = 0;
  if (year < 2000 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || p.minute > 59) return { ts: 0, sender: p.sender };
  const d = new Date(year, month - 1, day, hour, p.minute);
  if (d.getMonth() !== month - 1 || d.getDate() !== day) return { ts: 0, sender: p.sender }; // 31/02
  return { ts: d.getTime(), sender: p.sender };
}

export const PAGE_PARSE = [splitPrePlain, detectDateOrder, parsePrePlain].map((f) => f.toString()).join("\n");
