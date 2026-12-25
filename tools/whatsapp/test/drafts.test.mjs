import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as q from "../lib/drafts.mjs";

const NOW = Date.UTC(2026, 11, 7, 6, 5);
const HOUR = 60 * 60_000;
const ALLOW = { sendTo: ["Automation Check", "Begüm"], groupNames: ["Automation Check", "Ops Group"], now: NOW, ttlMs: 24 * HOUR };

test("checkDraft: chat and text cleaned and held to their lengths", () => {
  assert.deepEqual(q.checkDraft({ chat: "  Begüm \n", text: "\r\nHi\tthere\u0007\r\nsecond line​ ", from: " mcp:\nclaude " }), { chat: "Begüm", text: "Hi there\nsecond line​", from: "mcp: claude", kind: null, replyTo: null });
  assert.equal(q.checkDraft({ chat: "x", text: "y" }).from, "unknown");
  assert.equal(q.checkDraft({ chat: "x", text: "y", from: "f".repeat(60) }).from.length, 40);
  assert.equal(q.checkDraft({ chat: "x", text: "a\rb" }).text, "a\nb");
  for (const [input, error] of [
    [null, "chat must be a string"], [{ text: "y" }, "chat must be a string"], [{ chat: " \u0000 ", text: "y" }, "chat is empty"],
    [{ chat: "c".repeat(101), text: "y" }, "chat is longer than 100 characters"], [{ chat: "x", text: 5 }, "text must be a string"],
    [{ chat: "x", text: " \u0001\n " }, "text is empty"], [{ chat: "x", text: "t".repeat(4001) }, "text is 4001 characters; at most 4000"],
  ]) assert.equal(q.checkDraft(input).error, error, JSON.stringify(input)?.slice(0, 60));
  assert.equal(q.checkDraft({ chat: "c".repeat(100), text: "t".repeat(4000) }).error, undefined, "the limits themselves pass");
});

test("checkDraft: a voice reply's kind and replyTo, when they're what they say", () => {
  const id = "false_120363000000000000@g.us_3EB0AAAA_447700000000@c.us";
  assert.deepEqual(q.checkDraft({ chat: "x", text: "y", kind: "summary", replyTo: ` ${id} ` }), { chat: "x", text: "y", from: "unknown", kind: "summary", replyTo: id });
  for (const [extra, error] of [
    [{ kind: "essay" }, "kind must be one of transcript, summary"], [{ replyTo: 5 }, "replyTo must be a message id"],
    [{ replyTo: "   " }, "replyTo must be a message id"], [{ replyTo: "a b" }, "replyTo must be a message id"],
    [{ replyTo: "x".repeat(201) }, "replyTo must be a message id"], [{ replyTo: "a\u0000b" }, "replyTo must be a message id"],
  ]) assert.equal(q.checkDraft({ chat: "x", text: "y", ...extra }).error, error, JSON.stringify(extra));
});

test("addDraft: replyTo counts only for a voice note in the draft's own chat", () => {
  const note = (chat, id) => (chat === "Ops Group" && id === "note-1" ? NOW - HOUR : null);
  const r = q.addDraft([], { chat: "Ops Group", text: "Transkript", from: "transcribe", kind: "transcript", replyTo: "note-1" }, { ...ALLOW, note });
  assert.deepEqual([r.draft.replyTo, r.draft.replyAt, r.draft.kind, r.replyIgnored], ["note-1", NOW - HOUR, "transcript", undefined]);
  const elsewhere = q.addDraft([], { chat: "Begüm", text: "x", replyTo: "note-1" }, { ...ALLOW, note });
  assert.deepEqual([elsewhere.code, elsewhere.draft.replyTo, elsewhere.draft.replyAt], [201, null, null], "another chat's note isn't quoted: the draft goes plain");
  assert.equal(elsewhere.replyIgnored, 'note-1 is not a voice note in "Begüm"');
  assert.equal(q.addDraft([], { chat: "Ops Group", text: "x", replyTo: "nope" }, ALLOW).draft.replyTo, null, "no note lookup, no quote");
});

