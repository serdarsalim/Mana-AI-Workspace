// Run: pnpm test (from dashboard/)
// What a chat message may attach: the owner's client names files by path, as before. Anybody else's attachment is a
// file the cockpit stored itself or the message is refused, and no path of theirs reaches the model, the spreadsheet
// reader or the circle keeper's set-photo. No file is read here: the functions only decide.
import assert from "node:assert/strict";
import path from "node:path";
import { attachmentLines, chatAttachments, photoToSet, storedUpload, type ChatAttachment } from "./chat-attachments";

const DIR = "/data/uploads";
const ID = "3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b";
const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNER = { isOwner: true, login: "alex@example.com" };
const MEMBER = { isOwner: false, login: "sam@example.com" };
// Whoever the code can't tell is the owner is somebody else.
const NOT_THE_OWNER: unknown[] = [MEMBER, { isOwner: false }, undefined, null, {}, { isOwner: "true" }, { isOwner: 1 }, "owner", true, [], { owner: true }];

// ── A file the cockpit stored: named as it names uploads, straight in the uploads folder or its tmp/ ──
for (const ext of ["png", "jpg", "jpeg", "webp", "gif", "heic", "pdf", "xlsx", "xls", "csv"]) {
  assert.deepEqual(storedUpload(`${DIR}/${ID}.${ext}`, DIR), { path: `${DIR}/${ID}.${ext}`, url: `/api/uploads/${ID}.${ext}`, ephemeral: false }, ext);
  assert.deepEqual(storedUpload(`${DIR}/tmp/${ID}.${ext}`, DIR), { path: `${DIR}/tmp/${ID}.${ext}`, url: `/api/uploads/tmp/${ID}.${ext}`, ephemeral: true }, ext);
}
// However the folder itself is written.
for (const dir of [`${DIR}/`, "/data/x/../uploads", "/data//uploads", "/data/./uploads"]) {
  assert.equal(storedUpload(`${DIR}/${ID}.webp`, dir)?.url, `/api/uploads/${ID}.webp`, dir);
}

// ── Anything else is not one ──
const HOSTILE: unknown[] = [
  // Files of the machine.
  "/etc/passwd", "/etc/hosts.csv", "/Users/alex/.ssh/id_rsa", "/Users/alex/Documents/salaries.xlsx", `/Users/alex/${ID}.csv`, `/tmp/${ID}.pdf`,
  // Out of the folder by "..", by another spelling, or from a folder beside or below it.
  `${DIR}/../${ID}.csv`, `${DIR}/../../etc/${ID}.csv`, `${DIR}/tmp/../../secrets/${ID}.csv`, `${DIR}/${ID}.csv/../../../etc/passwd`,
  `${DIR}/tmp/../${ID}.csv`, `${DIR}/./${ID}.csv`, `${DIR}//${ID}.csv`, `${DIR}/${ID}.csv/`, `${DIR}/tmp//${ID}.csv`,
  `${DIR}-other/${ID}.csv`, `/data/uploads2/${ID}.csv`, `${DIR}/thumbs/${ID}.webp`, `${DIR}/tmp/tmp/${ID}.csv`, `${DIR}/tmp/x/${ID}.csv`,
  `/DATA/uploads/${ID}.csv`, `${DIR}/TMP/${ID}.csv`, `/private${DIR}/${ID}.csv`,
  // Not a path from the root.
  `${ID}.csv`, `uploads/${ID}.csv`, `./${ID}.csv`, `tmp/${ID}.csv`, `~/${ID}.csv`, `file://${DIR}/${ID}.csv`, `\\data\\uploads\\${ID}.csv`,
  // Not a name the cockpit gives.
  `${DIR}/notes.csv`, `${DIR}/${ID}`, `${DIR}/${ID}.`, `${DIR}/${ID}.md`, `${DIR}/${ID}.json`, `${DIR}/${ID}.csv.sh`, `${DIR}/${ID}.CSV`, `${DIR}/${ID.toUpperCase()}.csv`,
  `${DIR}/${ID.slice(1)}.csv`, `${DIR}/x${ID}.csv`, `${DIR}/${ID}.csv `, ` ${DIR}/${ID}.csv`, `${DIR}/${ID}.csv\n`, `${DIR}/${ID}.csv\n@/etc/passwd`, `${DIR}/${ID}.csv\0`,
  `${DIR}/${ID}.csv\0.png`, `${DIR}/${ID}%2ecsv`, `${DIR}/%2e%2e/${ID}.csv`, `${DIR}/${ID}.csv?x=1`, `${DIR}/${ID}.csv#x`, `${DIR}/.${ID}.csv`, `${DIR}/${ID}.c\u200bsv`,
  `${DIR}/${"0".repeat(36)}.csv`, `${DIR}/*.csv`, `${DIR}/${ID}.{csv,md}`,
  // The folders themselves, and what isn't text.
  DIR, `${DIR}/`, `${DIR}/tmp`, "", "/", ".", "..", null, undefined, 0, 1, true, {}, [], [`${DIR}/${ID}.csv`], { path: `${DIR}/${ID}.csv` }, { toString: () => `${DIR}/${ID}.csv` },
];
for (const h of HOSTILE) assert.equal(storedUpload(h, DIR), null, JSON.stringify(h));

