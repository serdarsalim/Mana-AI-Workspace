// Circle tool — relationship memory (a private CRM), ported from Networkia.
//
// Per-user: every row is scoped to currentUser() via user_login, exactly like
// goals and office. Each resident keeps their own people; nothing is shared.
//
// Statements are prepared lazily inside functions (like office/grocery) because
// the circle_* tables are created by the tools framework at startup — AFTER this
// module is first imported, so module-level db.prepare() would run too early.

import { byMonth, lastContact, usualGap } from "./circle-model";
import { db, currentUser, getSetting, setSetting } from "./db";
import { OWNER } from "./owner";
import { localYmd } from "./zone";

const now = () => Math.floor(Date.now() / 1000);

// What the user is currently looking at in the Circle panel, per user. The
// client reports this on open/close; the keeper's live-state reads it so the
// agent always knows which contact is on screen ("see what I see"). In-memory
// + ephemeral by design — a process restart just clears it.
const focusByUser = new Map<string, number | null>();
export function setCircleFocus(personId: number | null): void {
  focusByUser.set(currentUser(), personId);
}
export function getCircleFocus(): number | null {
  return focusByUser.get(currentUser()) ?? null;
}

// The last image the user attached in chat, per user. Lets the keeper set it as
// a contact's photo ("make this Oguz's photo") via the set-photo op, which has
// no way to carry image bytes itself.
const lastImageByUser = new Map<string, string>();
export function setCircleLastImage(absPath: string): void {
  lastImageByUser.set(currentUser(), absPath);
}
export function getCircleLastImage(): string | null {
  return lastImageByUser.get(currentUser()) ?? null;
}

