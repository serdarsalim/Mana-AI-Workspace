// Run with pnpm exec unrun src/lib/whatsapp-people.test.ts. Who Mana knows in a WhatsApp chat, and what goes with them
// (whatsapp-people.ts): the same person in several chats of both accounts, people who only look the same, and what must
// never come along. Invented people and messages, a temporary database and folder. The whole turn is in whatsapp-room.test.ts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "whatsapp-people-"));
const LOGIN = "alex@example.com";
Object.assign(process.env, { MANA_DASHBOARD_ROOT: process.cwd(), MANA_DB_PATH: path.join(dir, "test.db"), MANA_OWNER_LOGIN: LOGIN, MANA_OWNER_NAME: "Alex Doe", MANA_OWNER_FIRST_NAME: "Alex", MANA_OWNER_TZ: "Europe/Dublin" });

const { db, runAsUser } = await import("./db");
for (const tool of ["office", "circle"]) db.exec(readFileSync(path.join(process.cwd(), "../tools", tool, "schema.sql"), "utf8"));
const { addAction, addFact, addNote, confirmPending, createPerson, listFacts, listPending, patchPerson, rejectPending, saveTouches } = await import("./circle");
const { createClient, listClients } = await import("./clients");
const { peopleHere, peopleLines, travels } = await import("./whatsapp-people");
const { roomPrompt } = await import("./whatsapp-room");
type RoomRequest = import("./whatsapp-actions").RoomRequest;
type Account = RoomRequest["account"];

const as = <T>(fn: () => T): T => runAsUser(LOGIN, fn);
const home = path.join(dir, "whatsapp");
for (const d of [home, `${home}-mana`]) mkdirSync(d);
interface Msg { id: string; group: string; sender: string; text?: string; out?: boolean }
const account = (which: Account, groups: unknown[], messages: Msg[] = []): void => {
  const at = which === "owner" ? home : `${home}-mana`;
  writeFileSync(path.join(at, "groups.json"), JSON.stringify({ groups }));
  writeFileSync(path.join(at, "state.json"), JSON.stringify({ messages: messages.map((m) => ({ ts: Date.UTC(2026, 11, 29), text: "hi", out: false, ...m })) }));
};
const T0 = Date.UTC(2026, 11, 30, 9);
const turn = (which: Account, chat: string, thread: Array<[id: string, sender: string, more?: Partial<RoomRequest["thread"][number]>]>): RoomRequest => ({
  key: "k", account: which, chat, sender: thread.at(-1)![1], thread: thread.map(([id, sender, more]) => ({ id, at: T0, sender, text: "@mana hello", ...more })), asks: [thread.at(-1)![0]], sheet: false, project: "", instructions: "",
});
const here = (...a: Parameters<typeof turn>) => as(() => peopleHere(turn(...a), home));
const names = (...a: Parameters<typeof turn>): string[] => here(...a).map((p) => p.name);

