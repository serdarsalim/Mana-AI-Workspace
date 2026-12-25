// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  KEEP_MS, chatHash, cleanLinks, nameOnce, noteFiles, oneLine, plainTitle, readActions, renameActionNote, routeWhatsappActions, secretMatches, taskTitle, writeActions,
  type ActionsDeps, type AssistantReply, type AssistantRequest, type BriefRequest, type RoomReply, type RoomRequest,
} from "./whatsapp-actions";
import { pageHash } from "./notification-kinds";
// @ts-ignore: the watcher's own, plain JS without types
import { pictureOf } from "../../../tools/whatsapp/lib/attachments.mjs";
import type { NotificationAction } from "../types";

const SECRET = "s3cret-s3cret-s3cret-42";
const NOW = Date.parse("2026-12-09T10:00:00+08:00");
const ROOT = mkdtempSync(join(tmpdir(), "wa-actions-"));
process.on("exit", () => rmSync(ROOT, { recursive: true, force: true }));
let homes = 0;

/** A watcher folder with its env file, and a Notes folder beside it. */
function world() {
  const home = join(ROOT, `home-${++homes}`);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "env"), `WA_COCKPIT_SECRET=${SECRET}\n`);
  const notes = join(home, "Notes");
  const tasks: Array<{ id: number; title: string; words: string }> = [];
  const written: string[] = [];
  const files = noteFiles({
    dir: () => notes,
    // As the cockpit names a new note: its title's slug, the first free one.
    name: async (dir, title) => {
      const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      for (let i = 1; ; i++) { const n = i === 1 ? `${base}.md` : `${base}-${i}.md`; if (!existsSync(join(dir, n))) return n; }
    },
    written: (name) => written.push(name),
  });
  // As db.ts notify and retireNotifications keep cards: a key used once is never used again.
  const cards: Array<{ id: number; live: boolean; dedupKey: string; title: string; body: string | null; action: NotificationAction }> = [];
  const deps: Omit<ActionsDeps, "sendJson"> = {
    home, fromHere: true, env: {}, now: () => NOW,
    addTask: (title, words) => { const id = 100 + tasks.length; tasks.push({ id, title, words }); return id; },
    createNote: files.createNote, appendNote: files.appendNote,
    notify: (card) => {
      if (cards.some((c) => c.dedupKey === card.dedupKey)) return 0;
      cards.push({ id: cards.length + 1, live: true, ...card });
      return cards.length;
    },
    clear: (prefix) => {
      let n = 0;
      for (const c of cards) if (c.live && c.dedupKey.startsWith(prefix)) { c.live = false; n++; }
      return n;
    },
    assistant: async () => { throw new Error("only his own chat with Mana asks this"); },
  };
  return { home, notes, tasks, written, deps, files, cards };
}

async function call(w: ReturnType<typeof world>, path: string, body: unknown, o: { headers?: Record<string, string>; method?: string; fromHere?: boolean } = {}) {
  let status = 0;
  let json: any;
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const req = Object.assign(Readable.from([Buffer.from(raw)]), { method: o.method ?? "POST", headers: o.headers ?? { "x-mana-secret": SECRET } });
  await routeWhatsappActions(req as never, { setHeader: () => {} } as never, new URL(`http://127.0.0.1${path}`), {
    ...w.deps, fromHere: o.fromHere ?? true, sendJson: (_r, c, obj) => { status = c; json = obj; },
  });
  return { status, json };
}

const TASK = "/api/whatsapp/actions/task";
const NOTE = "/api/whatsapp/actions/note";
const NOTIFY = "/api/whatsapp/actions/notify";
const CLEAR = "/api/whatsapp/actions/clear";
const ASSISTANT = "/api/whatsapp/actions/assistant";
const BRIEF = "/api/whatsapp/actions/brief";
const ROOM = "/api/whatsapp/actions/room";