test("addDirect: Alex's own message starts approved, says it was his, and keeps nothing it refuses", () => {
  const drafts = [];
  const r = q.addDirect(drafts, { chat: "Ops Group", text: " Bakıyorum \r\n", from: "someone else", auto: true }, { ...ALLOW, login: "alex@example.com" });
  assert.equal(r.code, 201);
  assert.deepEqual({ ...r.draft, id: "", key: "" }, {
    id: "", chat: "Ops Group", text: "Bakıyorum", from: "owner", createdAt: NOW, expiresAt: NOW + 24 * HOUR, status: "approved",
    by: "cockpit:alex@example.com", decidedAt: NOW, sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: null }, key: "",
    kind: null, replyTo: null, replyAt: null, direct: true, quote: null, jid: null, dev: false,
  });
  assert.equal(drafts.length, 1);
  const no = q.addDirect(drafts, { chat: "Someone Else", text: "hi" }, { ...ALLOW, login: "alex@example.com" });
  assert.deepEqual([no.code, no.error, no.draft], [403, 'chat "Someone Else" is not in sendTo or the watched groups', undefined]);
  assert.equal(q.addDirect(drafts, { chat: "Ops Group", text: "hi" }, { ...ALLOW, login: " \n" }).code, 403, "no login, no door");
  assert.equal(q.addDirect(drafts, { chat: "Ops Group", text: "  " }, { ...ALLOW, login: "alex@example.com" }).code, 400);
  assert.equal(drafts.length, 1, "only the one that went");
});

test("addDirect: Send to chat under a voice note quotes the note; a kind needs one, and it must be a voice note of that chat", () => {
  const drafts = [];
  const note = (chat, id) => (chat === "Ops Group" && id === "note-1" ? NOW - 60_000 : null);
  const me = { ...ALLOW, login: "alex@example.com", note };
  const r = q.addDirect(drafts, { chat: "Ops Group", text: "Yarın bakalım", kind: "transcript", replyTo: " note-1 " }, me);
  assert.equal(r.code, 201);
  assert.deepEqual([r.draft.status, r.draft.by, r.draft.direct, r.draft.kind, r.draft.replyTo, r.draft.replyAt], ["approved", "cockpit:alex@example.com", true, "transcript", "note-1", NOW - 60_000]);
  const gone = q.addDirect(drafts, { chat: "Ops Group", text: "x", kind: "summary", replyTo: "note-2" }, me);
  assert.deepEqual([gone.code, gone.error], [400, "that voice note isn't in Mana's copy of \"Ops Group\""]);
  assert.deepEqual(q.addDirect(drafts, { chat: "Ops Group", text: "x", kind: "summary" }, me).error, "kind needs replyTo, the voice note it answers");
  assert.equal(q.addDirect(drafts, { chat: "Ops Group", text: "x", kind: "both", replyTo: "note-1" }, me).code, 400);
  assert.equal(q.addDirect(drafts, { chat: "Ops Group", text: "x", replyTo: "note-1" }, { ...ALLOW, login: "alex@example.com" }).code, 400, "no note lookup, no quote");
  assert.equal(drafts.length, 1, "only the one that went");
});

test("addDirect: Reply in a message's menu quotes any message of that chat, and goes as he wrote it when the quote fails", () => {
  const drafts = [];
  const note = () => null;
  const message = (chat, id) => (chat === "Ops Group" && id === "msg-1" ? NOW - 5_000 : null);
  const me = { ...ALLOW, login: "alex@example.com", note, message };
  const r = q.addDirect(drafts, { chat: "Ops Group", text: "Bakıyorum", replyTo: "msg-1" }, me);
  assert.deepEqual([r.code, r.draft.direct, r.draft.kind, r.draft.replyTo, r.draft.replyAt], [201, true, null, "msg-1", NOW - 5_000]);
  assert.equal(q.replyText(r.draft, 64), "Bakıyorum", "his own words, no \"Re voice note\"");
  const gone = q.addDirect(drafts, { chat: "Ops Group", text: "x", replyTo: "msg-2" }, me);
  assert.deepEqual([gone.code, gone.error], [400, "that message isn't in Mana's copy of \"Ops Group\""]);
  assert.equal(q.addDirect(drafts, { chat: "Ops Group", text: "x", kind: "summary", replyTo: "msg-1" }, me).code, 400, "a summary still needs a voice note");
  assert.equal(drafts.length, 1);
});