// circle_notes.title was added after the first ship; ALTER it on lazily for
// tables the framework created before the column existed (mirrors office).
let circleSchemaReady = false;
export function ensureCircleSchema(): void {
  if (circleSchemaReady) return;
  try { db.exec(`ALTER TABLE circle_notes ADD COLUMN title TEXT`); } catch { /* exists */ }
  // Multi-circle membership table (mirrors schema.sql for processes started
  // before it existed) + one-time backfill from the legacy single circle_id.
  db.exec(`CREATE TABLE IF NOT EXISTS circle_memberships (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_login  TEXT NOT NULL,
    person_id   INTEGER NOT NULL,
    circle_id   INTEGER NOT NULL,
    created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    UNIQUE (user_login, person_id, circle_id)
  );
  CREATE INDEX IF NOT EXISTS idx_circle_memberships_person ON circle_memberships(person_id);`);
  db.exec(`INSERT OR IGNORE INTO circle_memberships (user_login, person_id, circle_id)
           SELECT user_login, id, circle_id FROM circle_people WHERE circle_id IS NOT NULL`);
  for (const c of ["rhythm_days INTEGER", "wa_name TEXT", "wa_link TEXT", "wa_photo TEXT", "wa_photo_key TEXT", "heard_as TEXT"]) {
    try { db.exec(`ALTER TABLE circle_people ADD COLUMN ${c}`); } catch { /* exists */ }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS circle_touches (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_login  TEXT NOT NULL,
    person_id   INTEGER NOT NULL,
    day         TEXT NOT NULL,
    source      TEXT NOT NULL CHECK (source IN ('whatsapp','calendar')),
    at          INTEGER NOT NULL,
    UNIQUE (user_login, person_id, day, source)
  );
  CREATE INDEX IF NOT EXISTS idx_circle_touches_person ON circle_touches(person_id);`);
  circleSchemaReady = true;
}

// ── Row shapes ───────────────────────────────────────────────────────────────

export interface CircleRow {
  id: number;
  user_login: string;
  name: string;
  sort_order: number;
  active: number;
  created_at: number;
}

export interface PersonRow {
  id: number;
  user_login: string;
  name: string;
  circle_id: number | null;
  photo: string | null;
  title: string | null;
  heard_as: string | null; // how dictation writes their name when it gets it wrong
  company: string | null;
  location: string | null;
  email: string | null;
  phone: string | null;
  tags: string | null; // JSON array
  bio: string | null;
  next_meet_date: string | null;
  next_meet_notify: number;
  last_talked_at: number | null;
  last_met_at: number | null;
  rhythm_days: number | null; // null = the circle's default, 0 = none (circle-model.ts)
  wa_name: string | null; // the WhatsApp name he picked; null = found by itself, "" = not linked
  wa_link: string | null; // the WhatsApp name the days and photo below come from
  wa_photo: string | null; // data URL; shown when he set no photo of his own
  wa_photo_key: string | null;
  created_at: number;
  updated_at: number;
}

export interface FactRow {
  id: number;
  user_login: string;
  person_id: number;
  label: string | null;
  value: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface NoteRow {
  id: number;
  user_login: string;
  person_id: number;
  kind: "talk" | "diary";
  title: string | null;
  body: string;
  occurred_on: string | null;
  created_at: number;
}

export interface ActionRow {
  id: number;
  user_login: string;
  person_id: number;
  body: string;
  done: number;
  created_at: number;
  done_at: number | null;
}

export interface PendingRow {
  id: number;
  user_login: string;
  person_id: number | null;
  person_hint: string | null;
  target_kind: "fact" | "note" | "action" | "meet" | "person";
  suggestion: string;
  payload: string; // JSON
  source: string | null;
  created_at: number;
}

// ── Circles (the user-managed groupings) ───────────────────────────────────────

const DEFAULT_CIRCLES = ["Family", "Friends", "Work", "New"];

// Seed the four starter circles the first time a user touches the tool. Idempotent.
export function ensureCircleDefaults(): void {
  const user = currentUser();
  const n = db.prepare<[string], { c: number }>(
    `SELECT COUNT(*) AS c FROM circle_circles WHERE user_login = ?`,
  ).get(user)?.c ?? 0;
  if (n > 0) return;
  const ins = db.prepare(
    `INSERT OR IGNORE INTO circle_circles (user_login, name, sort_order) VALUES (?, ?, ?)`,
  );
  DEFAULT_CIRCLES.forEach((name, i) => ins.run(user, name, i));
}

export function listCircles(): CircleRow[] {
  ensureCircleDefaults();
  return db.prepare<[string], CircleRow>(
    `SELECT * FROM circle_circles WHERE user_login = ? AND active = 1 ORDER BY sort_order ASC, id ASC`,
  ).all(currentUser());
}

export function createCircle(name: string): number {
  const clean = name.trim();
  const user = currentUser();
  // Re-activate a hidden circle of the same name rather than erroring on UNIQUE.
  const existing = db.prepare<[string, string], CircleRow>(
    `SELECT * FROM circle_circles WHERE user_login = ? AND name = ? COLLATE NOCASE`,
  ).get(user, clean);
  if (existing) {
    if (!existing.active) db.prepare(`UPDATE circle_circles SET active = 1 WHERE id = ?`).run(existing.id);
    return existing.id;
  }
  const maxOrder = db.prepare<[string], { m: number }>(
    `SELECT COALESCE(MAX(sort_order), -1) AS m FROM circle_circles WHERE user_login = ?`,
  ).get(user)?.m ?? -1;
  const info = db.prepare(
    `INSERT INTO circle_circles (user_login, name, sort_order) VALUES (?, ?, ?)`,
  ).run(user, clean, maxOrder + 1);
  return Number(info.lastInsertRowid);
}

export function renameCircle(id: number, name: string): boolean {
  const r = db.prepare(`UPDATE circle_circles SET name = ? WHERE id = ? AND user_login = ?`)
    .run(name.trim(), id, currentUser());
  return r.changes > 0;
}

export function reorderCircles(orderedIds: number[]): void {
  const user = currentUser();
  const upd = db.prepare(`UPDATE circle_circles SET sort_order = ? WHERE id = ? AND user_login = ?`);
  const tx = db.transaction((ids: number[]) => ids.forEach((id, i) => upd.run(i, id, user)));
  tx(orderedIds);
}

// Soft-delete: hide the circle, drop its memberships; people whose primary
// pointed here fall back to their next remaining circle (or null = "New").
export function deleteCircle(id: number): boolean {
  ensureCircleSchema();
  const user = currentUser();
  db.prepare(`DELETE FROM circle_memberships WHERE circle_id = ? AND user_login = ?`).run(id, user);
  db.prepare(
    `UPDATE circle_people SET circle_id = (
       SELECT m.circle_id FROM circle_memberships m
       WHERE m.person_id = circle_people.id AND m.user_login = circle_people.user_login
       ORDER BY m.created_at ASC, m.id ASC LIMIT 1
     ) WHERE circle_id = ? AND user_login = ?`,
  ).run(id, user);
  const r = db.prepare(`UPDATE circle_circles SET active = 0 WHERE id = ? AND user_login = ?`).run(id, user);
  return r.changes > 0;
}

// Resolve a circle name to an id, creating it if it doesn't exist. null/empty
// → the "New" circle if present, else null (unsorted).
export function resolveCircleId(name?: string | null): number | null {
  ensureCircleDefaults();
  const user = currentUser();
  if (!name || !name.trim()) {
    const fresh = db.prepare<[string], CircleRow>(
      `SELECT * FROM circle_circles WHERE user_login = ? AND name = 'New' COLLATE NOCASE AND active = 1`,
    ).get(user);
    return fresh ? fresh.id : null;
  }
  const clean = name.trim();
  const existing = db.prepare<[string, string], CircleRow>(
    `SELECT * FROM circle_circles WHERE user_login = ? AND name = ? COLLATE NOCASE AND active = 1`,
  ).get(user, clean);
  if (existing) return existing.id;
  return createCircle(clean);
}

// ── Memberships (a person can sit in several circles) ──────────────────────────
// circle_people.circle_id remains the "primary" circle so keeper verbs and
// older callers keep working; these helpers keep it pointing at a real member.

export function listCircleIds(personId: number): number[] {
  ensureCircleSchema();
  return db.prepare<[number, string], { circle_id: number }>(
    `SELECT circle_id FROM circle_memberships WHERE person_id = ? AND user_login = ? ORDER BY created_at ASC, id ASC`,
  ).all(personId, currentUser()).map((r) => r.circle_id);
}

export function addPersonToCircle(personId: number, circleId: number): void {
  ensureCircleSchema();
  db.prepare(`INSERT OR IGNORE INTO circle_memberships (user_login, person_id, circle_id) VALUES (?, ?, ?)`)
    .run(currentUser(), personId, circleId);
  const p = getPerson(personId);
  if (p && p.circle_id == null) {
    db.prepare(`UPDATE circle_people SET circle_id = ?, updated_at = strftime('%s','now') WHERE id = ?`).run(circleId, personId);
  }
}

export function removePersonFromCircle(personId: number, circleId: number): void {
  ensureCircleSchema();
  db.prepare(`DELETE FROM circle_memberships WHERE person_id = ? AND circle_id = ? AND user_login = ?`)
    .run(personId, circleId, currentUser());
  const p = getPerson(personId);
  if (p && p.circle_id === circleId) {
    const next = listCircleIds(personId)[0] ?? null;
    db.prepare(`UPDATE circle_people SET circle_id = ?, updated_at = strftime('%s','now') WHERE id = ?`).run(next, personId);
  }
}

// ── People ─────────────────────────────────────────────────────────────────────

export interface CreatePersonArgs {
  name: string;
  circle?: string | null;
  photo?: string | null;
  title?: string | null;
  company?: string | null;
  location?: string | null;
  email?: string | null;
  phone?: string | null;
  tags?: string[] | null;
  bio?: string | null;
}

/** How often he's in touch with somebody: on how many of the last 30 days, and every how many days it normally is. */
interface InTouch { contact_days: number; usual_days: number | null }
export type PersonListRow = PersonRow & InTouch & { circle_ids: number[]; last_note: string | null };

// last_talked_at and last_met_at as he sees them: the later of what's on the row (his notes, what he set) and the
// days WhatsApp and the calendar know of. Joined on read, so unlinking somebody takes the wrong days away again.
const TOUCHED = `(SELECT MAX(t.at) FROM circle_touches t WHERE t.person_id = p.id AND t.user_login = p.user_login AND t.source = 'whatsapp') AS wa_at,
                 (SELECT MAX(t.at) FROM circle_touches t WHERE t.person_id = p.id AND t.user_login = p.user_login AND t.source = 'calendar') AS cal_at`;
type Touched = { wa_at: number | null; cal_at: number | null };
function withTouches<T extends PersonRow>({ wa_at, cal_at, ...p }: T & Touched): Omit<T & Touched, "wa_at" | "cal_at"> {
  return { ...p, last_talked_at: Math.max(p.last_talked_at ?? 0, wa_at ?? 0) || null, last_met_at: Math.max(p.last_met_at ?? 0, cal_at ?? 0) || null };
}

export function listPeople(circleName?: string | null): PersonListRow[] {
  ensureCircleDefaults();
  ensureCircleSchema();
  const user = currentUser();
  type Row = PersonRow & Touched & { circle_ids_csv: string | null; last_note: string | null };
  const days = touchDays();
  const withIds = (rows: Row[]): PersonListRow[] =>
    rows.map(({ circle_ids_csv, last_note, ...p }) => ({
      ...withTouches(p),
      ...inTouch(days.get(p.id)),
      circle_ids: circle_ids_csv ? circle_ids_csv.split(",").map(Number) : [],
      last_note: last_note?.trim().split("\n")[0]!.slice(0, 120) ?? null,
    }));
  const idsSub = `(SELECT GROUP_CONCAT(circle_id) FROM (SELECT m.circle_id FROM circle_memberships m
                   WHERE m.person_id = p.id AND m.user_login = p.user_login ORDER BY m.created_at ASC, m.id ASC)) AS circle_ids_csv,
                  (SELECT n.body FROM circle_notes n WHERE n.person_id = p.id AND n.user_login = p.user_login
                   ORDER BY COALESCE(n.occurred_on, date(n.created_at, 'unixepoch')) DESC, n.created_at DESC LIMIT 1) AS last_note`;
  if (circleName && circleName.trim()) {
    const cid = db.prepare<[string, string], CircleRow>(
      `SELECT * FROM circle_circles WHERE user_login = ? AND name = ? COLLATE NOCASE`,
    ).get(user, circleName.trim())?.id ?? -1;
    return withIds(db.prepare<[string, number], Row>(
      `SELECT p.*, ${idsSub}, ${TOUCHED} FROM circle_people p WHERE p.user_login = ?
       AND EXISTS (SELECT 1 FROM circle_memberships m WHERE m.person_id = p.id AND m.circle_id = ?)
       ORDER BY p.name COLLATE NOCASE ASC`,
    ).all(user, cid));
  }
  return withIds(db.prepare<[string], Row>(
    `SELECT p.*, ${idsSub}, ${TOUCHED} FROM circle_people p WHERE p.user_login = ? ORDER BY p.name COLLATE NOCASE ASC`,
  ).all(user));
}

export function getPerson(id: number): PersonRow | undefined {
  ensureCircleSchema();
  const row = db.prepare<[number, string], PersonRow & Touched>(
    `SELECT p.*, ${TOUCHED} FROM circle_people p WHERE p.id = ? AND p.user_login = ?`,
  ).get(id, currentUser());
  return row && withTouches(row);
}

// Case-insensitive best-effort lookup by name — used by the keeper / harvest to
// attribute a mention. Returns the single match, or null if 0 or >1 (ambiguous).
export function findPersonByName(name: string): PersonRow | null {
  const matches = db.prepare<[string, string], PersonRow>(
    `SELECT * FROM circle_people WHERE user_login = ? AND name LIKE ? COLLATE NOCASE`,
  ).all(currentUser(), `%${name.trim()}%`);
  return matches.length === 1 ? matches[0]! : null;
}

export function createPerson(args: CreatePersonArgs): number {
  ensureCircleSchema();
  const user = currentUser();
  const circleId = resolveCircleId(args.circle);
  const info = db.prepare(
    `INSERT INTO circle_people (user_login, name, circle_id, photo, title, company, location, email, phone, tags, bio)
     VALUES (@user_login, @name, @circle_id, @photo, @title, @company, @location, @email, @phone, @tags, @bio)`,
  ).run({
    user_login: user,
    name: args.name.trim(),
    circle_id: circleId,
    photo: args.photo ?? null,
    title: args.title ?? null,
    company: args.company ?? null,
    location: args.location ?? null,
    email: args.email ?? null,
    phone: args.phone ?? null,
    tags: args.tags && args.tags.length ? JSON.stringify(args.tags) : null,
    bio: args.bio ?? null,
  });
  const personId = Number(info.lastInsertRowid);
  if (circleId != null) {
    db.prepare(`INSERT OR IGNORE INTO circle_memberships (user_login, person_id, circle_id) VALUES (?, ?, ?)`)
      .run(user, personId, circleId);
  }
  return personId;
}

type PersonPatch = Partial<Pick<PersonRow,
  "name" | "circle_id" | "photo" | "title" | "heard_as" | "company" | "location" | "email" | "phone" | "tags" | "bio" |
  "next_meet_date" | "next_meet_notify" | "last_talked_at" | "last_met_at" | "rhythm_days" | "wa_name">>;

export function patchPerson(id: number, patch: PersonPatch): boolean {
  ensureCircleSchema();
  // Setting circle_id directly (keeper's set-circle verb) keeps its historical
  // "move" meaning: the old primary membership is swapped for the new one.
  // Adding without removing goes through addPersonToCircle instead.
  if ("circle_id" in patch) {
    const before = getPerson(id);
    if (before) {
      if (before.circle_id != null && before.circle_id !== patch.circle_id) {
        db.prepare(`DELETE FROM circle_memberships WHERE person_id = ? AND circle_id = ? AND user_login = ?`)
          .run(id, before.circle_id, currentUser());
      }
      if (patch.circle_id != null) {
        db.prepare(`INSERT OR IGNORE INTO circle_memberships (user_login, person_id, circle_id) VALUES (?, ?, ?)`)
          .run(currentUser(), id, patch.circle_id);
      }
    }
  }
  const cols = [
    "name", "circle_id", "photo", "title", "heard_as", "company", "location", "email", "phone",
    "tags", "bio", "next_meet_date", "next_meet_notify", "last_talked_at", "last_met_at", "rhythm_days", "wa_name",
  ] as const;
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const k of cols) {
    if (k in patch) { fields.push(`${k} = ?`); values.push((patch[k] as string | number | null) ?? null); }
  }
  if (!fields.length) return false;
  fields.push(`updated_at = strftime('%s','now')`);
  values.push(id, currentUser());
  const r = db.prepare(`UPDATE circle_people SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values);
  return r.changes > 0;
}

