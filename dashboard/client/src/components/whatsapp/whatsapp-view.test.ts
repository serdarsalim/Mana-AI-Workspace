import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Typing, back, backToChat, chatSelected, chatSettings, filedLines, messageMenu, noteInChat, messagesShown, notSent, openAdd, openSettings, pickChat, placeOf,
  pickWatcher, rebase, removed, renamed, repeatsNote, repliesLine, sharedNames, startView, toggleSettings, voiceLine, voiceView, watcherSelected, withReply, type View,
} from "./whatsapp-view";

const inChat = (name: string): View => pickChat(startView(""), name);

test("a fresh page opens the chat open last in this tab, else the list", () => {
  assert.deepEqual(startView("Atlas"), { mode: "chat", chat: "Atlas", watcher: false, detail: true, from: "list" });
  const none = startView("");
  assert.equal(none.mode, "chat");
  assert.equal(none.detail, false);
});

test("the Settings button opens Settings on the Watcher, and on a phone the list shows first", () => {
  const v = toggleSettings(inChat("Atlas"));
  assert.equal(v.mode, "settings");
  assert.equal(watcherSelected(v), true);
  assert.equal(chatSelected(v, "Atlas"), false);
  assert.equal(v.detail, false);
  assert.equal(v.chat, "Atlas", "the last chat open is kept for Back to chat");
});

test("in Settings a chat's row shows its settings, send-only chats too, and Back to chat its messages", () => {
  const v = pickChat(toggleSettings(inChat("Atlas")), "Kerem");
  assert.equal(v.mode, "settings");
  assert.equal(chatSelected(v, "Kerem"), true);
  assert.equal(watcherSelected(v), false);
  assert.equal(v.detail, true);
  const out = backToChat(v);
  assert.equal(out.mode, "chat");
  assert.equal(out.chat, "Kerem");
  assert.equal(messagesShown(out, "Kerem"), true);
});

test("from the Watcher, Back to chat and the Settings button return to the last chat open", () => {
  const v = pickWatcher(pickChat(toggleSettings(inChat("Atlas")), "Kerem"));
  assert.equal(watcherSelected(v), true);
  for (const out of [backToChat(v), toggleSettings(v)]) {
    assert.equal(out.mode, "chat");
    assert.equal(out.chat, "Kerem");
    assert.equal(out.detail, true);
  }
});

test("with no chat open yet, leaving Settings shows the list", () => {
  const out = toggleSettings(toggleSettings(startView("")));
  assert.equal(out.mode, "chat");
  assert.equal(out.chat, "");
  assert.equal(out.detail, false);
});

test("the chat's name in its header opens its settings, and a phone's back returns to its messages", () => {
  const v = chatSettings(inChat("Atlas"));
  assert.equal(v.mode, "settings");
  assert.equal(chatSelected(v, "Atlas"), true);
  assert.equal(v.detail, true);
  const out = back(v);
  assert.equal(out.mode, "chat");
  assert.equal(out.chat, "Atlas");
  assert.equal(out.detail, true);
});

test("a phone's back from an item picked in Settings' list returns to that list, still in Settings", () => {
  const v = pickWatcher(toggleSettings(inChat("Atlas")));
  const out = back(v);
  assert.equal(out.mode, "settings");
  assert.equal(out.detail, false);
  assert.equal(watcherSelected(out), true, "the row stays selected");
  // Picked from the list after opening from the header: back goes to the list now.
  const fromList = back(pickChat(chatSettings(inChat("Atlas")), "Kerem"));
  assert.equal(fromList.mode, "settings");
  assert.equal(fromList.detail, false);
});

test("a phone's back from a chat's messages shows the list and keeps the chat selected", () => {
  const out = back(inChat("Atlas"));
  assert.equal(out.mode, "chat");
  assert.equal(out.detail, false);
  assert.equal(chatSelected(out, "Atlas"), true);
  assert.equal(messagesShown(out, "Atlas"), false, "its unread count shows again in the list");
});

test("Add chat opens from the chat list; Back to chat leaves it, and a phone's back shows the list", () => {
  const v = openAdd(inChat("Atlas"));
  assert.equal(v.mode, "add");
  assert.equal(chatSelected(v, "Atlas"), false);
  assert.equal(watcherSelected(v), false);
  assert.equal(backToChat(v).chat, "Atlas");
  assert.equal(backToChat(v).mode, "chat");
  const phone = back(v);
  assert.equal(phone.mode, "chat");
  assert.equal(phone.detail, false);
  // A row picked from Add chat opens its messages, and the Settings button opens Settings.
  assert.equal(pickChat(v, "Kerem").mode, "chat");
  assert.equal(toggleSettings(v).mode, "settings");
});

