// Publisher library: the proof bank and the voice samples.
//
// Proof is the anti-fabrication lever. A draft may only claim what a proof
// item says (results, stories, lessons, facts from the owner's own work).
// Items found automatically land as 'suggested' and only count once the owner
// keeps them; dismissed ones stay in the table so they're never suggested
// again. Voice samples are the owner's real posts (pasted, or imported from
// LinkedIn's data export), so drafts imitate how he actually writes.

import { db, currentUser } from "./db";

export type ProofKind = "result" | "story" | "lesson" | "fact" | "opinion";
export type ProofStatus = "suggested" | "active" | "dismissed";
export const PROOF_KINDS: ProofKind[] = ["result", "story", "lesson", "fact", "opinion"];

export interface PublisherProofRow {
  id: number;
  user_login: string;
  vertical_id: number | null; // null = usable by any topic
  kind: ProofKind;
  title: string; // the claim, one line
  detail: string | null;
  quote: string | null; // verbatim evidence from the source, for suggested items
  source: string | null; // where it's from: vault file:line, a URL, "told Mana"
  occurred_on: string | null; // YYYY-MM or YYYY-MM-DD
  shareable: number; // 0 = background only: never name the client or person
  status: ProofStatus;
  used_count: number;
  created_at: number;
  updated_at: number;
}

export interface PublisherSampleRow {
  id: number;
  user_login: string;
  vertical_id: number | null;
  body: string;
  language: string | null; // 'de' | 'en', guessed on save
  source: string; // 'pasted' | 'linkedin-export'
  url: string | null;
  posted_on: string | null;
  created_at: number;
}

let ready = false;
function ensureLibrarySchema(): void {
  if (ready) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS publisher_proofs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_login TEXT NOT NULL,
      vertical_id INTEGER,
      kind TEXT NOT NULL DEFAULT 'result',
      title TEXT NOT NULL,
      detail TEXT,
      quote TEXT,
      source TEXT,
      occurred_on TEXT,
      shareable INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      used_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_publisher_proofs_user ON publisher_proofs(user_login, status);
    CREATE TABLE IF NOT EXISTS publisher_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_login TEXT NOT NULL,
      vertical_id INTEGER,
      body TEXT NOT NULL,
      language TEXT,
      source TEXT NOT NULL DEFAULT 'pasted',
      url TEXT,
      posted_on TEXT,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publisher_samples_body ON publisher_samples(user_login, body);
  `);
  migrateTopicProofText();
  ready = true;
}

// Topics used to hold proof as one free-text field. Each sentence becomes a
// suggested item, once per topic, so the owner reviews it instead of the
// writer trusting it (some of it was "clearly framed composites").
function migrateTopicProofText(): void {
  const rows = db.prepare(
    `SELECT v.id, v.user_login, v.proofs FROM publisher_verticals v
     WHERE v.proofs IS NOT NULL AND trim(v.proofs) != ''
       AND NOT EXISTS (SELECT 1 FROM publisher_proofs p WHERE p.vertical_id = v.id AND p.source = 'topic setup')`
  ).all() as Array<{ id: number; user_login: string; proofs: string }>;
  const insert = db.prepare(
    `INSERT INTO publisher_proofs (user_login, vertical_id, kind, title, detail, source, status) VALUES (?, ?, 'fact', ?, ?, 'topic setup', 'suggested')`
  );
  for (const r of rows) {
    for (const s of splitSentences(r.proofs)) {
      const long = s.length > 160;
      insert.run(r.user_login, r.id, long ? `${s.slice(0, 157).trimEnd()}…` : s, long ? s : null);
    }
  }
}

function splitSentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9ÄÖÜ"„(])/)
    .map((s) => s.replace(/^[-*•\s]+/, "").trim())
    .filter((s) => s.length >= 15);
}

/** Lowercased, whitespace-collapsed, markdown emphasis stripped: for matching. */
export function normalizeText(s: string): string {
  return s.toLowerCase().replace(/[*_`>#]/g, "").replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
}

// ── proofs ────────────────────────────────────────────────────────────────

/** Everything except dismissed items, newest first. */
export function listProofs(): PublisherProofRow[] {
  ensureLibrarySchema();
  return db.prepare(
    `SELECT * FROM publisher_proofs WHERE user_login = ? AND status != 'dismissed' ORDER BY status = 'suggested' DESC, created_at DESC, id DESC`
  ).all(currentUser()) as PublisherProofRow[];
}

export function proofStats(): { active: number; suggested: number } {
  ensureLibrarySchema();
  const r = db.prepare(
    `SELECT SUM(status = 'active') AS active, SUM(status = 'suggested') AS suggested FROM publisher_proofs WHERE user_login = ?`
  ).get(currentUser()) as { active: number | null; suggested: number | null };
  return { active: r.active ?? 0, suggested: r.suggested ?? 0 };
}

