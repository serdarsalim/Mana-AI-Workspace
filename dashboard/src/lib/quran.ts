import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { parseSurahMeta } from "./quran-meta";
import { AyahFinder, type FindResult } from "./quran-find";
import { QURAN_RECITERS, QURAN_TAJWEED_RULES, QURAN_TRANSLATIONS, type QuranAyah, type QuranBookmarkState, type QuranLayout, type QuranNote, type QuranOverview, type QuranReciter, type QuranRecording, type QuranSurah, type QuranSurahMeta, type QuranTajweed, type QuranTajweedRule, type QuranTajweedSpan, type QuranTranslation, type QuranTranslationId } from "../types";

export class QuranError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

// Tanzil's files sit verbatim in dashboard/data/quran: their licence forbids
// changing the text and asks for the copyright block in every file holding
// it, so this only reads them, and each surah response carries both notices.
const AYAH_LINE = /^(\d{1,3})\|(\d{1,3})\|(.+)$/;
export function parseTanzilText(raw: string): { ayahs: Map<string, string>; notice: string } {
  const ayahs = new Map<string, string>();
  const notice: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = AYAH_LINE.exec(line);
    if (m) ayahs.set(`${Number(m[1])}:${Number(m[2])}`, m[3]!.trim());
    else if (line.startsWith("#")) notice.push(line);
  }
  return { ayahs, notice: notice.join("\n").trim() };
}

export { parseSurahMeta } from "./quran-meta";

// The same file's \`QuranData.Page\` and \`QuranData.Juz\`: the [sura, aya]
// each page of the Madani mushaf (1 to 604) and each juz (1 to 30) starts at,
// each table closed by [115, 1].
export function parseStarts(js: string, table: "Page" | "Juz"): [number, number][] {
  const start = js.indexOf(`QuranData.${table} = [`);
  const end = js.indexOf("];", start);
  if (start < 0 || end < 0) throw new Error(`quran-data.js has no ${table} table`);
  return [...js.slice(start, end).matchAll(/\[\s*(\d+)\s*,\s*(\d+)\s*\]/g)].map(m => [Number(m[1]), Number(m[2])]);
}

// tajweed.json is derived, not Tanzil's: tools/quran/build-tajweed.py builds it
// from cpfair/quran-tajweed (CC BY 4.0) by re-aligning its offsets to this
// text. It records the hash of the text it was aligned to, so a new Tanzil
// file without a rebuild fails here instead of colouring the wrong letters.
export interface TajweedData { rules: QuranTajweedRule[]; spans: QuranTajweedSpan[][]; notice: string }
export function parseTajweed(raw: string, arabicRaw: string, arabic: Map<string, string>): TajweedData {
  const fail = (why: string): never => { throw new Error(`tajweed.json: ${why}; rebuild it with tools/quran/build-tajweed.py`); };
  const data = JSON.parse(raw) as { notice?: unknown; source?: { text_sha256?: unknown }; rules?: unknown; surahs?: unknown };
  if (data.source?.text_sha256 !== createHash("sha256").update(arabicRaw).digest("hex")) fail("aligned to a different quran-uthmani.txt");
  if (typeof data.notice !== "string" || !data.notice) fail("no notice");
  const rules = data.rules;
  if (!Array.isArray(rules) || rules.some(r => !(QURAN_TAJWEED_RULES as readonly unknown[]).includes(r)) || new Set(rules).size !== rules.length) fail("unknown or repeated rules");
  if (!Array.isArray(data.surahs) || data.surahs.length !== 114) fail("needs 114 surahs");
  const surahs = data.surahs as unknown[];
  surahs.forEach((spans, i) => {
    if (!Array.isArray(spans)) fail(`surah ${i + 1} is not a list`);
    for (const span of spans as unknown[]) {
      if (!Array.isArray(span) || span.length !== 4 || !span.every(Number.isInteger)) fail(`surah ${i + 1} has a malformed span`);
      const [ayah, start, end, rule] = span as QuranTajweedSpan;
      const text = arabic.get(`${i + 1}:${ayah}`);
      if (text === undefined || start < 0 || start >= end || end > text.length || rule < 0 || rule >= (rules as unknown[]).length) {
        fail(`span ${JSON.stringify(span)} in surah ${i + 1} is outside its ayah or rules`);
      }
    }
  });
  return { rules: rules as QuranTajweedRule[], spans: surahs as QuranTajweedSpan[][], notice: data.notice as string };
}

