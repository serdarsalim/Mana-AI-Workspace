// The photos of who writes in a group (lib/attachments.mjs): whose to take, what is kept, and that every message of theirs
// shows it.
import "./owner-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FACES_A_READ, FACE_EVERY_MS, FACE_RETRY_MS, facesDue, noteFace, sweepAttachments } from "../lib/attachments.mjs";
import { chatPage } from "../lib/chats.mjs";
import { emptyState, normalizeState, renameChat } from "../lib/state.mjs";

const NOW = 1_800_000_000_000;
const row = (id, sender, out = false) => ({ id, sender, out });

test("one photo per sender, from their newest message; never the account's own", () => {
  const rows = [row("1", "Maya"), row("2", "Ben"), row("3", "Maya"), row("4", "Me", true), row("5", "")];
  assert.deepEqual(facesDue(rows, {}, NOW), [{ sender: "Ben", id: "2" }, { sender: "Maya", id: "3" }]);
});

test("a photo is looked at again after a day, a missing one after an hour, a few a read", () => {
  const faces = {};
  noteFace(faces, "Maya", "a.jpg", NOW);
  noteFace(faces, "Ben", undefined, NOW);
  const rows = [row("1", "Maya"), row("2", "Ben")];
  assert.deepEqual(facesDue(rows, faces, NOW + 1000), []);
  assert.deepEqual(facesDue(rows, faces, NOW + FACE_RETRY_MS + 1).map((f) => f.sender), ["Ben"]);
  assert.deepEqual(facesDue(rows, faces, NOW + FACE_EVERY_MS + 1).map((f) => f.sender), ["Ben", "Maya"]);
  assert.equal(facesDue(Array.from({ length: 20 }, (_, i) => row(String(i), `P${i}`)), {}, NOW).length, FACES_A_READ);
});

test("a read that finds no photo keeps the last one", () => {
  const faces = {};
  noteFace(faces, "Maya", "a.jpg", NOW);
  noteFace(faces, "Maya", undefined, NOW + 5);
  assert.deepEqual(faces.Maya, { key: "a.jpg", checkedAt: NOW + 5 });
  noteFace(faces, "__proto__", "b.jpg", NOW);
  assert.equal(Object.hasOwn(faces, "__proto__"), true);
  assert.equal(facesDue([row("1", "__proto__")], faces, NOW + 1).length, 0);
});

test("every message of a sender shows their photo, older ones too, and none of the account's own do", () => {
  const messages = [{ id: "1", group: "Ops", sender: "Maya", text: "hi", ts: NOW }, { id: "2", group: "Ops", sender: "Ben", text: "yo", ts: NOW + 1 }, { id: "3", group: "Ops", sender: "Maya", text: "me", ts: NOW + 2, out: true }];
  const { page } = chatPage({ name: "Ops", groups: [{ name: "Ops" }], messages, faces: { Maya: { key: "a.jpg", checkedAt: NOW }, Ben: { checkedAt: NOW } }, now: NOW });
  assert.deepEqual(page.messages.map((m) => m.avatar), ["a.jpg", undefined, undefined]);
});

test("photos stay on disk while someone shows them, and follow a renamed chat", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-faces-"));
  try {
    for (const f of ["face.jpg", "chat.jpg", "old.jpg"]) { writeFileSync(join(dir, f), "x"); utimesSync(join(dir, f), 1, 1); }
    const state = { ...emptyState(), avatars: { Ops: { key: "chat.jpg", checkedAt: NOW } }, faces: { Ops: { Maya: { key: "face.jpg", checkedAt: NOW } } } };
    sweepAttachments(dir, state.messages, state.avatars, NOW, state.faces);
    assert.deepEqual(readdirSync(dir).sort(), ["chat.jpg", "face.jpg"]);
    renameChat(state, "Ops", "Ops team");
    assert.deepEqual(normalizeState(JSON.parse(JSON.stringify(state))).faces, { "Ops team": { Maya: { key: "face.jpg", checkedAt: NOW } } });
    assert.deepEqual(normalizeState({ faces: { Ops: "x" } }).faces, { Ops: {} });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