test("addChatApproved: an agent's message Alex approved in chat starts approved, keeps his words, refuses as any draft", () => {
  const drafts = [];
  const r = q.addChatApproved(drafts, { chat: "Ops Group", text: " Mesaj eski haline çevrildi \n", from: "mcp:acme", approval: "  yes\nsend it ", auto: true, kind: "summary", replyTo: "x" }, ALLOW);
  assert.equal(r.code, 201);
  assert.deepEqual({ ...r.draft, id: "", key: "" }, {
    id: "", chat: "Ops Group", text: "Mesaj eski haline çevrildi", from: "mcp:acme", createdAt: NOW, expiresAt: NOW + 24 * HOUR, status: "approved",
    by: "chat:acme", decidedAt: NOW, sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: null }, key: "",
    kind: null, replyTo: null, replyAt: null, direct: false, quote: null, jid: null, dev: false, approval: "yes send it",
  });
  assert.deepEqual(q.normalizeDraft(JSON.parse(JSON.stringify(r.draft))), r.draft, "the approval survives the file");
  const no = q.addChatApproved(drafts, { chat: "Someone Else", text: "hi", from: "mcp:x", approval: "send" }, ALLOW);
  assert.deepEqual([no.code, no.error, no.draft], [403, 'chat "Someone Else" is not in sendTo or the watched groups', undefined]);
  assert.equal(q.addChatApproved(drafts, { chat: "Ops Group", text: "hi", approval: " \n" }, ALLOW).code, 400, "no words, no send");
  assert.equal(q.addChatApproved(drafts, { chat: "Ops Group", text: "hi", approval: 1 }, ALLOW).code, 400);
  assert.equal(q.addChatApproved(drafts, { chat: "Ops Group", text: "hi", approval: "x".repeat(501) }, ALLOW).code, 400);
  assert.equal(q.addChatApproved(drafts, { chat: "Ops Group", text: " ", approval: "send" }, ALLOW).code, 400);
  assert.equal(drafts.length, 1, "only the one that went");
  assert.equal("approval" in q.addDraft(drafts, { chat: "Ops Group", text: "x" }, ALLOW).draft, false, "a plain draft has no approval");
});

test("replyText: a reply that couldn't quote its note says which note it answers", () => {
  assert.equal(q.replyText({ text: "Yarın bakarız" }, 63.8), "*Re voice note (1:04)*\nYarın bakarız", "in bold on its own line, with the length WhatsApp shows on the note");
  assert.equal(q.replyText({ text: "x" }, 9), "*Re voice note (0:09)*\nx");
  for (const unknown of [undefined, null, 0, NaN]) assert.equal(q.replyText({ text: "x" }, unknown), "*Re voice note*\nx");
});

test("splitNoteLine: that line off a message again, as WhatsApp shows it, and as it used to be", () => {
  const is = (row, note, text) => assert.deepEqual(q.splitNoteLine(row), { note, text });
  is("Re voice note (1:04)\nYarın bakarız", "Voice note 1:04", "Yarın bakarız");
  is("*Re voice note (1:04)*\nYarın\nbakarız", "Voice note 1:04", "Yarın\nbakarız");
  is("Re voice note\nYarın", "Voice note", "Yarın");
  is("Re voice note 14:05: Yarın", "Voice note", "Yarın");
  is("Re voice note: Yarın", "Voice note", "Yarın");
  is("Re voice notes: we need them", "", "Re voice notes: we need them");
  is("Yarın bakarız", "", "Yarın bakarız");
  is(undefined, "", "");
});

test("addDraft: an allowed chat waits for approval, with an id, a key and its expiry", () => {
  const drafts = [];
  const r = q.addDraft(drafts, { chat: "Begüm", text: "Akşam görüşelim", from: "cli" }, ALLOW);
  assert.equal(r.code, 201);
  const d = r.draft;
  assert.match(d.id, q.ID_RE);
  assert.match(d.key, q.KEY_RE);
  assert.deepEqual({ ...d, id: "", key: "" }, {
    id: "", chat: "Begüm", text: "Akşam görüşelim", from: "cli", createdAt: NOW, expiresAt: NOW + 24 * HOUR, status: "pending",
    by: null, decidedAt: null, sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: null }, key: "",
    kind: null, replyTo: null, replyAt: null, direct: false, quote: null, jid: null, dev: false,
  });
  assert.equal(drafts.length, 1);
  assert.equal(q.addDraft(drafts, { chat: "Ops Group", text: "x" }, ALLOW).code, 201, "a watched group is allowed even when sendTo doesn't list it");
  const ids = new Set(Array.from({ length: 200 }, () => q.addDraft(drafts, { chat: "Begüm", text: "x" }, ALLOW).draft.id));
  assert.equal(ids.size, 200);
});