test("a chat just added, or found already in Mana, opens its settings", () => {
  const v = openSettings(openAdd(inChat("Atlas")), "Ahmet");
  assert.equal(v.mode, "settings");
  assert.equal(chatSelected(v, "Ahmet"), true);
  assert.equal(v.detail, true);
  assert.equal(back(v).detail, false, "a phone's back shows Settings' list");
});

test("taking the selected chat out of Mana leaves nothing open; another chat's removal changes nothing", () => {
  const v = chatSettings(inChat("Atlas"));
  assert.deepEqual(removed(v, "Kerem"), v);
  const out = removed(v, "Atlas");
  assert.equal(out.mode, "chat");
  assert.equal(out.chat, "");
  assert.equal(out.detail, false);
  // With the Watcher selected, Settings stays on it.
  const w = removed(pickWatcher(v), "Atlas");
  assert.equal(watcherSelected(w), true);
  assert.equal(w.chat, "");
});

test("a rename in Mana moves the selection with the chat", () => {
  const v = chatSettings(inChat("Atlas"));
  assert.equal(renamed(v, "Atlas", "Atlas team").chat, "Atlas team");
  assert.deepEqual(renamed(v, "Kerem", "Kerem A"), v);
});

test("only the selected chat in chat mode counts as on screen", () => {
  const v = inChat("Atlas");
  assert.equal(messagesShown(v, "Atlas"), true);
  assert.equal(messagesShown(v, "Kerem"), false);
  assert.equal(messagesShown(chatSettings(v), "Atlas"), false);
});

test("rebase keeps what the watcher learned meanwhile and lays my changes over it", () => {
  type Entry = { name: string; project?: string; context?: string; language?: string; jid?: string };
  const base: Entry = { name: "Ahmet", project: "Acme", context: "old" };
  const mine: Entry = { name: "Ahmet", context: "new", language: "Turkish" }; // project cleared, context changed, language added
  const fresh: Entry = { name: "Ahmet", project: "Acme", context: "old", jid: "905321234567@c.us" };
  assert.deepEqual(rebase(base, mine, fresh), { name: "Ahmet", context: "new", jid: "905321234567@c.us", language: "Turkish" });
  // Untouched, the newer copy wins whole.
  assert.deepEqual(rebase(base, { ...base }, fresh), fresh);
  // A key I changed wins over what came meanwhile.
  assert.deepEqual(rebase({ name: "A", title: "x" }, { name: "A", title: "y" }, { name: "A", title: "z" }), { name: "A", title: "y" });
  // No base (a new entry): mine over the fresh copy.
  assert.deepEqual(rebase(null, { name: "A", jid: "1@g.us" }, { name: "A" }), { name: "A", jid: "1@g.us" });
});

test("a knowledge base being typed in keeps what's typed when the status refreshes, and leaving it saves that", () => {
  // A test chat's knowledge base (2026-12-09): each edit came back a few seconds in, because the status every
  // 5 s drew the pane again with the saved text; leaving the box then found nothing to save.
  const saved = "Test chat: Alex is the contact.\n\nLanguage: Turkish or English\n\nBusiness codes: AC = Acme; GX = Globex";
  const edits: Array<[string, string]> = [
    ["a line deleted", "Test chat: Alex is the contact.\n\nLanguage: Turkish or English"],
    ["words edited", saved.replace("Turkish or English", "English")],
    ["everything deleted", ""],
  ];
  for (const [what, typed] of edits) {
    const t = new Typing();
    assert.equal(t.shown("context", saved), saved, `${what}: the box starts with the saved text`);
    t.input("context", typed);
    assert.equal(t.shown("context", saved), typed, `${what}: the status refreshed and the pane was drawn again: still what he typed`);
    assert.equal(t.shown("context", `${saved} `), typed, `${what}: a newer copy of the chats came meanwhile: still what he typed`);
    assert.equal(t.leave("context", typed, saved), typed, `${what}: leaving the box saves what he typed`);
    assert.equal(t.shown("context", typed), typed, `${what}: then the box shows it as saved`);
    // The save lays it over the entry as it is now: what the watcher learned meanwhile stays, and an emptied box
    // goes out empty (the cockpit drops the key).
    const base = { name: "Alex Test", project: "Private", context: saved };
    assert.deepEqual(rebase(base, { ...base, context: typed }, { ...base, jid: "6590000000@c.us" }),
      { name: "Alex Test", project: "Private", context: typed, jid: "6590000000@c.us" }, what);
  }
});