test("only the watcher: this machine, no door's login, the secret", async () => {
  const w = world();
  const body = { key: "Ops#14", title: "Fix the emails" };
  assert.equal((await call(w, TASK, body, { headers: {} })).status, 403, "no secret");
  assert.equal((await call(w, TASK, body, { headers: { "x-mana-secret": "wrong-wrong-wrong-wrong" } })).status, 403);
  assert.equal((await call(w, TASK, body, { fromHere: false })).status, 403, "from another machine");
  assert.equal((await call(w, TASK, body, { headers: { "x-mana-secret": SECRET, "tailscale-user-login": "slm@example.com" } })).status, 403, "a signed-in browser");
  assert.equal((await call(w, TASK, body, { method: "GET" })).status, 405);
  assert.equal((await call(w, "/api/whatsapp/actions/other", body)).status, 404);
  assert.deepEqual(w.tasks, [], "nothing added on a refused call");
  const batch = { key: "Alex#m1", messages: [{ id: "m1", at: NOW, text: "what's on today?" }] };
  w.deps.assistant = async () => assert.fail("his assistant answered somebody who isn't the watcher");
  assert.equal((await call(w, ASSISTANT, batch, { headers: {} })).status, 403, "his assistant is behind the same door");
  assert.equal((await call(w, ASSISTANT, batch, { fromHere: false })).status, 403);
  assert.equal((await call(w, ASSISTANT, batch, { headers: { "x-mana-secret": SECRET, "tailscale-user-login": "slm@example.com" } })).status, 403, "for the owner's own browser too");
  // A short secret opens nothing, even when it matches.
  writeFileSync(join(w.home, "env"), "WA_COCKPIT_SECRET=short\n");
  assert.equal((await call(w, TASK, body, { headers: { "x-mana-secret": "short" } })).status, 403);
  assert.equal(secretMatches("", ""), false);
});

test("a card in Notifications: one per failure, its button opens the chat, cleared when it's over", async () => {
  const w = world();
  const failed = { key: "send:lusV10TK", title: "Couldn't send to Alex Singapore: another chat was open in WhatsApp.", body: "Bugün\ngelmiyorum,   yarın konuşalım.", chat: "Alex Singapore 🇸🇬" };
  assert.equal((await call(w, NOTIFY, failed, { headers: {} })).status, 403, "only the watcher");
  assert.equal((await call(w, NOTIFY, failed, { fromHere: false })).status, 403);
  assert.equal(w.cards.length, 0, "nothing posted on a refused call");
  const first = await call(w, NOTIFY, failed);
  assert.deepEqual([first.status, first.json], [200, { ok: true, id: 1, added: true }]);
  assert.deepEqual(w.cards[0], {
    id: 1, live: true, dedupKey: "whatsapp:send:lusV10TK", title: failed.title, body: "Bugün gelmiyorum, yarın konuşalım.",
    action: { type: "mode", mode: "whatsapp", hash: "#/app/whatsapp?chat=Alex%20Singapore%20%F0%9F%87%B8%F0%9F%87%AC", label: "Open the chat" },
  });
  assert.ok(pageHash("whatsapp", chatHash("Ops (team) & co?=")), "any chat's address is a place in the WhatsApp page");
  // The same failure again, or a retry after a lost answer: no second card.
  assert.deepEqual((await call(w, NOTIFY, { ...failed, title: "Couldn't send, again." })).json, { ok: true, id: 0, added: false });
  assert.equal(w.cards.length, 1);
  // No chat: the WhatsApp page's Dashboard, where Restart is.
  await call(w, NOTIFY, { key: "stopped:1765262280000", title: "WhatsApp stopped reading at 14:38. Restart it in Mana." });
  assert.deepEqual(w.cards[1]!.action, { type: "mode", mode: "whatsapp", hash: "#/app/whatsapp?view=dashboard", label: "Open WhatsApp" });
  assert.equal(w.cards[1]!.body, null);
  assert.equal((await call(w, NOTIFY, { key: "x", title: " \n " })).status, 400, "no words");
  assert.equal((await call(w, NOTIFY, { key: "x", title: "t", chat: "a\nb" })).status, 400);
  assert.equal((await call(w, NOTIFY, { key: "x\ny", title: "t" })).status, 400);
  assert.equal(oneLine(`${"word ".repeat(60)}end`, 200).length, 200);
  // Over: its live cards go, and only those.
  assert.deepEqual((await call(w, CLEAR, { key: "stopped:" })).json, { ok: true, cleared: 1 });
  assert.deepEqual(w.cards.map((c) => c.live), [true, false]);
  assert.deepEqual((await call(w, CLEAR, { key: "stopped:" })).json, { ok: true, cleared: 0 });
  assert.equal((await call(w, CLEAR, { key: "" })).status, 400, "never all of them");
});