/** Normalized titles and quotes of every item ever stored, dismissed included. */
export function knownProofKeys(): Set<string> {
  ensureLibrarySchema();
  const rows = db.prepare(`SELECT title, quote FROM publisher_proofs WHERE user_login = ?`)
    .all(currentUser()) as Array<{ title: string; quote: string | null }>;
  const keys = new Set<string>();
  for (const r of rows) {
    keys.add(normalizeText(r.title));
    if (r.quote) keys.add(normalizeText(r.quote));
  }
  return keys;
}

export interface ProofInput {
  vertical_id?: number | null;
  kind?: ProofKind;
  title?: string;
  detail?: string | null;
  quote?: string | null;
  source?: string | null;
  occurred_on?: string | null;
  shareable?: boolean;
  status?: ProofStatus;
}

export function createProof(p: ProofInput & { title: string }): number {
  ensureLibrarySchema();
  const info = db.prepare(
    `INSERT INTO publisher_proofs (user_login, vertical_id, kind, title, detail, quote, source, occurred_on, shareable, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    currentUser(), p.vertical_id ?? null, p.kind ?? "result", p.title.trim(), p.detail ?? null, p.quote ?? null,
    p.source ?? null, p.occurred_on ?? null, p.shareable === false ? 0 : 1, p.status ?? "active",
  );
  return Number(info.lastInsertRowid);
}

export function patchProof(id: number, p: ProofInput): boolean {
  ensureLibrarySchema();
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  const set = (col: string, v: string | number | null) => { fields.push(`${col} = ?`); values.push(v); };
  if ("vertical_id" in p) set("vertical_id", p.vertical_id ?? null);
  if (p.kind) set("kind", p.kind);
  if (typeof p.title === "string" && p.title.trim()) set("title", p.title.trim());
  if ("detail" in p) set("detail", p.detail ?? null);
  if ("source" in p) set("source", p.source ?? null);
  if ("occurred_on" in p) set("occurred_on", p.occurred_on ?? null);
  if ("shareable" in p) set("shareable", p.shareable ? 1 : 0);
  if (p.status) set("status", p.status);
  if (!fields.length) return false;
  fields.push(`updated_at = strftime('%s','now')`);
  values.push(id, currentUser());
  return db.prepare(`UPDATE publisher_proofs SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values).changes > 0;
}

export function deleteProof(id: number): boolean {
  ensureLibrarySchema();
  return db.prepare(`DELETE FROM publisher_proofs WHERE id = ? AND user_login = ?`).run(id, currentUser()).changes > 0;
}

// ── voice samples ─────────────────────────────────────────────────────────

export type SampleListItem = Omit<PublisherSampleRow, "body" | "user_login"> & { preview: string; chars: number };

/** Previews only (first 300 characters): a few hundred imported posts would
 * otherwise be half a megabyte over the slow link. */
export function listSamples(): SampleListItem[] {
  ensureLibrarySchema();
  return db.prepare(
    `SELECT id, vertical_id, substr(body, 1, 300) AS preview, length(body) AS chars, language, source, url, posted_on, created_at
     FROM publisher_samples WHERE user_login = ? ORDER BY COALESCE(posted_on, date(created_at, 'unixepoch')) DESC, id DESC`
  ).all(currentUser()) as SampleListItem[];
}

/** Up to `limit` real posts for the writer to imitate: the topic's own first,
 * then general ones, newest first, in the topic's language when known. */
export function samplesForWriting(verticalId: number, language: string, limit = 6): string[] {
  ensureLibrarySchema();
  const lang = language && language !== "de+en" ? language : null;
  return (db.prepare(
    `SELECT body FROM publisher_samples
     WHERE user_login = ? AND (vertical_id = ? OR vertical_id IS NULL) AND (? IS NULL OR language = ?)
     ORDER BY vertical_id IS NULL, COALESCE(posted_on, date(created_at, 'unixepoch')) DESC LIMIT ?`
  ).all(currentUser(), verticalId, lang, lang, limit) as Array<{ body: string }>).map((r) => r.body.slice(0, 1500));
}

/** Every sample a topic's voice may come from, full text: its own and the
 * general ones, in the topic's language when it has one (de+en takes both).
 * Newest first; publisher-voice.ts ranks them. */
export function samplesForProfile(verticalId: number, language: string): Array<Pick<PublisherSampleRow, "id" | "vertical_id" | "body" | "posted_on" | "created_at">> {
  ensureLibrarySchema();
  const lang = language && language !== "de+en" ? language : null;
  return db.prepare(
    `SELECT id, vertical_id, body, posted_on, created_at FROM publisher_samples
     WHERE user_login = ? AND (vertical_id = ? OR vertical_id IS NULL) AND (? IS NULL OR language = ?)
     ORDER BY COALESCE(posted_on, date(created_at, 'unixepoch')) DESC, id DESC`
  ).all(currentUser(), verticalId, lang, lang) as Array<Pick<PublisherSampleRow, "id" | "vertical_id" | "body" | "posted_on" | "created_at">>;
}