export function deletePerson(id: number): boolean {
  ensureCircleSchema();
  const user = currentUser();
  const tables = ["circle_facts", "circle_notes", "circle_actions", "circle_pending", "circle_memberships", "circle_touches"];
  // The clients they work at (lib/clients.ts): the office tool's table, so it may not be there.
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'office_client_people'`).get()) tables.push("office_client_people");
  const tx = db.transaction(() => {
    for (const t of tables) {
      db.prepare(`DELETE FROM ${t} WHERE person_id = ? AND user_login = ?`).run(id, user);
    }
    return db.prepare(`DELETE FROM circle_people WHERE id = ? AND user_login = ?`).run(id, user).changes;
  });
  return (tx() as number) > 0;
}

// ── What WhatsApp and the calendar know (circle-sync.ts) ─────────────────────

export type LinkablePerson = Pick<PersonRow, "id" | "name" | "email" | "phone" | "wa_name" | "wa_link" | "wa_photo_key">;

// Email and phone often sit among the details, under that label, rather than in their own field.
const detail = (label: "email" | "phone"): string =>
  `(SELECT f.value FROM circle_facts f WHERE f.person_id = p.id AND f.user_login = p.user_login AND lower(trim(f.label)) = '${label}' ORDER BY f.id LIMIT 1)`;

export function linkablePeople(): LinkablePerson[] {
  ensureCircleSchema();
  return db.prepare<[string], LinkablePerson>(
    `SELECT id, name, COALESCE(email, ${detail("email")}) AS email, COALESCE(phone, ${detail("phone")}) AS phone, wa_name, wa_link, wa_photo_key
     FROM circle_people p WHERE user_login = ?`,
  ).all(currentUser());
}

export type CirclePerson = Pick<PersonRow, "id" | "name" | "title" | "company" | "phone" | "wa_name" | "wa_link">;

/** Everybody, as Mana looks for them in a WhatsApp chat (whatsapp-people.ts). */
export function circlePeople(): CirclePerson[] {
  ensureCircleSchema();
  return db.prepare<[string], CirclePerson>(
    `SELECT id, name, title, company, COALESCE(phone, ${detail("phone")}) AS phone, wa_name, wa_link FROM circle_people p WHERE user_login = ? ORDER BY id`,
  ).all(currentUser());
}

/** Notes the days they were in touch (day → its last time). link, for WhatsApp: the name they come from. Another name
 *  than before, or null, first takes away what the old one brought. Returns whether anything changed. */
export function saveTouches(personId: number, source: "whatsapp" | "calendar", link: string | null | undefined, days: Map<string, number>): boolean {
  ensureCircleSchema();
  const user = currentUser();
  let changed = false;
  db.transaction(() => {
    if (link !== undefined) {
      const was = db.prepare<[number, string], { wa_link: string | null }>(`SELECT wa_link FROM circle_people WHERE id = ? AND user_login = ?`).get(personId, user);
      if (!was) return;
      if (was.wa_link !== link) {
        db.prepare(`DELETE FROM circle_touches WHERE person_id = ? AND user_login = ? AND source = 'whatsapp'`).run(personId, user);
        db.prepare(`UPDATE circle_people SET wa_link = ?, wa_photo = NULL, wa_photo_key = NULL WHERE id = ? AND user_login = ?`).run(link, personId, user);
        changed = true;
      }
    }
    const put = db.prepare(`INSERT INTO circle_touches (user_login, person_id, day, source, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_login, person_id, day, source) DO UPDATE SET at = excluded.at WHERE excluded.at > at`);
    for (const [day, at] of days) if (put.run(user, personId, day, source, at).changes) changed = true;
  })();
  return changed;
}

export function setWhatsappPhoto(personId: number, key: string, photo: string): void {
  db.prepare(`UPDATE circle_people SET wa_photo = ?, wa_photo_key = ? WHERE id = ? AND user_login = ?`).run(photo, key, personId, currentUser());
}

/** The days he was in touch with each person, oldest first: WhatsApp, the calendar, his notes about a talk, and the last
 *  time he set himself. */
function touchDays(personId?: number): Map<number, string[]> {
  ensureCircleSchema();
  const rows = db.prepare<{ user: string; id: number | null }, { id: number; day: string | null; at: number }>(
    `SELECT * FROM (
       SELECT person_id AS id, day, at FROM circle_touches WHERE user_login = @user
       UNION ALL SELECT person_id, occurred_on, created_at FROM circle_notes WHERE user_login = @user AND kind = 'talk'
       UNION ALL SELECT id, NULL, last_talked_at FROM circle_people WHERE user_login = @user AND last_talked_at > 0
       UNION ALL SELECT id, NULL, last_met_at FROM circle_people WHERE user_login = @user AND last_met_at > 0)
     WHERE @id IS NULL OR id = @id`,
  ).all({ user: currentUser(), id: personId ?? null });
  const days = new Map<number, Set<string>>();
  for (const r of rows) {
    const set = days.get(r.id) ?? new Set<string>();
    days.set(r.id, set.add(r.day ?? localYmd(r.at, OWNER.timeZone)));
  }
  return new Map([...days].map(([id, set]) => [id, [...set].sort()]));
}
function inTouch(days: readonly string[] = []): InTouch {
  const since = localYmd(now() - 29 * 86400, OWNER.timeZone);
  return { contact_days: days.filter((d) => d >= since).length, usual_days: usualGap(days) };
}

// ── Facts ──────────────────────────────────────────────────────────────────────

export function listFacts(personId: number): FactRow[] {
  return db.prepare<[number, string], FactRow>(
    `SELECT * FROM circle_facts WHERE person_id = ? AND user_login = ? ORDER BY (label IS NULL), sort_order ASC, id ASC`,
  ).all(personId, currentUser());
}

// Reconcile-on-label: if a labeled fact already exists for this person, update
// it rather than stacking a duplicate. Unlabeled facts (bullets) always append.
export function addFact(personId: number, value: string, label?: string | null): number {
  const user = currentUser();
  const clean = value.trim();
  if (label && label.trim()) {
    const existing = db.prepare<[number, string, string], FactRow>(
      `SELECT * FROM circle_facts WHERE person_id = ? AND user_login = ? AND label = ? COLLATE NOCASE`,
    ).get(personId, user, label.trim());
    if (existing) {
      db.prepare(`UPDATE circle_facts SET value = ?, updated_at = strftime('%s','now') WHERE id = ?`).run(clean, existing.id);
      return existing.id;
    }
  }
  const info = db.prepare(
    `INSERT INTO circle_facts (user_login, person_id, label, value) VALUES (?, ?, ?, ?)`,
  ).run(user, personId, label && label.trim() ? label.trim() : null, clean);
  return Number(info.lastInsertRowid);
}

export function updateFact(id: number, patch: { label?: string | null; value?: string }): boolean {
  const fields: string[] = [];
  const values: Array<string | null> = [];
  if ("label" in patch) { fields.push("label = ?"); values.push(patch.label?.trim() || null); }
  if ("value" in patch && patch.value !== undefined) { fields.push("value = ?"); values.push(patch.value.trim()); }
  if (!fields.length) return false;
  fields.push("updated_at = strftime('%s','now')");
  values.push(String(id), currentUser());
  return db.prepare(`UPDATE circle_facts SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values).changes > 0;
}