// Bump when the surah response changes shape, so browsers drop their
// year-long cached copies along with the version.
const RESPONSE_SHAPE = "3";

interface Loaded {
  version: string;
  surahs: QuranSurahMeta[];
  pageStarts: [number, number][];
  juzStarts: [number, number][];
  arabic: Map<string, string>;
  translation: Map<string, string>;
  // Every offered translation, English included, with its own notice.
  translations: Map<QuranTranslationId, { ayahs: Map<string, string>; notice: string }>;
  notice: string;
  tajweed: TajweedData;
}

export class QuranText {
  private loaded?: Loaded;
  constructor(private dir: string) {}

  private load(): Loaded {
    if (this.loaded) return this.loaded;
    const read = (name: string) => readFileSync(path.join(this.dir, name), "utf8");
    const [arabicRaw, translationRaw, metaRaw, tajweedRaw] = [read("quran-uthmani.txt"), read("en.sahih.txt"), read("quran-data.js"), read("tajweed.json")];
    const surahs = parseSurahMeta(metaRaw);
    const pageStarts = parseStarts(metaRaw, "Page");
    const juzStarts = parseStarts(metaRaw, "Juz");
    const arabic = parseTanzilText(arabicRaw);
    const translation = parseTanzilText(translationRaw);
    const total = surahs.reduce((sum, s) => sum + s.ayahs, 0);
    const otherRaw: string[] = [];
    const translations = new Map<QuranTranslationId, { ayahs: Map<string, string>; notice: string }>();
    for (const t of QURAN_TRANSLATIONS) {
      if (t.id === "en") { translations.set(t.id, translation); continue; }
      const raw = read(`${t.file}.txt`);
      const parsed = parseTanzilText(raw);
      if (parsed.ayahs.size !== total) throw new Error(`Quran translation ${t.file} incomplete: ${parsed.ayahs.size} of ${total} ayahs`);
      otherRaw.push(raw);
      translations.set(t.id, parsed);
    }
    // A bad download (an HTML error page, a truncated file) fails loudly here
    // rather than showing a Quran with missing ayahs.
    if (surahs.length !== 114 || total !== 6236 || arabic.ayahs.size !== total || translation.ayahs.size !== total || pageStarts.length !== 605 || pageStarts[604]![0] !== 115 || juzStarts.length !== 31 || juzStarts[30]![0] !== 115) {
      throw new Error(`Quran data incomplete: ${surahs.length} surahs, ${total} ayahs, ${arabic.ayahs.size} Arabic, ${translation.ayahs.size} translated, ${pageStarts.length - 1} pages`);
    }
    const tajweed = parseTajweed(tajweedRaw, arabicRaw, arabic.ayahs);
    // The version keys the browser's year-long cache: new files, new URLs.
    const version = createHash("sha1").update(arabicRaw).update(translationRaw).update(metaRaw).update(tajweedRaw).update(otherRaw.join("\n")).update(RESPONSE_SHAPE).digest("hex").slice(0, 12);
    this.loaded = { version, surahs, pageStarts, juzStarts, arabic: arabic.ayahs, translation: translation.ayahs, translations, notice: `${arabic.notice}\n\n${translation.notice}`, tajweed };
    return this.loaded;
  }
  get version(): string { return this.load().version; }
  // His favourite recordings (data/quran/recordings/<id>/): one mp3 per ayah,
  // cut from a longer recording by tools/quran/cut-recording.py, and a
  // manifest naming the reciter and the ayahs. Read once; a deploy restarts.
  private recordingsCache?: QuranRecording[];
  recordings(): QuranRecording[] {
    if (this.recordingsCache) return this.recordingsCache;
    const root = path.join(this.dir, "recordings"), out: QuranRecording[] = [];
    for (const id of existsSync(root) ? readdirSync(root) : []) {
      const file = path.join(root, id, "manifest.json");
      if (!/^[a-z0-9-]+$/.test(id) || !existsSync(file)) continue;
      const raw = readFileSync(file, "utf8");
      const m = JSON.parse(raw) as { reciter: string; surah: number; from: number; to: number };
      out.push({ id, reciter: m.reciter, surah: m.surah, from: m.from, to: m.to, version: createHash("sha1").update(raw).digest("hex").slice(0, 12) });
    }
    return (this.recordingsCache = out.sort((x, y) => x.surah - y.surah || x.from - y.from));
  }
  /** The file for one ayah of a recording, or null when the recording doesn't have it. */
  recordingFile(id: string, surah: number, ayah: number): string | null {
    const r = this.recordings().find(r => r.id === id);
    if (!r || r.surah !== surah || ayah < r.from || ayah > r.to) return null;
    return path.join(this.dir, "recordings", id, `${String(surah).padStart(3, "0")}${String(ayah).padStart(3, "0")}.mp3`);
  }
  private finder?: AyahFinder;
  /** Recite to find: the ayah(s) these recited words come from (lib/quran-find.ts). */
  find(heard: string, near?: { surah: number; ayah: number }): FindResult {
    this.finder ??= new AyahFinder(this.load().arabic);
    return this.finder.find(heard, near);
  }
  /** Following along: the ayah he's on now, reciting on from `at`. */
  follow(heard: string, at: { surah: number; ayah: number }): FindResult {
    this.finder ??= new AyahFinder(this.load().arabic);
    return this.finder.follow(heard, at);
  }
  surahs(): QuranSurahMeta[] { return this.load().surahs; }
  ayahCount(surah: number): number { return this.load().surahs[surah - 1]?.ayahs ?? 0; }
  /** Where each mushaf page and juz starts, for reading page by page. */
  layout(): QuranLayout {
    const data = this.load();
    return { version: data.version, pages: data.pageStarts, juz: data.juzStarts };
  }
  surah(n: number): QuranSurah {
    const data = this.load();
    const meta = data.surahs[surahNumber(n) - 1]!;
    const ayahs: QuranAyah[] = [];
    for (let a = 1; a <= meta.ayahs; a++) ayahs.push({ n: a, ar: data.arabic.get(`${meta.n}:${a}`)!, en: data.translation.get(`${meta.n}:${a}`)! });
    return { surah: meta.n, version: data.version, ayahs, notice: data.notice };
  }
  /** One surah in one translation, loaded by the reader when he picks that language. */
  translation(id: unknown, n: number): QuranTranslation {
    const data = this.load();
    const t = QURAN_TRANSLATIONS.find(t => t.id === id);
    if (!t) throw new QuranError("Choose a listed translation.");
    const meta = data.surahs[surahNumber(n) - 1]!, source = data.translations.get(t.id)!;
    const texts: string[] = [];
    for (let a = 1; a <= meta.ayahs; a++) texts.push(source.ayahs.get(`${meta.n}:${a}`)!);
    return { surah: meta.n, id: t.id, version: data.version, texts, notice: source.notice };
  }
  /** One surah's tajweed spans, offsets into the `ar` strings surah() returns. */
  tajweed(n: number): QuranTajweed {
    const data = this.load();
    const surah = surahNumber(n);
    return { surah, version: data.version, rules: data.tajweed.rules, spans: data.tajweed.spans[surah - 1]!, notice: data.tajweed.notice };
  }
}

