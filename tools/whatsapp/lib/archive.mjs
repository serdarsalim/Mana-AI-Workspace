// The archive: every message that has left state.json (lib/state.mjs prune), kept for good. In the watcher's folder,
// archive/<YYYY-MM>.jsonl, a message a line, the whole of it as it stood in state.json plus archivedAt, in the month (UTC)
// of the time the page sorts it by. Lines are only ever added. The files its messages came with (photos, videos, documents)
// are beside it in archive/attachments (lib/attachments.mjs archiveAttachments). (why: docs/decisions/0086)
//
// Two things about it that readArchive takes care of:
// - A message can be there twice: the watcher stopped after writing it here and before saving state.json, or WhatsApp
//   showed it again long after. The first line counts: it has what Mana did about the message.
// - A line keeps the name its chat had when it was written, archivedAt. state.renames says what that chat is called now.
//
// Nothing of the watcher is imported here, because Mana's MCP server reads the archive with this file too
// (mcp/src/server.js whatsappMessages).
import { appendFileSync, closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";

const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/;
const LAST_DAY = Date.UTC(9999, 11, 31); // past it a year has five digits, and its file wouldn't be found again

/** The time a message is sorted by: its own, or when it was seen. */
export const when = (m) => Number(m.ts) || Number(m.seenAt) || 0;

const monthOf = (t) => new Date(Math.min(Math.max(t, 0), LAST_DAY)).toISOString().slice(0, 7);

/** Adds messages, and has them on the disk before it returns. It throws when any couldn't be written: the caller keeps
 *  them all and adds them again later, since one that's there twice counts once. */
export function appendArchive(dir, messages, now) {
  const months = new Map();
  for (const m of messages) {
    const month = monthOf(when(m));
    months.set(month, `${months.get(month) ?? ""}${JSON.stringify({ ...m, archivedAt: now })}\n`);
  }
  if (months.size) mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [month, lines] of months) {
    const fd = openSync(join(dir, `${month}.jsonl`), "a+", 0o600);
    try {
      appendFileSync(fd, endsMidLine(fd) ? `\n${lines}` : lines);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

// A line that a full disk or a crash cut off is closed first, or the next message would be lost with it.
function endsMidLine(fd) {
  const { size } = fstatSync(fd);
  const last = Buffer.alloc(1);
  return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
}

/** What a chat that was called name at a time is called now. renames: state.renames, [{ from, to, at }], oldest first. A
 *  name that another chat has taken since stays that chat's from then on. */
export function nameNow(renames, name, at) {
  for (const r of renames) if (r.from === name && r.at >= at) [name, at] = [r.to, r.at];
  return name;
}

/**
 * A chat's archived messages, newest first. A month's file is read when the caller gets that far, so whoever stops early
 * reads little. chat: its name now. renames: state.renames.
 * from: a message's id to start at. That message comes first, and nothing comes when it isn't in the archive.
 * since: how far back, in ms. skip: ids to leave out, those the caller still has from state.json.
 */
export function* readArchive(dir, chat, { renames = [], from = "", since = -Infinity, skip = new Set() } = {}) {
  let files;
  try { files = readdirSync(dir); } catch (e) { if (e.code === "ENOENT") return; throw e; }
  // Every name the chat may have had, as it stands in a line: what has none of them is another chat's, and isn't parsed.
  const names = [...new Set([chat, ...renames.map((r) => r.from)])].map((n) => JSON.stringify(n));
  const named = (text) => names.some((n) => text.includes(n));
  const start = JSON.stringify(from);
  const given = new Set(skip);
  let started = !from;
  for (const file of files.filter((f) => MONTH_FILE.test(f)).sort().reverse()) {
    if (file.slice(0, 7) < monthOf(since)) return;
    const text = readFileSync(join(dir, file), "utf8");
    if (!named(text) || (!started && !text.includes(start))) continue;
    const month = new Map(); // by id, each message's first line
    for (const line of text.split("\n")) {
      if (!named(line)) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; } // cut off
      if (typeof m?.id !== "string" || typeof m.group !== "string" || month.has(m.id)) continue;
      if (nameNow(renames, m.group, Number(m.archivedAt) || 0) === chat) month.set(m.id, { ...m, group: chat });
    }
    // WhatsApp's times are whole minutes: within one, the later line is the newer message.
    for (const m of [...month.values()].sort((a, b) => when(a) - when(b)).reverse()) {
      if (when(m) < since) return;
      started ||= m.id === from;
      if (!started || given.has(m.id)) continue;
      given.add(m.id);
      yield m;
    }
  }
}