export function deleteFact(id: number): boolean {
  return db.prepare(`DELETE FROM circle_facts WHERE id = ? AND user_login = ?`).run(id, currentUser()).changes > 0;
}

// ── Notes (interactions + diary) ────────────────────────────────────────────────

export function listNotes(personId: number): NoteRow[] {
  ensureCircleSchema();
  return db.prepare<[number, string], NoteRow>(
    `SELECT * FROM circle_notes WHERE person_id = ? AND user_login = ?
     ORDER BY COALESCE(occurred_on, date(created_at, 'unixepoch')) DESC, created_at DESC`,
  ).all(personId, currentUser());
}

export function addNote(personId: number, body: string, kind: "talk" | "diary" = "talk", occurredOn?: string | null, title?: string | null): number {
  ensureCircleSchema();
  const user = currentUser();
  const info = db.prepare(
    `INSERT INTO circle_notes (user_login, person_id, kind, title, body, occurred_on) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(user, personId, kind, title && title.trim() ? title.trim() : null, body.trim(),
    occurredOn && /^\d{4}-\d{2}-\d{2}$/.test(occurredOn) ? occurredOn : null);
  // A 'talk' note means contact happened: on its own day, and never earlier than what's already known.
  if (kind === "talk") {
    const at = occurredOn && /^\d{4}-\d{2}-\d{2}$/.test(occurredOn) ? Math.min(now(), Math.floor(Date.parse(`${occurredOn}T12:00:00Z`) / 1000)) : now();
    db.prepare(`UPDATE circle_people SET last_talked_at = MAX(COALESCE(last_talked_at, 0), ?), updated_at = strftime('%s','now') WHERE id = ? AND user_login = ?`)
      .run(at, personId, user);
  }
  return Number(info.lastInsertRowid);
}

export function updateNote(id: number, patch: { title?: string | null; body?: string; kind?: "talk" | "diary"; occurred_on?: string | null }): boolean {
  ensureCircleSchema();
  const fields: string[] = [];
  const values: Array<string | null> = [];
  if ("title" in patch) { fields.push("title = ?"); values.push(patch.title?.trim() || null); }
  if ("body" in patch && patch.body !== undefined) { fields.push("body = ?"); values.push(patch.body.trim()); }
  if ("kind" in patch && patch.kind) { fields.push("kind = ?"); values.push(patch.kind); }
  if ("occurred_on" in patch) { fields.push("occurred_on = ?"); values.push(patch.occurred_on || null); }
  if (!fields.length) return false;
  values.push(String(id), currentUser());
  return db.prepare(`UPDATE circle_notes SET ${fields.join(", ")} WHERE id = ? AND user_login = ?`).run(...values).changes > 0;
}

export function deleteNote(id: number): boolean {
  return db.prepare(`DELETE FROM circle_notes WHERE id = ? AND user_login = ?`).run(id, currentUser()).changes > 0;
}

// ── Action items ─────────────────────────────────────────────────────────────────

export function listActions(personId: number): ActionRow[] {
  return db.prepare<[number, string], ActionRow>(
    `SELECT * FROM circle_actions WHERE person_id = ? AND user_login = ? ORDER BY done ASC, created_at DESC`,
  ).all(personId, currentUser());
}

/** Everything he still owes somebody, oldest first. */
export function listOpenActions(): Array<Pick<ActionRow, "id" | "person_id" | "body">> {
  return db.prepare<[string], Pick<ActionRow, "id" | "person_id" | "body">>(
    `SELECT id, person_id, body FROM circle_actions WHERE user_login = ? AND done = 0 ORDER BY created_at ASC, id ASC`,
  ).all(currentUser());
}

// People with at least one open action — the "needs you" view.
export function peopleWithOpenActions(): Array<{ person: PersonRow; open: number }> {
  const user = currentUser();
  const rows = db.prepare<[string], { person_id: number; open: number }>(
    `SELECT person_id, COUNT(*) AS open FROM circle_actions WHERE user_login = ? AND done = 0 GROUP BY person_id`,
  ).all(user);
  const out: Array<{ person: PersonRow; open: number }> = [];
  for (const r of rows) {
    const p = getPerson(r.person_id);
    if (p) out.push({ person: p, open: r.open });
  }
  return out;
}

export function addAction(personId: number, body: string): number {
  const info = db.prepare(
    `INSERT INTO circle_actions (user_login, person_id, body) VALUES (?, ?, ?)`,
  ).run(currentUser(), personId, body.trim());
  return Number(info.lastInsertRowid);
}

export function updateActionBody(id: number, body: string): boolean {
  return db.prepare(
    `UPDATE circle_actions SET body = ? WHERE id = ? AND user_login = ?`,
  ).run(body.trim(), id, currentUser()).changes > 0;
}

export function setActionDone(id: number, done: boolean): boolean {
  return db.prepare(
    `UPDATE circle_actions SET done = ?, done_at = ? WHERE id = ? AND user_login = ?`,
  ).run(done ? 1 : 0, done ? now() : null, id, currentUser()).changes > 0;
}

export function deleteAction(id: number): boolean {
  return db.prepare(`DELETE FROM circle_actions WHERE id = ? AND user_login = ?`).run(id, currentUser()).changes > 0;
}

// ── Pending confirm queue ─────────────────────────────────────────────────────────

export interface CreatePendingArgs {
  targetKind: PendingRow["target_kind"];
  suggestion: string;
  payload: Record<string, unknown>;
  personId?: number | null;
  personHint?: string | null;
  source?: string | null;
}

export function listPending(): PendingRow[] {
  return db.prepare<[string], PendingRow>(
    `SELECT * FROM circle_pending WHERE user_login = ? ORDER BY created_at ASC`,
  ).all(currentUser());
}

export function countPending(): number {
  return db.prepare<[string], { c: number }>(
    `SELECT COUNT(*) AS c FROM circle_pending WHERE user_login = ?`,
  ).get(currentUser())?.c ?? 0;
}

export function createPending(args: CreatePendingArgs): number {
  const info = db.prepare(
    `INSERT INTO circle_pending (user_login, person_id, person_hint, target_kind, suggestion, payload, source)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    currentUser(),
    args.personId ?? null,
    args.personHint ?? null,
    args.targetKind,
    args.suggestion.trim(),
    JSON.stringify(args.payload ?? {}),
    args.source ?? null,
  );
  return Number(info.lastInsertRowid);
}