export function surahNumber(value: unknown): number {
  const n = typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 114) throw new QuranError("Choose a surah from 1 to 114.");
  return n;
}

// Notes and the reading spot are private: the login is explicit on every read
// and write. The store checks ayah numbers against the real surah lengths.
export class QuranStore {
  constructor(private db: Database.Database, private ayahCount: (surah: number) => number) {}

  private ayah(surah: number, value: unknown): number {
    const n = typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : value;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > this.ayahCount(surah)) throw new QuranError(`Surah ${surah} has ayahs 1 to ${this.ayahCount(surah)}.`);
    return n;
  }
  overview(login: string): Omit<QuranOverview, "version" | "surahs" | "recordings" | "qcf"> {
    const reader = this.db.prepare("SELECT surah,ayah,reciter FROM quran_reader WHERE user_login=?").get(login) as { surah: number; ayah: number; reciter: string } | undefined;
    const counts = this.db.prepare("SELECT surah, COUNT(*) AS n FROM quran_notes WHERE user_login=? GROUP BY surah").all(login) as { surah: number; n: number }[];
    return {
      position: reader ? { surah: reader.surah, ayah: reader.ayah } : null,
      reciter: QURAN_RECITERS.some(r => r.id === reader?.reciter) ? reader!.reciter as QuranReciter : QURAN_RECITERS[0].id,
      ...this.bookmarks(login),
      noteCounts: Object.fromEntries(counts.map(c => [c.surah, c.n])),
    };
  }
  notes(login: string, rawSurah: unknown): QuranNote[] {
    const surah = surahNumber(rawSurah);
    return this.db.prepare("SELECT surah,ayah,notes,updated_at FROM quran_notes WHERE user_login=? AND surah=? ORDER BY ayah").all(login, surah) as QuranNote[];
  }
  /** Every note he has, in mushaf order, for finding the ayahs he marked. */
  allNotes(login: string): QuranNote[] {
    return this.db.prepare("SELECT surah,ayah,notes,updated_at FROM quran_notes WHERE user_login=? ORDER BY surah, ayah").all(login) as QuranNote[];
  }
  /** Saves one ayah's note; an empty note removes it. */
  saveNote(login: string, rawSurah: unknown, rawAyah: unknown, body: Record<string, unknown>): QuranNote | null {
    const surah = surahNumber(rawSurah), ayah = this.ayah(surah, rawAyah);
    if (typeof body.notes !== "string" || body.notes.length > 30000) throw new QuranError("A note must be text up to 30,000 characters.");
    const notes = body.notes.trim();
    if (!notes) {
      this.db.prepare("DELETE FROM quran_notes WHERE user_login=? AND surah=? AND ayah=?").run(login, surah, ayah);
      return null;
    }
    this.db.prepare(`INSERT INTO quran_notes(user_login,surah,ayah,notes) VALUES (?,?,?,?)
      ON CONFLICT(user_login,surah,ayah) DO UPDATE SET notes=excluded.notes, updated_at=strftime('%s','now')`).run(login, surah, ayah, notes);
    return this.db.prepare("SELECT surah,ayah,notes,updated_at FROM quran_notes WHERE user_login=? AND surah=? AND ayah=?").get(login, surah, ayah) as QuranNote;
  }
  /** Where he stopped reading and which reciter he picked; both optional. */
  saveReader(login: string, body: Record<string, unknown>): Pick<QuranOverview, "position" | "reciter"> {
    const current = this.overview(login);
    let position = current.position ?? { surah: 1, ayah: 1 };
    if (body.surah !== undefined || body.ayah !== undefined) {
      const surah = surahNumber(body.surah);
      position = { surah, ayah: this.ayah(surah, body.ayah ?? 1) };
    }
    let reciter = current.reciter;
    if (body.reciter !== undefined) {
      if (!QURAN_RECITERS.some(r => r.id === body.reciter)) throw new QuranError("Choose a listed reciter.");
      reciter = body.reciter as QuranReciter;
    }
    this.db.prepare(`INSERT INTO quran_reader(user_login,surah,ayah,reciter) VALUES (?,?,?,?)
      ON CONFLICT(user_login) DO UPDATE SET surah=excluded.surah, ayah=excluded.ayah, reciter=excluded.reciter, updated_at=strftime('%s','now')`).run(login, position.surah, position.ayah, reciter);
    return { position, reciter };
  }
  private bookmarks(login: string): QuranBookmarkState {
    const pin = this.db.prepare("SELECT page FROM quran_pins WHERE user_login=?").get(login) as { page: number } | undefined;
    const bookmarkHistory = this.db.prepare(`SELECT page, saved_at AS savedAt FROM quran_pin_history
      WHERE user_login=? ORDER BY rowid DESC LIMIT 4`).all(login) as QuranBookmarkState["bookmarkHistory"];
    return { pinnedPage: pin?.page ?? null, bookmarkHistory };
  }
  /** Removing the active pin keeps its page in the recovery history. */
  savePin(login: string, body: Record<string, unknown>): QuranBookmarkState {
    const page = body.page;
    if (page !== null && (typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > 604)) throw new QuranError("Pin a page from 1 to 604.");
    return this.db.transaction(() => {
      const current = this.bookmarks(login);
      if (page === current.pinnedPage) return current;
      if (page === null) {
        this.db.prepare("DELETE FROM quran_pins WHERE user_login=?").run(login);
      } else {
        this.db.prepare(`INSERT INTO quran_pins(user_login,page) VALUES (?,?)
          ON CONFLICT(user_login) DO UPDATE SET page=excluded.page, updated_at=strftime('%s','now')`).run(login, page);
        // REPLACE gives a restored page a new rowid, even when saves share a timestamp.
        this.db.prepare("INSERT OR REPLACE INTO quran_pin_history (user_login,page) VALUES (?,?)").run(login, page);
        this.db.prepare(`DELETE FROM quran_pin_history WHERE user_login=? AND rowid IN (
          SELECT rowid FROM quran_pin_history WHERE user_login=? ORDER BY rowid DESC LIMIT -1 OFFSET 4
        )`).run(login, login);
      }
      return this.bookmarks(login);
    }).immediate();
  }
}
