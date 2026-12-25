// Run: pnpm test (from dashboard/)
// Mail through n8n (lib/mail.ts), against a stand-in for its workflow on this machine: what is asked, what is passed on,
// whose account it has to come from, and what never reaches the log. Every address and message is made up.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "mail-test-"));
const file = path.join(dir, "mail.env");
process.env.MANA_MAIL_ENV = file;
for (const name of ["MANA_MAIL_URL", "MANA_MAIL_KEY", "MANA_MAIL_WORK", "MANA_MAIL_PERSONAL"]) delete process.env[name];
const { answerMail, checkMail, readMail, readThread, sameAccount, searchMail, MailError } = await import("./mail");
const { n8nLink } = await import("./n8n-link");
const { OWNER } = await import("./owner");

// ── the stand-in: records each call, answers what the test says ──
type Json = Record<string, unknown>;
const asked: { key: unknown; body: Json }[] = [];
let answer: (body: Json) => { status?: number; json?: unknown; text?: string } = () => ({ json: { ok: false, error: "nothing planned" } });
const n8n = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const body = JSON.parse(raw) as Json;
  asked.push({ key: req.headers["x-mana-key"], body });
  const { status = 200, json, text } = answer(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text ?? JSON.stringify(json));
});
await new Promise<void>((r) => n8n.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(n8n.address() as AddressInfo).port}/webhook/mana-mail`;

// Everything this process writes to its log while the tests run.
const logged: string[] = [];
const { log, error, warn } = console;
console.log = console.error = console.warn = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };

const fails = async (run: Promise<unknown>): Promise<[number, string]> => {
  try { await run; } catch (e) { assert.ok(e instanceof MailError, String(e)); return [e.status, e.message]; }
  throw new Error("it went through");
};
const WORK = "alex@acme.example";
const PERSONAL = "alex@example.com";
const hit = { id: "18f0a1", threadId: "18f000", from: "Sam Roe <sam@example.com>", to: WORK, subject: "Invoice 14 is late", date: "2026-12-20T09:15:00.000Z", snippet: "Could you look at the invoice", unread: true };
const letter = { id: "18f0a1", threadId: "18f000", from: "Sam Roe <sam@example.com>", to: WORK, cc: "kim@example.com", subject: "Invoice 14 is late", date: "2026-12-20T09:15:00.000Z", text: "Could you look at the invoice? The secret word is marzipan.", cut: 0, attachments: ["invoice-14.pdf"] };

try {
  // ── the address and the key ──
  const names = { file: "mail.env", at: "MANA_MAIL_ENV", url: "MANA_MAIL_URL", key: "MANA_MAIL_KEY" };
  assert.deepEqual(await fails(searchMail({ mailbox: "work" })), [503, "mail link isn't set up"], "no file");
  writeFileSync(file, `MANA_MAIL_URL=${url}\n`);
  assert.equal(n8nLink(names), null, "no key");
  writeFileSync(file, `# the mail workflow\n  MANA_MAIL_URL = "${url}"\nMANA_MAIL_KEY='from the file'\n`);
  assert.deepEqual(n8nLink(names), { url, key: "from the file" });
  process.env.MANA_MAIL_KEY = "from the env";
  assert.deepEqual(n8nLink(names), { url, key: "from the env" }, "the env wins");
  delete process.env.MANA_MAIL_KEY;
  assert.equal(asked.length, 0);

  // ── search ──
  answer = () => ({ json: { ok: true, address: WORK, messages: [{ ...hit, body: "not in the contract", labelIds: ["UNREAD"] }, { ...hit, id: "18f0a2", unread: false, draft: true }], more: true } });
  assert.deepEqual(await searchMail({ mailbox: "work", query: " from:sam newer_than:7d ", limit: 5 }), { mailbox: "work", messages: [hit, { ...hit, id: "18f0a2", unread: false, draft: true }], more: true }, "the contract's fields and nothing else");
  assert.deepEqual(asked, [{ key: "from the file", body: { action: "search", query: "from:sam newer_than:7d", limit: 5, mailbox: "work" } }]);
  const limits: unknown[] = [];
  for (const limit of [undefined, "many", 0, -3, 7.9, 25, 26, 5000]) {
    await searchMail({ mailbox: "work", limit });
    limits.push(asked.at(-1)!.body.limit);
  }
  assert.deepEqual(limits, [10, 10, 10, 1, 7, 25, 25, 25], "10 unless told, 25 at most");
  assert.equal(asked.at(-1)!.body.query, "", "no query: the latest");
  assert.equal((await searchMail({ mailbox: "work", limit: 1 })).messages.length, 1, "no more than asked for");
  answer = () => ({ json: { ok: true, address: WORK, messages: [], more: false } });
  assert.deepEqual(await searchMail({ mailbox: "work", query: "nothing like it" }), { mailbox: "work", messages: [], more: false });

  // ── one message, one conversation ──
  answer = () => ({ json: { ok: true, address: PERSONAL, message: { ...letter, attachments: ["invoice-14.pdf", { name: "x", data: "AAAA" }], html: "<b>no</b>" } } });
  assert.deepEqual(await readMail({ mailbox: "personal", id: "18f0a1" }), { mailbox: "personal", message: letter }, "attachments are names");
  assert.deepEqual(asked.at(-1)!.body, { action: "read", id: "18f0a1", mailbox: "personal" });
  answer = () => ({ json: { ok: true, address: PERSONAL, messages: [{ ...letter, id: "1" }, { ...letter, id: "2", cut: 40 }], left: 3 } });
  const thread = await readThread({ mailbox: "personal", id: "18f000" });
  assert.deepEqual(asked.at(-1)!.body, { action: "thread", id: "18f000", mailbox: "personal" });
  assert.deepEqual([thread.messages.map((m) => [m.id, m.cut, m.text]), thread.left], [[["1", 0, letter.text], ["2", 40, letter.text]], 3], "in the order they came");

  // Long texts are cut until the answer fits, and say by how much. The short ones stay whole.
  const long = (n: number) => "ş".repeat(n);
  answer = () => ({ json: { ok: true, address: WORK, messages: [...Array.from({ length: 8 }, (_, i) => ({ ...letter, id: String(i), text: long(20_000), cut: 500 })), { ...letter, id: "short", text: long(900) }], left: 0 } });
  const big = (await readThread({ mailbox: "work", id: "18f000" })).messages;
  const total = big.reduce((n, m) => n + m.text.length, 0);
  assert.ok(total <= 60_000 && total > 50_000, `${total} characters in all`);
  assert.ok(big.slice(0, 8).every((m) => m.text.length + m.cut === 20_500), "what's cut here adds to what n8n cut");
  assert.deepEqual([big[8]!.text.length, big[8]!.cut], [900, 0]);
  const whole = (s: string) => Buffer.from(s).toString() === s; // half an emoji wouldn't survive this
  answer = () => ({ json: { ok: true, address: WORK, message: { ...letter, text: "😀".repeat(15_000) } } });
  const smiles = (await readMail({ mailbox: "work", id: "18f0a1" })).message;
  assert.deepEqual([smiles.text.length, smiles.cut, whole(smiles.text)], [20_000, 10_000, true]);
  answer = () => ({ json: { ok: true, address: WORK, message: { ...letter, text: `x${"😀".repeat(15_000)}` } } });
  const odd = (await readMail({ mailbox: "work", id: "18f0a1" })).message;
  assert.deepEqual([odd.text.length, odd.cut, whole(odd.text)], [19_999, 10_002, true], "an emoji isn't cut in half");

  // ── what isn't asked ──
  const before = asked.length;
  for (const mailbox of [undefined, "", "Work", "other", WORK, ["work"]]) assert.deepEqual(await fails(searchMail({ mailbox })), [400, "mailbox must be work or personal"]);
  for (const id of [undefined, "", "a/b", "../x", "a?b=c", "x".repeat(65), 12]) {
    assert.equal((await fails(readMail({ mailbox: "work", id })))[0], 400);
    assert.equal((await fails(readThread({ mailbox: "work", id })))[0], 400);
  }
  assert.equal((await fails(searchMail({ mailbox: "work", query: "x".repeat(501) })))[0], 400);
  assert.equal(asked.length, before, "refused here, not by n8n");

  // ── the account ──
  const all = [
    () => searchMail({ mailbox: "personal", query: "marzipan" }),
    () => readMail({ mailbox: "personal", id: "18f0a1" }),
    () => readThread({ mailbox: "personal", id: "18f000" }),
  ];
  const from = (address: unknown) => () => ({ json: { ok: true, address, messages: [letter], message: letter, more: false, left: 0 } });
  answer = from("private@example.com");
  for (const run of all) await run(); // none stated: whichever account is signed in
  OWNER.mail.personal = PERSONAL;
  for (const address of ["private@example.com", `${PERSONAL}.example`, "", undefined, null, [PERSONAL]]) {
    answer = from(address);
    for (const run of all) {
      const [status, said] = await fails(run());
      assert.equal(status, 409);
      assert.match(said, /^The personal mailbox is signed in to another Google account than the one set for it/);
      assert.doesNotMatch(said, /@|marzipan/);
    }
  }
  answer = from("Alex@Example.com");
  for (const run of all) await run();
  answer = from("private@example.com");
  await searchMail({ mailbox: "work" }); // the other mailbox has none stated
  // Two letters are too few for a real Gmail address.
  assert.ok(sameAccount("a.b@gmail.com", "AB@googlemail.com"), "Gmail ignores its own dots");
  assert.ok(!sameAccount("a.b@example.com", "ab@example.com") && !sameAccount("ab@gmail.com", "ab@example.com"));

  // ── which account it is ──
  answer = (b) => ({ json: { ok: true, address: b.mailbox === "work" ? WORK : "private@example.com" } });
  asked.length = 0;
  assert.deepEqual(await checkMail(), { mailboxes: [
    { mailbox: "work", address: WORK, matches: null, error: null },
    { mailbox: "personal", address: "private@example.com", matches: false, error: null },
  ] });
  assert.deepEqual(asked.map((a) => a.body), [{ action: "check", mailbox: "work" }, { action: "check", mailbox: "personal" }]);
  answer = (b) => (b.mailbox === "work" ? { status: 502, json: { ok: false, error: "Google didn't answer." } } : { json: { ok: true, address: PERSONAL } });
  assert.deepEqual((await checkMail()).mailboxes, [
    { mailbox: "work", address: null, matches: null, error: "Google didn't answer." },
    { mailbox: "personal", address: PERSONAL, matches: true, error: null },
  ]);
  OWNER.mail.personal = null;

  // ── when it goes wrong ──
  const wrong = async (a: ReturnType<typeof answer>) => { answer = () => a; return fails(searchMail({ mailbox: "work", query: "marzipan" })); };
  assert.deepEqual(await wrong({ status: 404, json: { ok: false, error: "No message with that id." } }), [404, "No message with that id."], "the workflow's own words");
  assert.deepEqual(await wrong({ json: { ok: false, error: "Odd." } }), [502, "Odd."], "a failure is never a 200");
  assert.deepEqual(await wrong({ status: 404, json: { code: 404, message: "The requested webhook is not registered." } }), [502, "n8n answered 404: the mail workflow is off"]);
  assert.deepEqual(await wrong({ status: 403, text: "Authorization data is wrong!" }), [502, "n8n answered 403"]);
  assert.deepEqual(await wrong({ text: "" }), [502, "n8n answered 200"]);
  assert.deepEqual(await wrong({ json: { ok: true, address: WORK, messages: null } }), [502, "n8n sent an unexpected answer"], "not the same as finding nothing");
  answer = () => ({ json: { ok: true, address: WORK, message: [] } });
  assert.deepEqual(await fails(readMail({ mailbox: "work", id: "18f0a1" })), [502, "n8n sent an unexpected answer"]);
  process.env.MANA_MAIL_URL = "http://127.0.0.1:1/webhook/mana-mail";
  assert.deepEqual(await fails(searchMail({ mailbox: "work" })), [502, "n8n didn't answer"]);
  delete process.env.MANA_MAIL_URL;

  // ── the cockpit's side: the owner alone, four requests, no other ──
  const send = (r: Partial<Parameters<typeof answerMail>[0]>) => answerMail({ owner: true, method: "POST", path: "/api/mail/search", body: async () => ({ mailbox: "work" }), ...r });
  answer = from(WORK);
  asked.length = 0;
  let read = false;
  const body = async () => { read = true; return { mailbox: "work", id: "18f0a1" }; };
  for (const [method, p] of [["GET", "/api/mail/check"], ["POST", "/api/mail/search"], ["POST", "/api/mail/read"], ["POST", "/api/mail/thread"], ["POST", "/api/mail/send"]] as const) {
    assert.deepEqual(await send({ owner: false, method, path: p, body }), { status: 403, data: { error: "owner only" } }, p);
  }
  assert.deepEqual([asked.length, read], [0, false], "a member's request goes nowhere");
  for (const [method, p] of [["GET", "/api/mail"], ["GET", "/api/mail/search"], ["POST", "/api/mail/check"], ["POST", "/api/mail/send"], ["DELETE", "/api/mail/read"], ["PATCH", "/api/mail/read"], ["PUT", "/api/mail/thread"]] as const) {
    assert.deepEqual(await send({ method, path: p }), { status: 404, data: { error: "not found" } }, `${method} ${p}`);
  }
  assert.equal(asked.length, 0);
  assert.deepEqual(await send({ path: "/api/mail/read", body }), { status: 200, data: { mailbox: "work", message: letter } });
  assert.deepEqual(await send({ body: async () => null }), { status: 400, data: { error: "mailbox must be work or personal" } });
  assert.deepEqual(await send({ body: async () => { throw new SyntaxError("marzipan"); } }), { status: 400, data: { error: "the request is too long, or isn't JSON" } });
  answer = () => ({ status: 429, json: { ok: false, error: "Slow down." } });
  assert.deepEqual(await send({}), { status: 429, data: { error: "Slow down." } });

  // ── the log ──
  assert.ok(logged.includes("[mail] work search: 2") && logged.includes("[mail] personal read: 1") && logged.includes("[mail] personal thread: 2"));
  assert.ok(logged.includes("[mail] personal search failed: 409") && logged.includes("[mail] work search failed: 502"));
  assert.deepEqual(logged.filter((l) => !/^\[mail\] (work|personal) (search|read|thread)(: \d+| failed: \d{3})$/.test(l)), [], "counts and statuses, nothing about the mail");
} finally {
  Object.assign(console, { log, error, warn });
  n8n.closeAllConnections();
  n8n.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log("mail: ok");
