// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  KEEP_MS, chatHash, cleanLinks, noteFiles, oneLine, plainTitle, readActions, renameActionNote, routeWhatsappActions, secretMatches, taskTitle, writeActions,
  type ActionsDeps,
} from "./whatsapp-actions";
import { pageHash } from "./notification-kinds";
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
