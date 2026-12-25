// @name in a one-line row (a weekly task, a parked item): one of his WhatsApp chats, named the short way. He types
// "@deniz"; the row shows the chat's own name, "Deniz Gürsoy", as a link to that chat. The row's text stays as he
// typed it, so the field he edits never holds an address.
//
// A name resolves only when it can mean one chat: the chat's whole name after the @, else a single word that starts
// the name of exactly one chat (or, when it starts none, a later word of exactly one). Anything else stays as text.

export interface Mention { start: number; end: number; name: string }

const WORD = /[\p{L}\p{N}]/u;
const TOKEN = /^[\p{L}\p{N}][\p{L}\p{N}._-]*/u;
/** Too short to mean anyone. */
const MIN = 2;

/** Letters as he types them on any keyboard: no accents, Turkish ı and İ as i, lower case. */
export const fold = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").toLowerCase();
const words = (name: string): string[] => fold(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The chat the text right after an @ names (at: the index after the @), and where the name ends. */
export function mentionAt(text: string, at: number, names: readonly string[]): { end: number; name: string } | null {
  const rest = text.slice(at);
  let whole: string | null = null;
  for (const name of names) {
    if (name.length <= (whole?.length ?? 0) || rest.length < name.length) continue;
    if (fold(rest.slice(0, name.length)) === fold(name) && !WORD.test(rest[name.length] ?? "")) whole = name;
  }
  if (whole) return { end: at + whole.length, name: whole };
  const token = rest.match(TOKEN)?.[0].replace(/[._-]+$/, "") ?? "";
  if (token.length < MIN) return null;
  const t = fold(token);
  const first = names.filter((n) => words(n)[0]?.startsWith(t));
  const found = first.length ? first : names.filter((n) => words(n).some((w) => w.startsWith(t)));
  return found.length === 1 ? { end: at + token.length, name: found[0]! } : null;
}

/** Every @name in the text that names one of his chats. An @ inside a word (an email address) is no mention. */
export function findMentions(text: string, names: readonly string[]): Mention[] {
  const out: Mention[] = [];
  if (!names.length) return out;
  for (let i = text.indexOf("@"); i !== -1; i = text.indexOf("@", i + 1)) {
    const before = text[i - 1] ?? "";
    if (WORD.test(before) || before === "@" || before === "/" || before === ".") continue;
    const m = mentionAt(text, i + 1, names);
    if (!m) continue;
    out.push({ start: i, end: m.end, name: m.name });
    i = m.end - 1;
  }
  return out;
}

/** The WhatsApp page's address for a chat (lib/tool-routes.ts, requestedChat). */
export const chatHref = (name: string): string => `#/app/whatsapp?chat=${encodeURIComponent(name)}`;