export function deletePending(id: number): boolean {
  return db.prepare(`DELETE FROM circle_pending WHERE id = ? AND user_login = ?`).run(id, currentUser()).changes > 0;
}

// ── Suggested-contact harvest support ─────────────────────────────────────────
// The nightly harvest (scripts/circle-harvest.ts) stages "you keep mentioning
// this person — add them?" proposals as person-kind pending rows. These helpers
// keep the harvest from re-suggesting people you've already waved off, and let
// the notification producer see what's waiting.

const ignoreKey = () => `user:${currentUser()}:circle.suggest_ignored`;
function normName(s: string): string { return s.trim().toLowerCase().replace(/\s+/g, " "); }

export function ignoredSuggestNames(): string[] {
  try { const a = JSON.parse(getSetting(ignoreKey()) || "[]"); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
}
export function ignoreSuggestName(name: string): void {
  const clean = normName(name);
  if (!clean) return;
  const set = new Set(ignoredSuggestNames().map(normName));
  set.add(clean);
  setSetting(ignoreKey(), JSON.stringify([...set]));
}

// Somebody in a WhatsApp chat who may be a person in Circles (whatsapp-people.ts): his yes puts label and value on
// their page, his no is kept so it's asked once.
const SAME_SOURCE = "whatsapp-same";
const sameKey = () => `user:${currentUser()}:circle.same_ignored`;
const sameNo = (): string[] => { try { const a = JSON.parse(getSetting(sameKey()) || "[]"); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
const sameOf = (personId: number | null, payload: string): string => `${personId}:${payload}`;

export function suggestSame(personId: number, suggestion: string, label: string, value: string): void {
  const payload = JSON.stringify({ label, value });
  if (sameNo().includes(sameOf(personId, payload)) || listPending().some((r) => r.source === SAME_SOURCE && r.person_id === personId && r.payload === payload)) return;
  createPending({ targetKind: "fact", personId, suggestion, payload: { label, value }, source: SAME_SOURCE });
}

// Person-kind proposals waiting in the confirm queue (drives the bell + review).
export function listPersonSuggestions(): PendingRow[] {
  return db.prepare<[string], PendingRow>(
    `SELECT * FROM circle_pending WHERE user_login = ? AND target_kind = 'person' ORDER BY created_at ASC`,
  ).all(currentUser());
}

// Reject a proposal. A waved-off person-suggestion also lands on the ignore
// list so the next harvest won't surface them again. Other kinds just clear.
export function rejectPending(id: number): boolean {
  const row = db.prepare<[number, string], PendingRow>(
    `SELECT * FROM circle_pending WHERE id = ? AND user_login = ?`,
  ).get(id, currentUser());
  if (!row) return false;
  if (row.target_kind === "person") {
    let payloadName = "";
    try { payloadName = String((JSON.parse(row.payload) as { name?: string }).name ?? ""); } catch { /* tolerate */ }
    const name = payloadName || row.person_hint || "";
    if (name) ignoreSuggestName(name);
  }
  if (row.source === SAME_SOURCE) setSetting(sameKey(), JSON.stringify([...sameNo(), sameOf(row.person_id, row.payload)].slice(-500)));
  return deletePending(id);
}

// Apply a pending proposal to the real tables, then clear it. An explicit
// personId overrides the stored one (used to resolve ambiguous attribution).
export function confirmPending(id: number, personIdOverride?: number | null): boolean {
  const row = db.prepare<[number, string], PendingRow>(
    `SELECT * FROM circle_pending WHERE id = ? AND user_login = ?`,
  ).get(id, currentUser());
  if (!row) return false;
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(row.payload) as Record<string, unknown>; } catch { /* tolerate */ }
  const personId = personIdOverride ?? row.person_id;

  if (row.target_kind === "person") {
    createPerson({
      name: String(payload.name ?? row.person_hint ?? "Unknown"),
      circle: (payload.circle as string) ?? null,
      company: (payload.company as string) ?? null,
      title: (payload.title as string) ?? null,
    });
  } else if (personId != null) {
    switch (row.target_kind) {
      case "fact":
        addFact(personId, String(payload.value ?? ""), (payload.label as string) ?? null);
        break;
      case "note":
        addNote(personId, String(payload.body ?? ""), payload.kind === "diary" ? "diary" : "talk", (payload.date as string) ?? null, (payload.title as string) ?? null);
        break;
      case "action":
        addAction(personId, String(payload.body ?? ""));
        break;
      case "meet":
        patchPerson(personId, { next_meet_date: (payload.date as string) ?? null });
        break;
    }
  } else {
    return false; // needs attribution but none provided
  }
  deletePending(id);
  return true;
}

// ── Composite read for the panel ────────────────────────────────────────────────

export interface PersonDetail extends PersonRow, InTouch {
  circle_name: string | null;
  circles: Array<{ id: number; name: string }>;
  circle_ids: number[]; // the same circles, as the list gives them
  facts: FactRow[];
  notes: NoteRow[];
  actions: ActionRow[];
  months: Array<{ month: string; days: number }>; // the days they were in touch, for each of the last 12 months
}

export function getPersonDetail(id: number): PersonDetail | null {
  const p = getPerson(id);
  if (!p) return null;
  const circle = p.circle_id
    ? db.prepare<[number], CircleRow>(`SELECT * FROM circle_circles WHERE id = ?`).get(p.circle_id)
    : null;
  const byId = new Map(listCircles().map((c) => [c.id, c.name]));
  const circles = listCircleIds(id)
    .filter((cid) => byId.has(cid))
    .map((cid) => ({ id: cid, name: byId.get(cid)! }));
  const days = touchDays(id).get(id) ?? [];
  return {
    ...p,
    circle_name: circle?.name ?? null,
    circles,
    circle_ids: circles.map((c) => c.id),
    facts: listFacts(id),
    notes: listNotes(id),
    actions: listActions(id),
    ...inTouch(days),
    months: byMonth(days, localYmd(now(), OWNER.timeZone)),
  };
}

/** The catch-ups he planned that need a word: today's, and the ones whose day passed without them being in touch since. */
export function nextMeetsDue(today: string): Array<{ id: number; name: string; date: string }> {
  return db.prepare<[string, string], { id: number; name: string; date: string }>(
    `SELECT id, name, next_meet_date AS date FROM circle_people
     WHERE user_login = ? AND next_meet_notify = 1 AND next_meet_date IS NOT NULL AND next_meet_date <= ?
     ORDER BY next_meet_date ASC`,
  ).all(currentUser(), today).filter(({ id, date }) => {
    const last = lastContact(getPerson(id)!);
    return date === today || !last || localYmd(last, OWNER.timeZone) < date;
  });
}