try {
  const dana = as(() => createPerson({ name: "Dana Reyes", title: "Sales lead (pays late, hates calls)", company: "Acme; about to lose them", phone: "+90 555 111 22 33", bio: "SECRET-BIO", location: "SECRET-PLACE", tags: ["SECRET-TAG"] }));
  as(() => {
    addFact(dana, "Turkish (native), English and German, SECRET-LANGUAGE", "Languages");
    addFact(dana, "Dana Hanım", "Address as");
    addFact(dana, "SECRET-KIDS", "kids");
    addFact(dana, "SECRET-BULLET: thinks the price is too high");
    addNote(dana, "SECRET-NOTE: complained about Globex");
    addNote(dana, "SECRET-DIARY", "diary");
    addAction(dana, "SECRET-TODO");
    patchPerson(dana, { heard_as: "SECRET-HEARD" });
  });
  const KNOWN = { name: "Dana Reyes", role: "Sales lead", company: "Acme", languages: ["Turkish", "English", "German"], address: "Dana Hanım" };

  // ── the same number in two groups, on two accounts: one person, and only what travels ──
  account("owner", [{ name: "Site crew" }]);
  account("mana", [{ name: "Quote portal" }, { name: "Automation Check" }]);
  const NUMBER = "+90 555 111 22 33";
  assert.deepEqual(here("mana", "Quote portal", [["a", NUMBER]]), [{ shown: [NUMBER], ...KNOWN }]);
  assert.deepEqual(here("mana", "Automation Check", [["b", `\u202a+90\u00a0555\u00a0111\u00a022\u00a033\u202c`]]).map(({ shown, ...p }) => p), [KNOWN], "however WhatsApp writes the number");
  assert.deepEqual(names("owner", "Site crew", [["c", NUMBER]]), ["Dana Reyes"]);
  assert.equal(peopleLines(here("mana", "Quote portal", [["a", NUMBER]])), `- Dana Reyes, here as "${NUMBER}": Sales lead, Acme. Speaks Turkish, English, German. Address as "Dana Hanım".`);

  // ── a private note, to-do or detail never comes along ──
  const read = roomPrompt(turn("mana", "Quote portal", [["a", NUMBER]]), { project: null, sheets: "", changes: "", people: here("mana", "Quote portal", [["a", NUMBER]]) }, T0);
  assert.match(read, /<people>\n- Dana Reyes, here as/);
  assert.equal(/SECRET|late|hates|lose|price|Globex/.test(read), false, read);
  for (const [value, told] of [["Dana Hanım", "Dana Hanım"], ["Dana Hanım, but never mention the invoice", undefined], ["call her on +90 555", undefined], ["whatever she says about the price today", undefined]] as const) {
    assert.equal(travels({ id: 1, name: "Dana Reyes", title: null, company: null, phone: null, wa_name: null, wa_link: null, facts: [{ label: "address as", value }] }, [])!.address, told, value);
  }

  // ── what was said in one chat isn't in what's built for another ──
  account("mana", [{ name: "Quote portal" }, { name: "Automation Check" }], [{ id: "x1", group: "Quote portal", sender: NUMBER, text: "FACT-A: we only pay 900" }]);
  const other = turn("mana", "Automation Check", [["x2", NUMBER]]);
  const there = roomPrompt(other, { project: null, sheets: "", changes: "", people: as(() => peopleHere(other, home)) }, T0);
  assert.ok(there.includes("Dana Reyes"));
  assert.equal(/FACT-A|900|Quote portal/.test(there), false);

  // ── two people with one first name stay two; a first name says nothing ──
  const [ahmetK, ahmetD] = as(() => [createPerson({ name: "Ahmet Kaya", phone: "+905550000001" }), createPerson({ name: "Ahmet Demir", phone: "+905550000002" })]);
  assert.deepEqual(names("mana", "Quote portal", [["1", "+90 555 000 00 01"], ["2", "+90 555 000 00 02"]]), ["Ahmet Kaya", "Ahmet Demir"]);
  account("owner", [{ name: "Site crew" }, { name: "Ahmet", phone: "+905550000001" }]);
  for (const shown of ["Ahmet", "~ Ahmet", "~Ahmet Kaya"]) assert.deepEqual(names("owner", "Site crew", [["3", shown]]), [], shown);
  as(() => patchPerson(ahmetD!, { wa_name: "Ahmet" }));
  assert.deepEqual(names("owner", "Site crew", [["3", "Ahmet"]]), [], "his pick of a first name counts for Circles' days, not for who is in a group");
  assert.deepEqual(names("owner", "Ahmet", [["4", "Ahmet"]]), ["Ahmet Kaya"], "a chat with one person has a number, and that says it");

  account("mana", [{ name: "Tile team", phone: "+905550000001" }, { name: "+90 555 000 00 01", phone: "+905550000001" }]);
  assert.deepEqual(names("mana", "Tile team", [["4", "~ Kim"], ["5", "Lee Park"]]), [], "a group with a number by mistake makes nobody that person");
  assert.deepEqual(names("mana", "+90 555 000 00 01", [["4", "~ Ahmet"]]), ["Ahmet Kaya"], "a chat titled by its number is that number's, whatever name they chose");
  account("mana", [{ name: "Quote portal" }]);

  // ── a full name on the owner's account is his own word for them (0079); two of one name are nobody ──
  const maya = as(() => createPerson({ name: "Maya Lind" }));
  assert.deepEqual(names("owner", "Site crew", [["5", "maya  lind"]]), ["Maya Lind"]);
  as(() => { saveTouches(maya, "whatsapp", "Maya Quote Portal", new Map()); });
  assert.deepEqual(names("owner", "Site crew", [["5", "Maya Quote Portal"]]), ["Maya Lind"], "the name Circles is linked to");
  account("owner", [{ name: "Site crew" }, { name: "Maya 1", title: "Maya Lind", phone: "+4670000001" }, { name: "Maya 2", title: "Maya Lind", phone: "+4670000002" }]);
  assert.deepEqual(names("owner", "Site crew", [["5", "Maya Lind"]]), [], "two contacts with that name");
  account("owner", [{ name: "Site crew" }, { name: "Dana Reyes", phone: "+4670000003" }]);
  assert.deepEqual(names("owner", "Site crew", [["5", "Dana Reyes"]]), [], "her name with another number is somebody else");
  as(() => patchPerson(maya, { wa_name: "" }));
  account("owner", [{ name: "Site crew" }]);
  assert.deepEqual(names("owner", "Site crew", [["5", "Maya Lind"]]), [], "his no is a no");
  as(() => patchPerson(maya, { wa_name: null }));

  // Of all these, only the full names without a number were worth asking him about.
  assert.deepEqual(as(listPending).map((p) => /^"(.*?)"/.exec(p.suggestion)![1]), ["~Ahmet Kaya", "Maya Lind"]);
  as(() => { for (const p of listPending()) rejectPending(p.id); });

  // ── a hidden number: a group both accounts are in shows who wrote it on his ──
  account("owner", [{ name: "Crew", title: "Site crew" }, { name: "Other crew" }], [{ id: "false_1203630000000@g.us_3EB0AA", group: "Crew", sender: "Maya Lind" }, { id: "3EB0BB", group: "Other crew", sender: "Maya Lind" }]);
  account("mana", [{ name: "Site crew" }, { name: "Quote portal" }]);
  assert.deepEqual(names("mana", "Site crew", [["3EB0AA", "~ May"]]), ["Maya Lind"]);
  assert.deepEqual(names("mana", "Site crew", [["3EB0BB", "~ May"]]), [], "a message of another group proves nothing");
  assert.deepEqual(names("mana", "Site crew", [["3EB0AA", NUMBER]]), [], "his account and the number say two people: nobody");
  assert.equal(as(listPending).length, 0, "and nothing of this is a guess to confirm");

  // ── a hidden number and nothing else: the same full name is his to confirm, once ──
  assert.deepEqual(names("mana", "Quote portal", [["6", "~ Maya Lind"]]), []);
  here("mana", "Quote portal", [["7", "~ Maya Lind"]]);
  const asked = as(listPending);
  assert.deepEqual(asked.map((p) => [p.person_id, p.suggestion]), [[maya, `"~ Maya Lind" in the WhatsApp chat "Quote portal" may be Maya Lind. If so, Mana knows them there too.`]]);
  as(() => confirmPending(asked[0]!.id));
  assert.deepEqual(here("mana", "Quote portal", [["8", "~ Maya Lind"]]), [{ shown: ["~ Maya Lind"], name: "Maya Lind" }], "and what his yes is kept as doesn't travel");
  assert.deepEqual(names("mana", "Tile shop", [["9", "~ Maya Lind"]]), [], "in that chat alone");
  as(() => rejectPending(as(listPending)[0]!.id));
  here("mana", "Tile shop", [["10", "~ Maya Lind"]]);
  assert.equal(as(listPending).length, 0, "a no is asked once");

  // ── the same name with a number Circles doesn't have: his yes puts the number on their page ──
  account("mana", [{ name: "Site crew" }, { name: "Quote portal" }, { name: "Noor Haddad", phone: "+31600000001" }]);
  const noor = as(() => createPerson({ name: "Noor Haddad" }));
  assert.deepEqual(names("mana", "Noor Haddad", [["11", "Noor Haddad"]]), []);
  as(() => confirmPending(listPending()[0]!.id));
  assert.deepEqual(as(() => listFacts(noor)).map((f) => [f.label, f.value]), [["phone", "+31600000001"]]);
  assert.deepEqual([names("mana", "Noor Haddad", [["12", "Noor Haddad"]]), names("mana", "Site crew", [["13", "+31 6 0000 0001"]])], [["Noor Haddad"], ["Noor Haddad"]], "in every chat from then on");
  as(() => patchPerson(ahmetK!, { name: "Dana Reyes" }));
  assert.deepEqual(names("mana", "Quote portal", [["14", "~ Dana Reyes"]]), []);
  assert.equal(as(listPending).length, 0, "two in Circles have that name: nothing to suggest");

  // ── one number on two pages is nobody ──
  as(() => patchPerson(ahmetK!, { name: "Ahmet Kaya", phone: "+90 555 000 00 02" }));
  assert.deepEqual(names("mana", "Quote portal", [["15", "+905550000002"]]), []);

  // ── somebody new, the owner and Mana itself are nobody's line, and a page that isn't there stops nothing ──
  as(() => createPerson({ name: "Alex Doe", phone: "+353000000001" }));
  assert.deepEqual(names("mana", "Quote portal", [["16", "+44 7700 900123"], ["17", "Dana Reyes", { owner: true }], ["18", "Mana", { mine: true }], ["19", "+353 000 000 001"]]), []);
  rmSync(path.join(`${home}-mana`, "groups.json"));
  assert.deepEqual(names("mana", "Quote portal", [["20", NUMBER]]), ["Dana Reyes"], "a number needs no chat list");

  // ── the client he put them at stands in for a missing company, when it's one ──
  as(() => { const id = createClient({ name: "Globex" }); db.prepare("INSERT INTO office_client_people (user_login, client_id, person_id, handles) VALUES (?, ?, ?, 'SECRET-HANDLES')").run(LOGIN, id, noor); });
  assert.equal(as(listClients).length, 1);
  assert.deepEqual(here("mana", "Site crew", [["21", "+31600000001"]]), [{ shown: ["+31600000001"], name: "Noor Haddad", company: "Globex" }]);

  console.log("whatsapp-people: all checks passed");
} finally { rmSync(dir, { recursive: true, force: true }); }
process.exit(0);