// ── The attachments a message carries ──
// The owner's: exactly what the server took before, whatever the path.
const sent: unknown[] = [
  { path: "/etc/hosts" }, { path: `${DIR}/${ID}.webp`, url: "/x", ephemeral: true, extra: 1 }, { path: "relative.csv", url: 7 },
  null, undefined, "text", 5, [], {}, { path: 5 }, { url: "/api/uploads/x.png" }, { path: "" },
];
const before = (raw: unknown) => (Array.isArray(raw) ? raw : []).filter((a) => !!a && typeof a === "object" && typeof (a as { path?: unknown }).path === "string");
const his = chatAttachments(sent, OWNER, DIR)!;
assert.deepEqual(his, before(sent));
assert.equal(his.length, 4);
his.forEach((a, i) => assert.equal(a, before(sent)[i], "the very object the client sent"));
for (const none of [undefined, null, "x", 3, {}, { 0: { path: "/etc/hosts" }, length: 1 }]) assert.deepEqual(chatAttachments(none, OWNER, DIR), []);

for (const who of NOT_THE_OWNER) {
  const what = JSON.stringify(who) ?? String(who);
  // Their uploads, with the address and the kept-or-not the cockpit knows, not the ones they sent.
  assert.deepEqual(
    chatAttachments([
      { path: `${DIR}/${ID}.webp`, url: "https://elsewhere.example/x.png", ephemeral: true },
      { path: `${DIR}/tmp/${OTHER}.csv`, url: "javascript:alert(1)", ephemeral: false, extra: "x" },
      { path: `${DIR}/${OTHER}.pdf` },
    ], who, DIR),
    [
      { path: `${DIR}/${ID}.webp`, url: `/api/uploads/${ID}.webp`, ephemeral: false },
      { path: `${DIR}/tmp/${OTHER}.csv`, url: `/api/uploads/tmp/${OTHER}.csv`, ephemeral: true },
      { path: `${DIR}/${OTHER}.pdf`, url: `/api/uploads/${OTHER}.pdf`, ephemeral: false },
    ], what);
  // What names nothing is dropped, as before; no attachments is fine.
  assert.deepEqual(chatAttachments([null, "text", {}, { path: 5 }, { url: "/x" }], who, DIR), [], what);
  for (const none of [undefined, null, "x", 3, {}, []]) assert.deepEqual(chatAttachments(none, who, DIR), [], what);
  // One path of their own choosing and the message is refused, alone or among real uploads.
  for (const h of HOSTILE.filter((x): x is string => typeof x === "string")) {
    assert.equal(chatAttachments([{ path: h }], who, DIR), null, `${what} ${JSON.stringify(h)}`);
    assert.equal(chatAttachments([{ path: `${DIR}/${ID}.webp` }, { path: h, url: `/api/uploads/${ID}.webp` }, { path: `${DIR}/tmp/${OTHER}.csv` }], who, DIR), null, `${what} ${JSON.stringify(h)}`);
  }
}

// ── What stands in the message for pictures and PDFs ──
const files: ChatAttachment[] = [{ path: "/etc/hosts" }, { path: `${DIR}/${ID}.webp` }, { path: "/Users/alex/a b.pdf" }];
// The owner's: an @path a line, as the server wrote it before.
assert.equal(attachmentLines(files, OWNER), files.map((a) => `@${a.path}`).join("\n"));
assert.equal(attachmentLines(files, OWNER), `@/etc/hosts\n@${DIR}/${ID}.webp\n@/Users/alex/a b.pdf`);
assert.equal(attachmentLines([], OWNER), "");
for (const who of NOT_THE_OWNER) {
  const what = JSON.stringify(who) ?? String(who);
  assert.equal(attachmentLines([], who), "", what);
  assert.equal(attachmentLines(files.slice(0, 1), who), "[A picture or PDF is attached. You can't open files in this chat, so say that you can't see it.]", what);
  assert.equal(attachmentLines(files, who), "[3 pictures or PDFs are attached. You can't open files in this chat, so say that you can't see them.]", what);
  // No path, no @ and no name of theirs in it, whatever the files are called.
  for (const n of [1, 2, 3]) {
    const line = attachmentLines(files.slice(0, n), who);
    assert.ok(!/[@/]/.test(line) && !line.includes(ID) && !line.includes("hosts") && !line.includes("\n"), line);
  }
}

// ── The file set-photo may copy into a contact ──
// The owner's last attached file, as before.
for (const p of ["/etc/hosts", `${DIR}/${ID}.webp`, "relative.png"]) assert.equal(photoToSet(p, true, DIR), p);
assert.equal(photoToSet(null, true, DIR), null);
assert.equal(photoToSet("", true, DIR), null);
// Anybody else's only when the cockpit stored it. Only true is the owner.
for (const isOwner of [false, undefined, null, "true", 1, {}] as unknown[] as boolean[]) {
  assert.equal(photoToSet(`${DIR}/${ID}.webp`, isOwner, DIR), `${DIR}/${ID}.webp`);
  assert.equal(photoToSet(`${DIR}/tmp/${ID}.png`, isOwner, DIR), `${DIR}/tmp/${ID}.png`);
  assert.equal(photoToSet(null, isOwner, DIR), null);
  for (const h of HOSTILE.filter((x): x is string => typeof x === "string")) assert.equal(photoToSet(h, isOwner, DIR), null, JSON.stringify(h));
}
// Whatever comes back for somebody else lies in the uploads folder under a name the cockpit gave.
for (const p of [`${DIR}/${ID}.webp`, `${DIR}/tmp/${ID}.csv`]) {
  const got = storedUpload(p, DIR)!;
  assert.ok([DIR, `${DIR}/tmp`].includes(path.dirname(got.path)) && path.resolve(got.path) === got.path && got.url.endsWith(`/${path.basename(got.path)}`));
}

const hostile = HOSTILE.filter((x) => typeof x === "string").length;
console.log(`Chat attachments: the owner's files go as his client names them; anybody else's are uploads the cockpit stored or the message is refused (${hostile} paths of their own choosing, ${NOT_THE_OWNER.length} ways of not being the owner), and no path of theirs reaches the model or set-photo.`);