test("addDraft: a chat that isn't allowed is refused and kept as refused; bad input keeps nothing", () => {
  const drafts = [];
  const r = q.addDraft(drafts, { chat: "Someone Else", text: "hi" }, ALLOW);
  assert.deepEqual([r.code, r.error, r.draft.status, r.draft.error], [403, 'chat "Someone Else" is not in sendTo or the watched groups', "refused", 'chat "Someone Else" is not in sendTo or the watched groups']);
  assert.equal(r.draft.decidedAt, NOW);
  assert.equal(drafts.length, 1);
  assert.equal(q.addDraft(drafts, { chat: "automation check", text: "hi" }, ALLOW).code, 403, "exact names only");
  const none = q.addDraft([], { chat: "Begüm", text: "hi" }, { ...ALLOW, sendTo: [], groupNames: [] });
  assert.equal(none.error, "sendTo is empty and no groups are watched: nothing may be sent");
  assert.equal(q.addDraft(drafts, { chat: "Begüm", text: "" }, ALLOW).code, 400);
  assert.equal(drafts.length, 2);
});

test("auto: only the transcriber, only to a watched group, only with the secret", () => {
  const go = q.addDraft([], { chat: "Ops Group", text: "Ses kaydı: ...", from: "transcribe", auto: true }, { ...ALLOW, secretOk: true });
  assert.deepEqual([go.code, go.draft.status, go.draft.by, go.draft.auto, go.draft.decidedAt, go.autoIgnored], [201, "approved", "auto:transcribe", true, NOW, undefined]);
  for (const [input, secretOk, why] of [
    [{ chat: "Ops Group", from: "transcribe" }, false, "no secret"],
    [{ chat: "Ops Group", from: "cli" }, true, 'from "cli" is not transcribe'],
    [{ chat: "Begüm", from: "transcribe" }, true, '"Begüm" is not a watched group'],
  ]) {
    const r = q.addDraft([], { ...input, text: "x", auto: true }, { ...ALLOW, secretOk });
    assert.deepEqual([r.code, r.draft.status, r.draft.auto, r.draft.by, r.autoIgnored], [201, "pending", false, null, why], why);
  }
  assert.equal(q.addDraft([], { chat: "Ops Group", text: "x", from: "transcribe", auto: "yes" }, { ...ALLOW, secretOk: true }).draft.status, "pending", "only true counts");
  assert.equal(q.addDraft([], { chat: "Ops Group", text: "x", from: "transcribe" }, { ...ALLOW, secretOk: true }).autoIgnored, undefined, "no flag, nothing to note");
  assert.equal(q.addDraft([], { chat: "Elsewhere", text: "x", from: "transcribe", auto: true }, { ...ALLOW, secretOk: true }).draft.status, "refused");
});

test("auto: only for a chat set to send its voice replies on its own; a summary says so in by", () => {
  const opts = { ...ALLOW, secretOk: true, autoChats: ["Automation Check"] };
  const asks = q.addDraft([], { chat: "Ops Group", text: "x", from: "transcribe", auto: true }, opts);
  assert.deepEqual([asks.draft.status, asks.draft.by, asks.autoIgnored], ["pending", null, '"Ops Group" doesn\'t post voice notes back on its own']);
  const goes = q.addDraft([], { chat: "Automation Check", text: "Kısa özet", from: "transcribe", kind: "summary", auto: true }, opts);
  assert.deepEqual([goes.draft.status, goes.draft.by, goes.draft.kind], ["approved", "auto:summary", "summary"]);
  assert.equal(q.autoDecision({ auto: true, from: "transcribe", chat: "Ops Group" }, { groupNames: ["Ops Group"], secretOk: true }).auto, true, "without autoChats every watched group may (the old callers)");
});

