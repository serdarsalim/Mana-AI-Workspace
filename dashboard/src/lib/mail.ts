// The owner's mail, read through n8n on the server. Reading is all there is: nothing here, and nothing in the workflow,
// sends, drafts, deletes, files or labels a message, and an unread message that's read here stays unread.
//
// n8n holds the Google sign-ins. Its "Mana mail" workflow knows two mailboxes, work and personal, each with a sign-in of
// its own, and answers one POST:
//   {action: "search", mailbox, query?, limit?} → {ok: true, address, messages: [{id, threadId, from, to, subject, date, snippet, unread}], more}
//   {action: "read", mailbox, id}               → {ok: true, address, message: {id, threadId, from, to, cc, subject, date, text, cut, attachments}}
//   {action: "thread", mailbox, id}             → {ok: true, address, messages: [the same], left}, oldest first
//   {action: "check", mailbox}                  → {ok: true, address}
//   whatever fails                              → {ok: false, error}, with a status that fits
// address is the Google account the mailbox is signed in to, as Gmail reports it. cut is how many characters were left off
// the end of a long text, left how many older messages of a long thread, attachments are file names alone, and a draft
// that was never sent carries draft: true.
//
// Nothing is kept: no cache, no file, no row. The log gets counts and statuses, never a search, an address, a subject or a
// text. The workflow's address and the key it shares with the calendar's sit in ~/.mana/mail.env on the server
// (MANA_MAIL_URL, MANA_MAIL_KEY).
//
// A sign-in in n8n doesn't say which Google account was picked, so the owner file can: with mail.work or mail.personal
// stated, mail from any other account is refused.

import { DEV } from "./dev-mode";
import { n8nLink } from "./n8n-link";
import { OWNER } from "./owner";

export const MAILBOXES = ["work", "personal"] as const;
export type Mailbox = (typeof MAILBOXES)[number];

interface MailHead { id: string; threadId: string; from: string; to: string; subject: string; date: string; draft?: true }
export interface MailHit extends MailHead { snippet: string; unread: boolean }
export interface MailMessage extends MailHead { cc: string; text: string; cut: number; attachments: string[] }
/** matches: whether it's the account the owner file states, null when it states none. */
export interface MailboxCheck { mailbox: Mailbox; address: string | null; matches: boolean | null; error: string | null }

/** What went wrong, in words that name no address and quote no mail, and the status the cockpit answers with. */
export class MailError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const DEFAULT_HITS = 10;
const MAX_HITS = 25;
const QUERY_CHARS = 500;
const MESSAGE_CHARS = 20_000;
/** What the texts of one answer come to at most: a thread of twenty long messages is more than an agent can take in. */
const ANSWER_CHARS = 60_000;
const TIMEOUT_MS = 30_000;

type Answer = Record<string, unknown>;
const isObject = (v: unknown): v is Answer => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const count = (v: unknown): number => (typeof v === "number" && v > 0 ? Math.floor(v) : 0);
const rows = (v: unknown): Answer[] => (Array.isArray(v) ? v.filter(isObject) : []);

// ── talking to n8n ──────────────────────────────────────────────────────────