test("a text field left as it was saves nothing, and Escape or another chat drops what's typed", () => {
  const t = new Typing();
  t.input("project", "Privat");
  t.input("project", "Private");
  assert.equal(t.shown("project", "Test"), "Private", "the Project field keeps its typing through a refresh too");
  assert.equal(t.leave("project", "Test", "Test"), null, "typed back to the saved text: nothing to save");
  assert.equal(t.shown("project", "Test"), "Test");
  t.input("project", "Work");
  t.input("context", "New words.");
  t.drop("project");
  assert.equal(t.shown("project", "Test"), "Test", "Escape: the saved text is back");
  assert.equal(t.shown("context", "Old words."), "New words.", "the other field keeps its own typing");
  t.drop();
  assert.equal(t.shown("context", "Old words."), "Old words.", "another chat's settings: nothing typed carries over");
});

test("search results that share a name are named once, with their count", () => {
  assert.deepEqual(sharedNames([{ name: "Ahmet" }, { name: "Atlas" }, { name: "Ahmet" }, { name: "Ahmet Kaya" }]), [{ name: "Ahmet", count: 2 }]);
  assert.deepEqual(sharedNames([{ name: "Ahmet" }]), []);
});

test("a voice note with a summary shows it, and the transcript folds under Transcript", () => {
  const v = { transcript: " Hi all, it's Marcus. The stock thing happened again. ", summary: " Sold-out tables stayed on sale. " };
  assert.deepEqual(voiceView(v, false), {
    summary: "Sold-out tables stayed on sale.", transcript: "Hi all, it's Marcus. The stock thing happened again.", shows: "folded", toggle: "Transcript",
  });
  const open = voiceView(v, true);
  assert.equal(open.shows, "whole");
  assert.equal(open.toggle, "Transcript", "one button opens and closes it: its aria-expanded says which");
  assert.equal(open.summary, "Sold-out tables stayed on sale.", "the summary stays while the transcript is open");
});

test("a voice note without a summary shows its transcript cut to two lines, with Show more", () => {
  const v = { transcript: "Can we move Thursday's pickup to two?" };
  assert.deepEqual(voiceView(v, false), { summary: "", transcript: "Can we move Thursday's pickup to two?", shows: "cut", toggle: "Show more" });
  assert.deepEqual(voiceView(v, true), { summary: "", transcript: "Can we move Thursday's pickup to two?", shows: "whole", toggle: "Show less" });
  // A summary of spaces is none.
  assert.equal(voiceView({ ...v, summary: "  " }, false).toggle, "Show more");
});

test("a voice note with no transcript yet has nothing to open", () => {
  assert.deepEqual(voiceView({}, false), { summary: "", transcript: "", shows: "folded", toggle: "" });
  assert.equal(voiceView({ transcript: "  " }, true).toggle, "");
});

test("a transcript on its way into the chat doesn't repeat the note above it", () => {
  const notes = [{ id: "v1", voice: { transcript: "Thursday works." } }, { id: "v2", voice: {} }, { id: "m1" }];
  assert.equal(repeatsNote({ kind: "transcript", replyTo: "v1" }, notes), true);
  assert.equal(repeatsNote({ kind: "transcript", replyTo: "v2" }, notes), false, "the note has no text yet");
  assert.equal(repeatsNote({ kind: "transcript", replyTo: "gone" }, notes), false, "the note isn't on the page");
  assert.equal(repeatsNote({ kind: "summary", replyTo: "v1" }, notes), false, "a summary is another text");
  assert.equal(repeatsNote({ replyTo: "v1" }, notes), false, "his own answer to the note");
});