test("a saved draft keeps its reply fields; a line from before them reads with none", () => {
  const d = q.addDraft([], { chat: "Ops Group", text: "x", kind: "transcript", replyTo: "note-1" }, { ...ALLOW, note: () => NOW }).draft;
  d.quote = "fallback";
  assert.deepEqual(q.normalizeDraft(JSON.parse(JSON.stringify(d))), d);
  const { kind: _k, replyTo: _r, replyAt: _a, direct: _d, quote: _q, ...old } = d;
  const read = q.normalizeDraft(old);
  assert.deepEqual([read.kind, read.replyTo, read.replyAt, read.direct, read.quote], [null, null, null, false, null]);
  assert.equal(q.normalizeDraft({ ...d, quote: "maybe", kind: "essay" }).quote, null);
});

test("decide: the right key only, pending only, nothing changes otherwise", () => {
  const drafts = [];
  const d = q.addDraft(drafts, { chat: "Begüm", text: "x", from: "cli" }, ALLOW).draft;
  const before = structuredClone(d);
  assert.deepEqual(q.decide(drafts, d.id, "0".repeat(32), "approve", "page", NOW + 1), { code: 403, error: "wrong key" });
  assert.deepEqual(q.decide(drafts, d.id, d.key.toUpperCase(), "approve", "page", NOW + 1), { code: 403, error: "wrong key" });
  assert.deepEqual(q.decide(drafts, d.id, undefined, "approve", "page", NOW + 1), { code: 403, error: "wrong key" });
  assert.deepEqual(q.decide(drafts, "nope1234", d.key, "approve", "page", NOW + 1), { code: 404, error: "no such draft" });
  assert.deepEqual(q.decide(drafts, d.id, d.key, "send", "page", NOW + 1), { code: 400, error: "decision must be approve or reject" });
  assert.deepEqual(d, before);
  const ok = q.decide(drafts, d.id, d.key, "approve", "telegram:42", NOW + 5);
  assert.deepEqual([ok.code, ok.draft.status, ok.draft.by, ok.draft.decidedAt], [200, "approved", "telegram:42", NOW + 5]);
  assert.deepEqual(q.decide(drafts, d.id, d.key, "reject", "page", NOW + 6), { code: 409, error: "already approved" });
  assert.equal(d.status, "approved");
});

test("decide: rejecting, the cockpit's trusted door without a key, and a draft past its time", () => {
  const drafts = [];
  const a = q.addDraft(drafts, { chat: "Begüm", text: "a" }, ALLOW).draft;
  const b = q.addDraft(drafts, { chat: "Begüm", text: "b" }, ALLOW).draft;
  const c = q.addDraft(drafts, { chat: "Begüm", text: "c" }, ALLOW).draft;
  assert.equal(q.decide(drafts, a.id, a.key, "reject", "approve page", NOW).draft.status, "rejected");
  assert.equal(q.decide(drafts, b.id, null, "approve", "cockpit:alex@example.com", NOW, { trusted: true }).draft.by, "cockpit:alex@example.com");
  assert.deepEqual(q.decide(drafts, c.id, c.key, "approve", "page", NOW + 24 * HOUR), { code: 409, error: "already expired" });
  assert.equal(c.status, "pending", "decide records nothing; expire() does");
  const r = q.decide(drafts, a.id, a.key, "approve", "x", NOW);
  assert.deepEqual(r, { code: 409, error: "already rejected" });
  assert.equal(q.decide(drafts, a.id, a.key, "approve", "x\n".repeat(80), NOW + 1).error, "already rejected");
});