async function ask(mailbox: Mailbox, request: Answer): Promise<Answer> {
  // The tunnel up.sh opens for the calendar reaches the server's own n8n, with the same key. Dev stops before it.
  if (DEV) throw new MailError("dev mode: mail is off (MANA_ENV=dev)", 503);
  const link = n8nLink({ file: "mail.env", at: "MANA_MAIL_ENV", url: "MANA_MAIL_URL", key: "MANA_MAIL_KEY" });
  if (!link) throw new MailError("mail link isn't set up", 503);
  let res: Response;
  try {
    res = await fetch(link.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mana-Key": link.key },
      body: JSON.stringify({ ...request, mailbox }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch { throw new MailError("n8n didn't answer", 502); }
  const answer: unknown = await res.json().catch(() => null);
  if (isObject(answer) && answer.ok === true) return answer;
  // The workflow says what went wrong. Without its words, n8n itself turned the call away.
  if (isObject(answer) && answer.ok === false) throw new MailError(text(answer.error).slice(0, 180) || "n8n gave no reason", res.status >= 400 ? res.status : 502);
  throw new MailError(`n8n answered ${res.status}${res.status === 404 ? ": the mail workflow is off" : ""}`, 502);
}

/** Whether two addresses are one Google account. Gmail ignores the dots in its own addresses. */
export function sameAccount(a: string, b: string): boolean {
  const plain = (address: string) => {
    const [name = "", domain = ""] = address.trim().toLowerCase().split("@");
    return /^(gmail|googlemail)\.com$/.test(domain) ? `${name.replaceAll(".", "")}@gmail.com` : `${name}@${domain}`;
  };
  return plain(a) === plain(b);
}

/** One answer with mail in it, from the account it should come from. */
async function mailFrom(mailbox: Mailbox, action: "search" | "read" | "thread", rest: Answer): Promise<Answer> {
  try {
    const answer = await ask(mailbox, { action, ...rest });
    const stated = OWNER.mail[mailbox];
    if (stated && !sameAccount(stated, text(answer.address))) throw new MailError(`The ${mailbox} mailbox is signed in to another Google account than the one set for it, so its mail is refused.`, 409);
    if (action === "read" ? !isObject(answer.message) : !Array.isArray(answer.messages)) throw new MailError("n8n sent an unexpected answer", 502);
    console.log(`[mail] ${mailbox} ${action}: ${action === "read" ? 1 : rows(answer.messages).length}`);
    return answer;
  } catch (e) {
    console.error(`[mail] ${mailbox} ${action} failed: ${e instanceof MailError ? e.status : "unexpected"}`);
    throw e;
  }
}

// ── shaping: the contract's own fields, whatever else an answer carries ─────

const head = (m: Answer): MailHead => ({
  id: text(m.id), threadId: text(m.threadId), from: text(m.from), to: text(m.to), subject: text(m.subject), date: text(m.date),
  ...(m.draft === true ? { draft: true } : {}),
});
const hit = (m: Answer): MailHit => ({ ...head(m), snippet: text(m.snippet), unread: m.unread === true });
const message = (m: Answer): MailMessage => ({
  ...head(m), cc: text(m.cc), text: text(m.text), cut: count(m.cut),
  attachments: (Array.isArray(m.attachments) ? m.attachments : []).filter((a): a is string => typeof a === "string"),
});

/** Long texts cut so that together they fit one answer. The short ones stay whole. */
function fit(messages: MailMessage[]): MailMessage[] {
  let room = MESSAGE_CHARS;
  while (messages.reduce((sum, m) => sum + Math.min(m.text.length, room), 0) > ANSWER_CHARS) room = Math.floor(room * 0.9);
  return messages.map((m) => {
    if (m.text.length <= room) return m;
    const kept = m.text.slice(0, room).replace(/[\uD800-\uDBFF]$/, ""); // not half an emoji
    return { ...m, text: kept, cut: m.cut + m.text.length - kept.length };
  });
}

// ── what the cockpit offers ─────────────────────────────────────────────────

function parseMailbox(v: unknown): Mailbox {
  if (v === "work" || v === "personal") return v;
  throw new MailError("mailbox must be work or personal", 400);
}

function parseId(v: unknown, what: "id" | "threadId"): string {
  const id = text(v).trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new MailError(`id must be a message's ${what} from a mail search`, 400);
  return id;
}

/** Messages a search finds, newest first, without their text. query is Gmail's own search syntax; none finds the latest. */
export async function searchMail(q: Answer): Promise<{ mailbox: Mailbox; messages: MailHit[]; more: boolean }> {
  const mailbox = parseMailbox(q.mailbox);
  const query = text(q.query).trim();
  if (query.length > QUERY_CHARS) throw new MailError(`query is longer than ${QUERY_CHARS} characters`, 400);
  const limit = Math.min(MAX_HITS, Math.max(1, Math.floor(Number(q.limit)) || DEFAULT_HITS));
  const answer = await mailFrom(mailbox, "search", { query, limit });
  return { mailbox, messages: rows(answer.messages).slice(0, limit).map(hit), more: answer.more === true };
}

export async function readMail(q: Answer): Promise<{ mailbox: Mailbox; message: MailMessage }> {
  const mailbox = parseMailbox(q.mailbox);
  const answer = await mailFrom(mailbox, "read", { id: parseId(q.id, "id") });
  return { mailbox, message: fit([message(answer.message as Answer)])[0]! };
}

/** A whole conversation, oldest first. left: how many older messages it has beyond these. */
export async function readThread(q: Answer): Promise<{ mailbox: Mailbox; messages: MailMessage[]; left: number }> {
  const mailbox = parseMailbox(q.mailbox);
  const answer = await mailFrom(mailbox, "thread", { id: parseId(q.id, "threadId") });
  return { mailbox, messages: fit(rows(answer.messages).map(message)), left: count(answer.left) };
}

/** Which Google account each mailbox is signed in to. Reads no mail. */
export async function checkMail(): Promise<{ mailboxes: MailboxCheck[] }> {
  return { mailboxes: await Promise.all(MAILBOXES.map(async (mailbox): Promise<MailboxCheck> => {
    try {
      const address = text((await ask(mailbox, { action: "check" })).address);
      if (!address) throw new MailError("n8n sent an unexpected answer", 502);
      const stated = OWNER.mail[mailbox];
      return { mailbox, address, matches: stated ? sameAccount(stated, address) : null, error: null };
    } catch (e) {
      return { mailbox, address: null, matches: null, error: e instanceof MailError ? e.message : "mail failed" };
    }
  })) };
}

const ROUTES: Record<string, (q: Answer) => Promise<unknown>> = {
  "GET /api/mail/check": checkMail,
  "POST /api/mail/search": searchMail,
  "POST /api/mail/read": readMail,
  "POST /api/mail/thread": readThread,
};

/** One request under /api/mail, for the owner alone. A search arrives in the body, so it's in no address and no log. */
export async function answerMail(r: { owner: boolean; method: string | undefined; path: string; body: () => Promise<unknown> }): Promise<{ status: number; data: unknown }> {
  if (!r.owner) return { status: 403, data: { error: "owner only" } };
  const run = ROUTES[`${r.method} ${r.path}`];
  if (!run) return { status: 404, data: { error: "not found" } };
  let q: unknown;
  try { q = await r.body(); } catch { return { status: 400, data: { error: "the request is too long, or isn't JSON" } }; }
  try {
    return { status: 200, data: await run(isObject(q) ? q : {}) };
  } catch (e) {
    return e instanceof MailError ? { status: e.status, data: { error: e.message } } : { status: 500, data: { error: "mail failed" } };
  }
}