test("a voice note's transcript is in the chat once it's sent, or on its way there", () => {
  const note = { id: "v1", ts: 100, voice: { transcript: "Thursday works, *see you* at two." } };
  const draft = { kind: "transcript", replyTo: "v1", status: "approved" };
  const said = { ts: 160, text: "Thursday works, see you at two.", posted: true };
  assert.equal(noteInChat(note, { messages: [], drafts: [] }), false);
  for (const status of ["pending", "approved", "sent"]) assert.equal(noteInChat(note, { messages: [], drafts: [{ ...draft, status }] }), true, status);
  for (const status of ["failed", "refused", "expired", "rejected"]) assert.equal(noteInChat(note, { messages: [], drafts: [{ ...draft, status }] }), false, `${status}: he can send it again`);
  assert.equal(noteInChat(note, { messages: [], drafts: [{ ...draft, replyTo: "v2" }, { ...draft, kind: "summary" }] }), false, "another note's, or its summary");
  assert.equal(noteInChat(note, { messages: [said], drafts: [] }), true, "read back from the chat");
  assert.equal(noteInChat(note, { messages: [{ ...said, posted: undefined }], drafts: [] }), false, "somebody's own words");
  assert.equal(noteInChat(note, { messages: [{ ...said, ts: 40 }], drafts: [] }), false, "an earlier note that said the same");
  assert.equal(noteInChat({ id: "v3", ts: 100, voice: {} }, { messages: [said], drafts: [] }), false, "a note without a transcript");
});

test("a message that never went out is left out of the chat: failed, refused, expired or skipped", () => {
  // A test chat, 2026-12-09: each Send transcript to chat that failed stood in the chat as a grey bubble.
  for (const status of ["failed", "refused", "expired", "rejected"]) assert.equal(notSent({ status }), true, status);
  // Sent, on its way, or waiting for his yes: it shows.
  for (const status of ["sent", "approved", "pending"]) assert.equal(notSent({ status }), false, status);
});

test("a voice note's menu sends its summary or its transcript to the chat, and copies the transcript", () => {
  const voice = { status: "done", transcript: " Thursday's pickup clashes with the stock count. ", summary: "Move Thursday's pickup to 2pm." };
  assert.deepEqual(messageMenu({ text: "", voice }), [
    { action: "summary", label: "Send summary to chat" },
    { action: "transcript", label: "Send transcript to chat" },
    { action: "copy", label: "Copy transcript", text: "Thursday's pickup clashes with the stock count." },
  ]);
  // Without a summary (Summary off, too short, or none could be made), the summary isn't offered.
  assert.deepEqual(messageMenu({ voice: { ...voice, summary: " " } }).map((i) => i.label), ["Send transcript to chat", "Copy transcript"]);
});

test("a voice note still transcribing, or never transcribed, has no menu", () => {
  for (const status of ["pending", "failed", "skipped"]) assert.deepEqual(messageMenu({ voice: { status } }), [], status);
  assert.deepEqual(messageMenu({ voice: { status: "done", transcript: "  " } }), [], "a transcript of spaces is none");
});

test("a voice note showing only its summary can send the summary without exposing transcript actions", () => {
  const voice = { status: "done", summary: "Move pickup to 2pm." };
  assert.equal(voiceView(voice, false).summary, voice.summary);
  assert.equal(voiceView(voice, false).toggle, "");
  assert.deepEqual(messageMenu({ voice }), [{ action: "summary", label: "Send summary to chat" }]);
});

test("a text's menu copies it, a message that's only a link copies the link, and an empty one has no menu", () => {
  assert.deepEqual(messageMenu({ text: "What time is Friday's call?" }), [{ action: "copy", label: "Copy", text: "What time is Friday's call?" }]);
  assert.deepEqual(messageMenu({ text: "", links: ["https://example.com/a"] }), [{ action: "copy", label: "Copy", text: "https://example.com/a" }]);
  assert.deepEqual(messageMenu({ text: "  " }), []);
  // A message the watcher has can be answered: Reply leads its menu, also on a picture or a note with no text yet.
  assert.deepEqual(messageMenu({ id: "m1", text: "Hi" }).map((i) => i.label), ["Reply", "Copy"]);
  assert.deepEqual(messageMenu({ id: "m2", text: "" }), [{ action: "reply", label: "Reply" }]);
  assert.deepEqual(messageMenu({ id: "m3", voice: { status: "pending" } }).map((i) => i.label), ["Reply"]);
  // File as issue comes last, where the page allows it and the message has words to file.
  assert.deepEqual(messageMenu({ id: "m1", text: "Hi" }, { raise: true }).map((i) => i.label), ["Reply", "Copy", "File as issue"]);
  assert.deepEqual(messageMenu({ id: "m2", text: "" }, { raise: true }).map((i) => i.label), ["Reply"]);
  assert.deepEqual(messageMenu({ text: "a draft" }, { raise: true }).map((i) => i.label), ["Copy"]);
  // Ask Mana sits before it, where his assistant is on the page, on the same messages.
  assert.deepEqual(messageMenu({ id: "m1", text: "Hi" }, { raise: true, ask: true }).map((i) => i.label), ["Reply", "Copy", "Ask Mana", "File as issue"]);
  assert.deepEqual(messageMenu({ id: "m2", text: "" }, { ask: true }).map((i) => i.label), ["Reply"]);
});