test("expire, interrupted, sent and failed", () => {
  const drafts = [];
  const old = q.addDraft(drafts, { chat: "Begüm", text: "old" }, { ...ALLOW, now: NOW - 25 * HOUR }).draft;
  const fresh = q.addDraft(drafts, { chat: "Begüm", text: "fresh" }, ALLOW).draft;
  const flying = q.addDraft(drafts, { chat: "Begüm", text: "flying" }, ALLOW).draft;
  q.decide(drafts, flying.id, flying.key, "approve", "page", NOW);
  assert.deepEqual(q.expire(drafts, NOW), [old]);
  assert.deepEqual([old.status, old.decidedAt, fresh.status], ["expired", NOW - HOUR, "pending"]);
  assert.deepEqual(q.expire(drafts, NOW), [], "once");
  assert.deepEqual(q.interrupted(drafts), [flying]);
  assert.equal(flying.status, "failed");
  assert.match(flying.error, /restarted before this was confirmed sent; check the chat/);
  q.markSent(fresh, "true_123@g.us_3EB0", NOW + 9);
  assert.deepEqual([fresh.status, fresh.sentAt, fresh.waId, fresh.error], ["sent", NOW + 9, "true_123@g.us_3EB0", null]);
  q.markFailed(old, "x".repeat(400));
  assert.equal(old.error.length, 300);
  assert.deepEqual(q.counts(drafts), { pending: 0, sent: 1, failed: 2 });
  assert.deepEqual(q.pending(drafts), []);
});

test("publicDraft has no key; the list is open drafts plus the last 50 decided, newest first", () => {
  const drafts = [];
  for (let i = 0; i < 60; i++) {
    const d = q.addDraft(drafts, { chat: "Begüm", text: `n${i}` }, { ...ALLOW, now: NOW + i }).draft;
    if (i % 10) q.decide(drafts, d.id, d.key, "reject", "page", NOW + i);
  }
  const list = q.listPublic(drafts);
  assert.equal(list.length, 6 + 50);
  assert.ok(list.every((d) => !("key" in d)));
  assert.doesNotMatch(JSON.stringify(list), new RegExp(drafts[0].key));
  assert.deepEqual(list.slice(0, 3).map((d) => d.text), ["n59", "n58", "n57"]);
  assert.deepEqual(list.filter((d) => d.status === "pending").map((d) => d.text), ["n50", "n40", "n30", "n20", "n10", "n0"], "open ones stay however old");
  assert.ok(!list.some((d) => d.text === "n1"), "the oldest decided fall off");
  const p = q.publicDraft(drafts[0]);
  p.telegram.messageId = 99;
  assert.equal(drafts[0].telegram.messageId, null, "a copy");
});

test("prune: decided drafts go after 7 days, open ones stay", () => {
  const drafts = [];
  const sent = q.addDraft(drafts, { chat: "Begüm", text: "s" }, { ...ALLOW, now: NOW - 9 * 24 * HOUR }).draft;
  q.markSent(sent, "w", NOW - 6 * 24 * HOUR);
  const gone = q.addDraft(drafts, { chat: "Nobody", text: "r" }, { ...ALLOW, now: NOW - 8 * 24 * HOUR }).draft;
  const open = q.addDraft(drafts, { chat: "Begüm", text: "p" }, { ...ALLOW, now: NOW - 8 * 24 * HOUR }).draft;
  assert.equal(q.prune(drafts, NOW), 1);
  assert.deepEqual(drafts, [sent, open]);
  assert.equal(gone.status, "refused");
});

test("the cockpit secret: long enough, compared whole", () => {
  const s = "s3cr3t-".repeat(4);
  assert.equal(q.secretMatches(s, s), true);
  assert.equal(q.secretMatches(s, s + "x"), false);
  assert.equal(q.secretMatches(s, s.slice(0, -1)), false);
  assert.equal(q.secretMatches(s, ""), false);
  assert.equal(q.secretMatches(s, undefined), false);
  assert.equal(q.secretMatches("", ""), false, "unset: the door is shut");
  assert.equal(q.secretMatches("short", "short"), false, "under 16 characters: shut too");
});