/** Kept proof a topic may draw on: its own items first, then general ones, least used first. */
export function proofsForTopic(verticalId: number): PublisherProofRow[] {
  ensureLibrarySchema();
  return db.prepare(
    `SELECT * FROM publisher_proofs WHERE user_login = ? AND status = 'active' AND (vertical_id = ? OR vertical_id IS NULL)
     ORDER BY vertical_id IS NULL, used_count ASC, created_at DESC`
  ).all(currentUser(), verticalId) as PublisherProofRow[];
}

export function getProofs(ids: number[]): PublisherProofRow[] {
  ensureLibrarySchema();
  if (!ids.length) return [];
  return db.prepare(`SELECT * FROM publisher_proofs WHERE user_login = ? AND id IN (${ids.map(() => "?").join(",")})`)
    .all(currentUser(), ...ids) as PublisherProofRow[];
}

export function markProofsUsed(ids: number[]): void {
  ensureLibrarySchema();
  const stmt = db.prepare(`UPDATE publisher_proofs SET used_count = used_count + 1 WHERE id = ? AND user_login = ?`);
  for (const id of ids) stmt.run(id, currentUser());
}

export function getSample(id: number): PublisherSampleRow | null {
  ensureLibrarySchema();
  return (db.prepare(`SELECT * FROM publisher_samples WHERE id = ? AND user_login = ?`).get(id, currentUser()) as PublisherSampleRow | undefined) ?? null;
}

export function sampleCount(): number {
  ensureLibrarySchema();
  return (db.prepare(`SELECT COUNT(*) AS n FROM publisher_samples WHERE user_login = ?`).get(currentUser()) as { n: number }).n;
}

const DE_WORDS = /\b(und|der|das|nicht|ist|ich|mit|für|ein|eine|auf|wir|du|zu|auch|sich|dass)\b/gi;
const EN_WORDS = /\b(the|and|is|to|of|you|that|with|for|it|this|are|we|on|was|but)\b/gi;
export function guessLanguage(text: string): "de" | "en" {
  const de = text.match(DE_WORDS)?.length ?? 0;
  const en = text.match(EN_WORDS)?.length ?? 0;
  return de > en ? "de" : "en";
}

/** Adds one sample. Returns its id, or null if the same text is already stored. */
export function addSample(s: { body: string; vertical_id?: number | null; source?: string; url?: string | null; posted_on?: string | null }): number | null {
  ensureLibrarySchema();
  const body = s.body.trim();
  const info = db.prepare(
    `INSERT OR IGNORE INTO publisher_samples (user_login, vertical_id, body, language, source, url, posted_on) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(currentUser(), s.vertical_id ?? null, body, guessLanguage(body), s.source ?? "pasted", s.url ?? null, s.posted_on ?? null);
  return info.changes ? Number(info.lastInsertRowid) : null;
}

export function patchSample(id: number, p: { vertical_id?: number | null }): boolean {
  ensureLibrarySchema();
  if (!("vertical_id" in p)) return false;
  return db.prepare(`UPDATE publisher_samples SET vertical_id = ? WHERE id = ? AND user_login = ?`)
    .run(p.vertical_id ?? null, id, currentUser()).changes > 0;
}

export function deleteSample(id: number): boolean {
  ensureLibrarySchema();
  return db.prepare(`DELETE FROM publisher_samples WHERE id = ? AND user_login = ?`).run(id, currentUser()).changes > 0;
}

/** A deleted topic's proof and samples stay, as general (any-topic) items. */
export function detachLibraryFromVertical(verticalId: number): void {
  ensureLibrarySchema();
  db.prepare(`UPDATE publisher_proofs SET vertical_id = NULL WHERE vertical_id = ? AND user_login = ?`).run(verticalId, currentUser());
  db.prepare(`UPDATE publisher_samples SET vertical_id = NULL WHERE vertical_id = ? AND user_login = ?`).run(verticalId, currentUser());
}

// ── LinkedIn export import ────────────────────────────────────────────────

/** RFC 4180 CSV: quoted fields may hold commas, newlines and "" escapes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Imports the owner's posts from LinkedIn's Shares.csv. Reshares without
 * text and very short posts are skipped; posts already stored are counted as
 * skipped too. Throws when the file isn't a Shares.csv. */
export function importLinkedInShares(csv: string): { imported: number; skipped: number } {
  const rows = parseCsv(csv).filter((r) => r.some((f) => f.trim()));
  const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  const bodyCol = header.indexOf("sharecommentary");
  if (bodyCol < 0) throw new Error("That isn't LinkedIn's Shares.csv (no ShareCommentary column).");
  const dateCol = header.indexOf("date");
  const linkCol = header.indexOf("sharelink");
  let imported = 0;
  let skipped = 0;
  for (const r of rows) {
    const body = (r[bodyCol] ?? "").replace(/\r\n/g, "\n").trim();
    if (body.length < 80) { skipped++; continue; }
    const id = addSample({
      body,
      source: "linkedin-export",
      url: linkCol >= 0 ? (r[linkCol] || "").trim() || null : null,
      posted_on: dateCol >= 0 ? (r[dateCol] || "").trim().slice(0, 10) || null : null,
    });
    if (id) imported++; else skipped++;
  }
  return { imported, skipped };
}