test("Replies says what the picked one does, and whose account answers", () => {
  assert.equal(repliesLine("off", "owner", true), "Mana stays quiet unless you call it.");
  assert.equal(repliesLine("suggest", "owner", false), "When someone calls Mana, it writes an answer and you send it.");
  assert.equal(repliesLine("live", "owner", true), "Mana answers by itself when someone talks to it.");
  for (const r of ["off", "suggest", "live"] as const) assert.match(repliesLine(r, "shared", true), /its own account/, r);
  assert.equal(repliesLine("off", "mana", true), "Mana doesn't read this chat.");
  assert.notEqual(repliesLine("live", "mana", true), repliesLine("live", "mana", false), "alone with Mana, everything written there is for it");
});

test("Voice notes as text says who reads it, and whose account posts it", () => {
  for (const mana of [true, false]) assert.equal(voiceLine("me", mana), "You read them here. Nothing goes into the chat until you send it.");
  assert.equal(voiceLine("everyone", false), "The text also goes into the chat, as a reply to the voice note.");
  assert.equal(voiceLine("everyone", true), "Mana posts the text in the chat, from its own account, as a reply to the voice note.");
});

test("a batch's block says which sheet each issue went to, new ones first, and what it was already answered as", () => {
  const sheets = [{ id: "a", name: "Quote portal backlog", gid: "13" }, { id: "b", name: "Bookings backlog", gid: null }];
  const row = (no: number, sheet: string, more = {}) => ({ no, row: no + 1, sheet, ...more });
  const { lines, unsure } = filedLines([
    row(12, "a", { updated: true }), row(31, "a"), row(7, "b"), row(33, "a"), row(32, "a", { known: true }), { no: null, row: null },
  ], sheets);
  assert.equal(unsure.length, 1);
  assert.deepEqual(lines.map((l) => [l.sheet?.name, l.parts.map((p) => [p.what, p.issues.map((i) => i.no)])]), [
    ["Quote portal backlog", [["filed", [31, 33]], ["updated", [12]], ["known", [32]]]],
    ["Bookings backlog", [["filed", [7]]]],
  ]);
});

test("a batch filed before its record named the sheet still says its numbers, without a sheet", () => {
  assert.deepEqual(filedLines([{ no: 21, row: 22 }, { no: null, row: 23 }]), {
    lines: [{ sheet: null, parts: [{ what: "filed", issues: [{ no: 21, row: 22 }, { no: null, row: 23 }] }] }], unsure: [],
  });
  assert.deepEqual(filedLines([{ no: 4, row: null, sheet: "gone" }], []).lines[0]!.sheet, null, "a sheet the record doesn't name has no link");
});

test("a batch's issues with no sheet to go to are Mana's own notes, and the ones it asked about are nowhere", () => {
  const { lines, unsure } = filedLines([
    { no: 31, row: 32, sheet: "a" }, { no: 3, row: null }, { no: null, row: null, asked: true, i: 2, problem: "The export stops" }, { no: 4, updated: true },
  ], [{ id: "a", name: "Quote portal backlog", gid: "13" }]);
  assert.deepEqual(unsure.map((u) => [u.i, u.problem]), [[2, "The export stops"]]);
  assert.deepEqual(lines.map((l) => l.parts.map((p) => [p.what, p.issues.map((i) => i.no)])), [[["filed", [31]]], [["noted", [3, 4]]]]);
});

test("where an issue goes: a project, a sheet or nowhere", () => {
  assert.deepEqual([placeOf("app:7"), placeOf("sheet:1Ql_x-9"), placeOf("none")], [{ app: "7" }, { sheet: "1Ql_x-9" }, null]);
});

test("Use fills an empty box, goes after what's typed, and never in twice", () => {
  const reply = "Each consultant can set that themselves. I'll show you tomorrow.";
  assert.equal(withReply("  ", `${reply}\n`), reply);
  const both = withReply("Hi Maya, ", reply);
  assert.equal(both, `Hi Maya,\n\n${reply}`);
  assert.equal(withReply(both, reply), both);
});