test("the file: one line per change, the last one wins, a cut-off line is skipped, mode 600", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-drafts-"));
  try {
    const file = join(dir, "work", "drafts.jsonl");
    const store = q.draftStore(file);
    const d = q.addDraft(store.drafts, { chat: "Begüm", text: "çok satırlı\nmesaj" }, ALLOW).draft;
    store.write(d);
    d.telegram.messageId = 7;
    store.write(d);
    q.decide(store.drafts, d.id, d.key, "approve", "telegram:42", NOW + 1);
    store.write(d);
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 3);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    appendFileSync(file, '{"id":"cut-off', "utf8");
    const logs = [];
    const again = q.loadDrafts(file, (l) => logs.push(l));
    assert.deepEqual(again.drafts, [d]);
    assert.equal(again.lines, 4);
    assert.match(logs[0], /error drafts: 1 line\(s\) in .*drafts\.jsonl didn't read/);
    assert.deepEqual(q.loadDrafts(join(dir, "none.jsonl")), { drafts: [], lines: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the file: past the line limit it's rewritten with one line per kept draft", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-drafts-"));
  try {
    const file = join(dir, "drafts.jsonl");
    const store = q.draftStore(file, { compactAt: 10, now: () => NOW });
    const old = q.addDraft(store.drafts, { chat: "Nobody", text: "old" }, { ...ALLOW, now: NOW - 30 * 24 * HOUR }).draft;
    store.write(old);
    const d = q.addDraft(store.drafts, { chat: "Begüm", text: "x" }, ALLOW).draft;
    for (let i = 0; i < 9; i++) { d.telegram.messageId = i; store.write(d); }
    assert.equal(store.lines(), 10);
    d.telegram.messageId = 99;
    store.write(d);
    assert.equal(store.lines(), 1);
    const lines = readFileSync(file, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]).telegram.messageId, 99);
    assert.deepEqual(store.drafts, [d], "the month-old refusal was pruned");
    writeFileSync(file, "not json\n");
    assert.deepEqual(q.loadDrafts(file).drafts, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sameText: what the composer and WhatsApp give back, against the draft", () => {
  assert.equal(q.sameText("Merhaba  Elif,\r\nyarın 14:00 ", "Merhaba Elif,\nyarın 14:00"), true);
  assert.equal(q.sameText("a b", "a b"), true);
  assert.equal(q.sameText("line one \nline two", "line one\nline two"), true);
  assert.equal(q.sameText("a\n\nb", "a\nb"), false, "an empty line counts");
  assert.equal(q.sameText("abc", "abd"), false);
});

test("sentMatches: the sent row as WhatsApp Web draws it", () => {
  assert.equal(q.sentMatches("Merhaba Elif", "Merhaba Elif"), true);
  assert.equal(q.sentMatches("Toplantı saat 3'te, lütfen geç kalmayın", "Toplantı *saat 3'te*, _lütfen_ geç kalmayın"), true, "formatting drawn, marks gone");
  const long = `${"Uzun bir mesaj. ".repeat(60)}Son.`;
  assert.equal(q.sentMatches(`${long.slice(0, 700)}… Read more`, long), true, "a long message shows its start");
  assert.equal(q.sentMatches("Uzun bir mesaj.…", long), false, "a start that short could be anything");
  assert.equal(q.sentMatches("Yapılacaklar:\n\nTeklifi gönder\nTarihi sor", "Yapılacaklar:\n\n1. Teklifi gönder\n2. *Tarihi* sor"), true, "a list is drawn without its numbers");
  assert.equal(q.sentMatches("Merhaba", "Merhaba Elif"), false);
  assert.equal(q.sentMatches("", "x"), false);
});

test("sentReplyMatches: a quoted reply's row carries the quote first", () => {
  assert.equal(q.sentReplyMatches("(reply to: Murat Voice message 0:42) Transkript burada", "Transkript burada"), true);
  assert.equal(q.sentReplyMatches("(reply to: Elif (ES) said: ok (fine)) Yarın 10'da", "Yarın 10'da"), true, "brackets inside the quote");
  assert.equal(q.sentReplyMatches("Re voice note (1:04)\nYarın", q.replyText({ text: "Yarın" }, 64)), true, "the plain fallback, too: WhatsApp shows bold without its marks");
  assert.equal(q.sentReplyMatches("(reply to: x) Başka bir şey", "Yarın"), false);
  assert.equal(q.sentReplyMatches("(reply to: x) ", "x"), false);
});

test("Mana's answer to an @mana: approved at once (by auto:mana), only to a watched chat, always starting \"Mana: \"", () => {
  const drafts = [];
  const r = q.addManaAnswer(drafts, { chat: "Automation Check", text: "Mana: 40 EUR a month.", answers: "false_120363@g.us_3EB0AA" }, ALLOW);
  assert.equal(r.code, 201);
  const d = r.draft;
  assert.deepEqual([d.status, d.by, d.from, d.auto, d.mana, d.answers, d.decidedAt, d.direct], ["approved", "auto:mana", "mana", true, true, "false_120363@g.us_3EB0AA", NOW, false]);
  assert.deepEqual(q.normalizeDraft(JSON.parse(JSON.stringify(d))), d, "mana and answers survive the file");
  assert.equal(q.addManaAnswer(drafts, { chat: "Begüm", text: "Mana: hi" }, ALLOW).code, 403, "sendTo alone isn't a watched chat");
  assert.equal(q.addManaAnswer(drafts, { chat: "Automation Check", text: "40 EUR" }, ALLOW).code, 400, "never without its Mana: start");
  assert.equal(q.addManaAnswer(drafts, { chat: "Automation Check", text: "Mana: " }, ALLOW).code, 400);
  assert.equal(drafts.length, 1, "a refusal keeps nothing");
  assert.equal(q.addManaAnswer([], { chat: "Ops Group", text: "Mana: ok", answers: "has space" }, ALLOW).draft.answers, undefined, "answers must be a message id");
});

test("an answer made with his memory carries his number, and keeps it in the file", () => {
  const own = { ...ALLOW, own: true };
  const d = q.addManaAnswer([], { chat: "Ops Group", text: "Milk is on the list.", answers: "m1", owner: "+353 87 000 0001" }, own).draft;
  assert.equal(d.owner, "+353870000001");
  assert.deepEqual(q.normalizeDraft(JSON.parse(JSON.stringify(d))), d);
  assert.equal(q.addManaAnswer([], { chat: "Ops Group", text: "Hello.", answers: "m1" }, own).draft.owner, undefined);
  for (const owner of ["", "Alex", true]) assert.equal(q.addManaAnswer([], { chat: "Ops Group", text: "Milk.", owner }, own).code, 400, "never queued as anyone's");
});

test("a draft answer to a question to Alex waits for him: pending, never auto, sent only once he approves", () => {
  const drafts = [];
  const r = q.addAnswerDraft(drafts, { chat: "Ops Group", text: "Evet, yarın açıyoruz.", answers: "m1" }, ALLOW);
  assert.equal(r.code, 201);
  const d = r.draft;
  assert.deepEqual([d.status, d.by, d.from, d.auto, d.mana, d.answers, d.decidedAt], ["pending", null, "mana", false, undefined, "m1", null]);
  assert.deepEqual(q.normalizeDraft(JSON.parse(JSON.stringify(d))), d);
  assert.equal(q.addAnswerDraft(drafts, { chat: "Begüm", text: "x" }, ALLOW).code, 403);
  assert.deepEqual(q.expire(drafts, NOW + 25 * HOUR).map((x) => x.status), ["expired"], "left alone, it expires unsent");
  const e = q.addAnswerDraft([], { chat: "Ops Group", text: "ok", answers: "m1" }, ALLOW).draft;
  assert.equal(q.decide([e], e.id, "", "approve", "auto:mana", NOW).code, 403, "nothing approves it without the key or Alex's door");
});

test("answeredByOwner: a waiting answer draft is needless once he wrote in the chat himself after the message it answers", () => {
  const draft = (id, extra = {}) => ({ id, chat: "Ops Group", status: "pending", answers: "m2", createdAt: NOW, ...extra });
  const msgs = [{ id: "m1", ts: NOW - 5000, out: true }, { id: "m2", ts: NOW - 3000 }, { id: "m3", ts: NOW + 4000, out: true }];
  const drafts = [draft("a"), draft("mana", { mana: true }), draft("agent", { answers: undefined }), draft("sent", { status: "sent" }),
    draft("elsewhere", { chat: "Begüm" }), draft("gone", { answers: "m0" }), draft("later", { answers: "m0", createdAt: NOW + 9000 })];
  const ids = (own) => q.answeredByOwner(drafts, "Ops Group", msgs, new Set(own)).map((d) => d.id);
  assert.deepEqual(ids(["m1", "m3"]), ["a", "gone"], "his message after the question, or after the draft when the question is gone");
  assert.deepEqual(ids(["m1"]), [], "what he wrote before the question answers nothing");
  assert.deepEqual(ids([]), [], "a message Mana sent for someone isn't his");
  assert.equal(drafts[0].status, "pending", "nothing is changed here");
});