test("a task: one per issue, ever, with its links after the words", async () => {
  const w = world();
  const links = [
    { label: "Ops", url: "https://app.example.com/#/app/whatsapp?chat=Ops%20(team)" },
    { label: "No 14", url: "https://docs.google.com/spreadsheets/d/x/edit#gid=1&range=B14:K14" },
    { label: "evil", url: "javascript:alert(1)" },
  ];
  const first = await call(w, TASK, { key: "Ops#14", title: "Fix the [booking](https://evil.example) emails https://x.example/y", links });
  assert.deepEqual([first.status, first.json], [200, { ok: true, id: 100, added: true }]);
  assert.equal(w.tasks[0]!.title, "Fix the booking emails ([Ops](https://app.example.com/#/app/whatsapp?chat=Ops%20%28team%29), [No 14](https://docs.google.com/spreadsheets/d/x/edit#gid=1&range=B14:K14))");
  assert.equal(w.tasks[0]!.words, "Fix the booking emails");
  // An update, or a retry after a lost answer: the same task, nothing new.
  const again = await call(w, TASK, { key: "Ops#14", title: "Fix the emails, again" });
  assert.deepEqual(again.json, { ok: true, id: 100, added: false });
  assert.equal(w.tasks.length, 1);
  assert.deepEqual(readActions(w.home)["Ops#14"], { task: 100, at: NOW });
  assert.equal(statSync(join(w.home, "actions.json")).mode & 0o777, 0o600);
  // Another issue gets its own.
  assert.equal((await call(w, TASK, { key: "Ops#15", title: "Answer Ezgi" })).json.id, 101);
  assert.equal((await call(w, TASK, { key: "Ops#16", title: "  [](https://x.example)  " })).status, 400, "no words left");
  assert.equal((await call(w, TASK, { key: "", title: "x" })).status, 400);
  assert.equal((await call(w, TASK, { key: "a\nb", title: "x" })).status, 400);
  assert.equal((await call(w, TASK, "{torn")).status, 400);
  // Asked for by someone in a chat: their name stands at the end, plain, before the links.
  await call(w, TASK, { key: "Ops#17", title: "Call back (from Alex)", from: "Dana [x](https://evil.example)", links: [links[1]] });
  assert.match(w.tasks.at(-1)!.title, /^Call back from Alex \(from Dana x\) \(\[No 14\]\(https:\/\/docs\.google\.com/);
  assert.equal(w.tasks.at(-1)!.words, "Call back from Alex", "the goal filer reads the task alone");
  // Named once, the name being the link to the chat: where the words have it, else at the end.
  const chat = { label: "Dana Hill", url: "https://app.example.com/#/app/whatsapp?chat=Dana%20Hill" };
  await call(w, TASK, { key: "Ops#18", title: "Write to Dana's team", from: "Dana Hill", links: [chat, links[1]] });
  assert.equal(w.tasks.at(-1)!.title, `Write to [Dana](${chat.url})'s team ([No 14](${links[1]!.url}))`);
  await call(w, TASK, { key: "Ops#19", title: "Fix the date", from: "Dana Hill", links: [chat] });
  assert.equal(w.tasks.at(-1)!.title, `Fix the date (from [Dana Hill](${chat.url}))`);
  assert.equal(nameOnce("Update the Danavan page", "Dana Hill"), "Update the Danavan page (from Dana Hill)", "part of a word is no name");
});

test("a brief: once per issue, with a card; none without a project", async () => {
  const w = world();
  const got: BriefRequest[] = [];
  let sent = 0;
  let project: string | null = "Quote portal";
  w.deps.brief = async (b) => { got.push(b); const to = project; return to ? { to, send: () => ++sent } : null; };
  const body = {
    key: "Ops#20", account: "mana", chat: "Ops", project: "Quote portal", from: "Dana", title: "Copy a\nquote", problem: "They retype it", wants: "x".repeat(5000), questions: "",
    said: [{ at: NOW, sender: "Dana", text: "we retype\neverything" }, { at: NOW, sender: "Dana", text: " " }, "junk"], sheet: { no: 20, name: "Backlog", tab: "Open", link: "https://evil.example/d/1" },
  };
  assert.equal((await call(w, BRIEF, body, { headers: {} })).status, 403);
  assert.deepEqual((await call(w, BRIEF, body)).json, { ok: true, sent: true, added: true, id: 1, to: "Quote portal" });
  assert.equal(got[0]!.title, "Copy a quote");
  assert.equal(got[0]!.wants.length, 4000);
  assert.deepEqual(got[0]!.said, [{ at: NOW, sender: "Dana", text: "we retype\neverything" }]);
  assert.deepEqual(got[0]!.sheet, { no: "20", name: "Backlog", tab: "Open", link: "" }, "only a Google Sheet's link goes along");
  assert.deepEqual(w.cards.map((c) => [c.dedupKey, c.title, c.action.type === "mode" && c.action.hash]), [["whatsapp:brief:Ops#20", "Dana asked for a change in Quote portal: Copy a quote", "#/app/whatsapp?chat=Ops&account=mana"]]);
  assert.ok(pageHash("whatsapp", chatHash("Ops", "mana")), "a chat on Mana's own account is a place in the page too");
  assert.deepEqual((await call(w, BRIEF, body)).json, { ok: true, sent: true, added: false, id: 1 });
  // Asked twice at once: one goes out.
  const both = await Promise.all([call(w, BRIEF, { ...body, key: "Ops#21" }), call(w, BRIEF, { ...body, key: "Ops#21" })]);
  assert.deepEqual(both.map((r) => r.json.added).sort(), [false, true]);
  assert.equal(sent, 2);
  project = null;
  assert.deepEqual((await call(w, BRIEF, { ...body, key: "Ops#22" })).json, { ok: true, sent: false, added: false });
  assert.equal(readActions(w.home)["Ops#22"], undefined);
  assert.equal(w.cards.length, 2);
  for (const bad of [{ title: "" }, { from: "" }, { chat: "" }, { problem: "", wants: "" }, { account: "ben" }]) assert.equal((await call(w, BRIEF, { ...body, key: "Ops#23", ...bad })).status, 400, JSON.stringify(bad));
  w.deps.brief = async () => { throw new Error("database is locked"); };
  assert.equal((await call(w, BRIEF, { ...body, key: "Ops#24" })).status, 500);
});

test("another chat: checked at the door, and an error says whether it may come again", async () => {
  const w = world();
  const rooms: RoomRequest[] = [];
  let reply: RoomReply = { ok: true, answer: "No 14: Status from Open to Done.", did: [{ did: "changed", from: ["m2"], no: "14" }], costUsd: 0.02 };
  w.deps.room = async (r) => { rooms.push(r); return reply; };
  const body = {
    key: "Ops#m2", account: "owner", chat: "Ops", sender: "Dana", sheet: true, project: "Quote portal", instructions: "English.",
    thread: [{ id: "m1", at: NOW - 60_000, sender: "Alex", text: "Morning", mine: true }, { id: "m2", at: NOW, sender: "Dana\n(admin)", text: "@mana done" }], asks: ["m2", "m2"],
  };
  assert.equal((await call(w, ROOM, body, { headers: {} })).status, 403);
  assert.deepEqual(await call(w, ROOM, body), { status: 200, json: reply });
  assert.deepEqual(rooms, [{
    key: "Ops#m2", account: "owner", chat: "Ops", sender: "Dana", sheet: true, project: "Quote portal", instructions: "English.", asks: ["m2"],
    thread: [{ id: "m1", at: NOW - 60_000, sender: "Alex", text: "Morning", mine: true }, { id: "m2", at: NOW, sender: "Dana (admin)", text: "@mana done" }],
  }]);
  reply = { error: "Mana is still busy with an earlier message.", retry: true };
  assert.equal((await call(w, ROOM, body)).status, 503);
  reply = { error: "It took too long.", retry: false, did: [] };
  assert.equal((await call(w, ROOM, body)).status, 409);
  rooms.length = 0;
  const unasked = await call(w, ROOM, { ...body, asks: ["m9"] });
  assert.deepEqual([unasked.status, unasked.json.retry, rooms.length], [400, false, 0], "who asked has to be in the thread");
});

test("a note: written once, an update appended once, a deleted one written again", async () => {
  const w = world();
  const full = "# WhatsApp: Fix the emails (Ops, No 14)\n\n## Reported\nEzgi: emails go twice";
  const made = await call(w, NOTE, { key: "Ops#14", title: "WhatsApp: Fix the emails (Ops, No 14)", full, section: "" });
  assert.deepEqual([made.status, made.json], [200, { ok: true, name: "whatsapp-fix-the-emails-ops-no-14.md", added: true, appended: false }]);
  const file = join(w.notes, "whatsapp-fix-the-emails-ops-no-14.md");
  assert.equal(readFileSync(file, "utf8"), `${full}\n`);
  // The same new issue again (a retry): nothing changes.
  assert.deepEqual((await call(w, NOTE, { key: "Ops#14", title: "x", full, section: "" })).json, { ok: true, name: "whatsapp-fix-the-emails-ops-no-14.md", added: false, appended: false });
  // An update: its dated section at the end, once.
  const section = "## Update, 10.12.2026\nJordan: reschedules too";
  const upd = await call(w, NOTE, { key: "Ops#14", title: "x", full: "# x", section });
  assert.deepEqual(upd.json, { ok: true, name: "whatsapp-fix-the-emails-ops-no-14.md", added: false, appended: true });
  assert.equal(readFileSync(file, "utf8"), `${full}\n\n${section}\n`);
  assert.equal((await call(w, NOTE, { key: "Ops#14", title: "x", full: "# x", section })).json.appended, false, "a retry appends nothing");
  assert.equal(readFileSync(file, "utf8"), `${full}\n\n${section}\n`);
  assert.deepEqual(w.written, ["whatsapp-fix-the-emails-ops-no-14.md", "whatsapp-fix-the-emails-ops-no-14.md"]);
  // Renamed in Notes: the issue follows it.
  renameActionNote(w.home, "whatsapp-fix-the-emails-ops-no-14.md", "emails-twice.md", NOW);
  assert.equal(readActions(w.home)["Ops#14"]!.note, "emails-twice.md");
  // Gone (deleted, or renamed by hand): the next update writes the whole note again.
  const again = await call(w, NOTE, { key: "Ops#14", title: "WhatsApp: Fix the emails (Ops, No 14)", full: `${full}\n\n${section}`, section });
  assert.deepEqual(again.json, { ok: true, name: "whatsapp-fix-the-emails-ops-no-14-2.md", added: true, appended: false });
  assert.equal(readActions(w.home)["Ops#14"]!.note, "whatsapp-fix-the-emails-ops-no-14-2.md");
  assert.equal(readFileSync(file, "utf8"), `${full}\n\n${section}\n`, "the old file is left alone");
  assert.equal((await call(w, NOTE, { key: "Ops#15", title: "", full })).status, 400);
  assert.equal((await call(w, NOTE, { key: "Ops#15", title: "x", full: "" })).status, 400);
});

test("a task and a note for one issue share its line in actions.json", async () => {
  const w = world();
  await call(w, NOTE, { key: "Ops#m3", title: "WhatsApp: Plan", full: "# WhatsApp: Plan" });
  await call(w, TASK, { key: "Ops#m3", title: "Do it" });
  assert.deepEqual(readActions(w.home), { "Ops#m3": { task: 100, note: "whatsapp-plan.md", at: NOW } });
  assert.deepEqual(readdirSync(w.home).filter((f) => f.endsWith(".tmp")), [], "no temp file left");
});

test("his own chat with Mana: a checked batch goes to it, and an error says whether it may come again", async () => {
  const w = world();
  const batches: AssistantRequest[] = [];
  let reply: AssistantReply = { ok: true, answer: "Added.", costUsd: 0.02 };
  w.deps.assistant = async (batch) => { batches.push(batch); return reply; };
  const ask = (messages: unknown, more: Record<string, unknown> = {}) => call(w, ASSISTANT, { key: "Alex#m2", chat: "Alex", messages, ...more });

  const two = [{ id: "m1", at: NOW - 60_000, text: " buy milk ", quote: "what's missing?" }, { id: "m2", at: NOW, text: "and eggs" }];
  assert.deepEqual(await ask(two, { model: "claude-opus-5-6", effort: "normal" }), { status: 200, json: { ok: true, answer: "Added.", costUsd: 0.02 } });
  assert.deepEqual(batches, [{
    key: "Alex#m2", chat: "Alex", model: "claude-opus-5-6", effort: "normal",
    messages: [{ id: "m1", at: NOW - 60_000, text: "buy milk", quote: "what's missing?" }, { id: "m2", at: NOW, text: "and eggs", quote: "" }],
  }]);
  reply = { error: "Mana is still busy with an earlier message.", retry: true };
  assert.deepEqual(await ask(two), { status: 503, json: reply });
  reply = { error: "Mana was restarted in the middle of this.", retry: false };
  assert.deepEqual(await ask(two), { status: 409, json: reply });

  // Not a batch: refused, for good.
  batches.length = 0;
  const fine = { id: "m", at: NOW, text: "x" };
  for (const bad of [undefined, "x", [], ["x"], [{ ...fine, at: "now" }], [{ ...fine, at: null }], [{ id: "m", at: NOW }], [fine, null], Array.from({ length: 21 }, () => fine)]) {
    const r = await ask(bad);
    assert.deepEqual([r.status, r.json.retry], [400, false], JSON.stringify(bad)?.slice(0, 60));
  }
  assert.equal((await ask(two, { key: "" })).status, 400);
  // Nothing in it to read, like a sticker: nothing to say.
  assert.deepEqual(await ask([{ ...fine, text: " " }]), { status: 200, json: { ok: true, answer: "" } });
  assert.equal(batches.length, 0);

  // The most it may be fits through the door, and a longer message is cut and says so.
  reply = { ok: true, answer: "" };
  const most = "\u{1F95B}".repeat(4000);
  assert.equal((await ask(Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, at: NOW, text: most, quote: most })))).status, 200);
  assert.deepEqual([batches[0]?.messages.length, batches[0]?.messages[19]?.quote === most], [20, true]);
  await ask([{ ...fine, text: "a".repeat(9000) }, { ...fine, text: "", quote: "only a quote" }]);
  assert.ok(/^a{8000} \[cut here: the message goes on\]$/.test(batches[1]?.messages[0]?.text ?? ""));
  assert.equal(batches[1]?.messages[1]?.quote, "only a quote");

  // One he forwarded is marked, and in doubt it's somebody else's. Every other is his own.
  await ask([{ ...fine, forwarded: true }, { ...fine, forwarded: "true" }, { ...fine, forwarded: false }, fine]);
  assert.deepEqual((batches as AssistantRequest[])[2]?.messages.map((m) => m.forwarded), [true, true, undefined, undefined]);
});

test("a message's photo: only a file the watcher could have named, in his chat and in any other", async () => {
  const w = world();
  const batches: AssistantRequest[] = [];
  const rooms: RoomRequest[] = [];
  w.deps.assistant = async (b) => { batches.push(b); return { ok: true, answer: "" }; };
  w.deps.room = async (r) => { rooms.push(r); return { ok: true, answer: "", did: [] }; };
  const message = (picture: unknown, text = "[a photo]") => ({ id: "m1", at: NOW, sender: "Dana", text, picture });
  const his = (picture: unknown, text?: string) => call(w, ASSISTANT, { key: "Alex#m1", messages: [message(picture, text)] });
  const theirs = (picture: unknown, text?: string) => call(w, ROOM, { key: "Ops#m1", account: "mana", chat: "Ops", sender: "Dana", sheet: false, project: "", instructions: "", asks: ["m1"], thread: [message(picture, text)] });
  const hash = "0123456789abcdef".repeat(4);

  // Every photo the watcher names is taken: one it could name and this refused would close the chat it's in.
  const named = ["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "jxl", "tiff", "bmp", "svg", "mp4", "pdf", "bin"].map((ext) => pictureOf({ attachment: { kind: "image", key: `${hash}.${ext}` } }) as { key: string; type: string } | null).filter((p) => p !== null);
  assert.deepEqual(named.map((p) => p.type), ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
  for (const picture of named) {
    assert.deepEqual([(await his(picture)).status, (await theirs({ ...picture, path: "/etc/passwd" })).status], [200, 200], picture.key);
    assert.deepEqual([batches.at(-1)?.messages[0]?.picture, rooms.at(-1)?.thread[0]?.picture], [picture, picture], "its key and type, and nothing else that was sent with them");
  }
  await his(named[0], "");
  assert.deepEqual(batches.at(-1)?.messages[0]?.picture, named[0], "one without a word is a message too");
  await his(undefined);
  await theirs(undefined);
  assert.ok(!("picture" in batches.at(-1)!.messages[0]!) && !("picture" in rooms.at(-1)!.thread[0]!), "and a message without one says nothing of it");

  const before = [batches.length, rooms.length];
  const jpg = { key: `${hash}.jpg`, type: "image/jpeg" };
  for (const bad of [null, "", false, `${hash}.jpg`, [], [jpg], {}, { key: jpg.key }, { type: jpg.type }, { ...jpg, type: "image/png" }, { ...jpg, type: "IMAGE/JPEG" }, { ...jpg, key: [jpg.key] },
    ...[`${hash.toUpperCase()}.jpg`, `${hash.slice(1)}.jpg`, `0${hash}.jpg`, `${"g".repeat(64)}.jpg`, `../${jpg.key}`, `${hash}/../env.jpg`, `${jpg.key}\n`, `${jpg.key}?x=1`, `${hash}.JPG`, hash, `${hash}.`, `${hash}.constructor`].map((key) => ({ ...jpg, key })),
    { key: `${hash}.mp4`, type: "video/mp4" }, { key: `${hash}.pdf`, type: "application/pdf" }, { key: `${hash}.svg`, type: "image/svg+xml" }, { key: `${hash}.bin`, type: "application/octet-stream" }, { key: `${hash}.bin`, type: "image/jpeg" }]) {
    for (const r of [await his(bad), await theirs(bad)]) assert.deepEqual([r.status, r.json.retry], [400, false], JSON.stringify(bad));
  }
  assert.deepEqual([batches.length, rooms.length], before, "none of them reached Claude");
});

test("actions.json keeps a year and reads a bad file as empty", () => {
  const w = world();
  writeActions(w.home, { old: { task: 1, at: NOW - KEEP_MS - 1 }, fresh: { task: 2, at: NOW - 1000 } }, NOW);
  assert.deepEqual(Object.keys(readActions(w.home)), ["fresh"]);
  writeFileSync(join(w.home, "actions.json"), "{torn");
  assert.deepEqual(readActions(w.home), {});
  writeFileSync(join(w.home, "actions.json"), JSON.stringify({ issues: { a: { task: "7", note: 3, at: "soon" }, b: "x" } }));
  assert.deepEqual(readActions(w.home), { a: { at: 0 } });
});

test("a task's words are plain, its links checked", () => {
  assert.equal(plainTitle("Fix **the** `emails` <b>now</b>"), "Fix the emails b now /b");
  assert.equal(plainTitle("x".repeat(200)).length, 120);
  assert.deepEqual(cleanLinks([{ label: "[a]", url: "https://ok.example/p" }, { label: "b", url: "ftp://no" }, { label: "", url: "https://ok.example" }, "junk"]),
    [{ label: "a", url: "https://ok.example/p" }]);
  assert.equal(taskTitle("Do it", []), "Do it");
  assert.equal(taskTitle("Do it", [{ label: "Ops", url: "https://a.example" }]), "Do it ([Ops](https://a.example))");
});

test("the note files: wx never clobbers, a bad name is missing", async () => {
  const w = world();
  mkdirSync(w.notes, { recursive: true });
  writeFileSync(join(w.notes, "taken.md"), "mine");
  let n = 0;
  const files = noteFiles({ dir: () => w.notes, name: async () => (n++ === 0 ? "taken.md" : "taken-2.md") });
  assert.equal(await files.createNote("Taken", "# Taken\n"), "taken-2.md");
  assert.equal(readFileSync(join(w.notes, "taken.md"), "utf8"), "mine");
  assert.equal(await files.appendNote("../env", "x"), "missing");
  assert.equal(await files.appendNote(".pins.json", "x"), "missing");
  assert.equal(await files.appendNote("nope.md", "x"), "missing");
});
