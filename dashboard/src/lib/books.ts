// Books: the shelf (data/books/books.json, one EPUB a book, written by
// tools/books/add-book.py) and where each member stopped in each book.
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Book, BookBookmark, BookNote, BookSpot, BooksOverview } from "../types";

export class BooksError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

interface ShelfEntry extends Omit<Book, "version"> { file?: string }
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The shelf as the add-book script left it, read once; each file's hash is its
 * version. Two places: the public shelf in the repo (also on the public site),
 * and a private one in the data folder, outside git, for books the owner owns but
 * may not publish. Only the owner sees the private ones.
 */
export class BookShelf {
  private books: Book[] = [];
  private files = new Map<string, string>();
  constructor(dir: string, privateDir?: string, private owner: () => string = () => "") {
    this.load(dir, false);
    if (privateDir) this.load(privateDir, true);
  }
  private load(dir: string, isPrivate: boolean): void {
    const list = path.join(dir, "books.json");
    if (!existsSync(list)) return;
    const shelf = JSON.parse(readFileSync(list, "utf8")) as { books: ShelfEntry[] };
    for (const { file, ...entry } of shelf.books) {
      if (!SLUG.test(entry.slug) || this.books.some(b => b.slug === entry.slug && !!b.private === isPrivate)) continue;
      if (!file) {   // a card without the text: cover, a few lines, a link
        this.books.push({ ...entry, version: "", bytes: 0, words: null, noText: true, ...(isPrivate ? { private: true } : {}) });
        continue;
      }
      const full = path.join(dir, path.basename(file));
      if (!existsSync(full)) continue;
      const version = createHash("sha1").update(readFileSync(full)).digest("hex").slice(0, 12);
      this.books.push(isPrivate ? { ...entry, version, private: true } : { ...entry, version });
      this.files.set(entry.slug, full);
    }
  }
  private sees(b: Book, login: string): boolean { return !b.private || login.toLowerCase() === this.owner(); }
  /** What a member sees: his private copy of a book replaces its public card. */
  list(login: string): Book[] {
    const seen = this.books.filter(b => this.sees(b, login));
    return seen.filter(b => !(b.noText && seen.some(o => o !== b && o.slug === b.slug && !o.noText)));
  }
  book(slug: string, login: string): Book | undefined { return this.list(login).find(b => b.slug === slug); }
  has(slug: string, login: string): boolean { return !!this.book(slug, login); }
  file(slug: string, login: string): string | null {
    const b = this.book(slug, login);
    return b && !b.noText ? this.files.get(slug) ?? null : null;
  }
}

const NOTE_COLUMNS = "id, book, cfi, quote, note, chapter, fraction, created_at, updated_at";
const NOTE_MAX = 20000;

export class BooksStore {
  constructor(private db: Database.Database, private shelf: BookShelf) {}

  private onShelf(book: string, login: string): void {
    if (!this.shelf.has(book, login)) throw new BooksError("That book isn't on the shelf.", 404);
  }

  overview(login: string): BooksOverview {
    const spots = this.db.prepare("SELECT book, cfi, fraction, chapter, updated_at FROM books_reader WHERE user_login=? ORDER BY updated_at DESC").all(login) as BookSpot[];
    const bookmarks = this.db.prepare("SELECT book, cfi, fraction, saved_at FROM books_bookmarks WHERE user_login=?").all(login) as BookBookmark[];
    const history = this.db.prepare("SELECT book, cfi, fraction, saved_at FROM books_bookmark_history WHERE user_login=? ORDER BY saved_at DESC, rowid DESC").all(login) as BookBookmark[];
    return {
      books: this.shelf.list(login), spots: spots.filter(s => this.shelf.has(s.book, login)),
      bookmarks: bookmarks.filter(b => this.shelf.has(b.book, login)), bookmarkHistory: history.filter(b => this.shelf.has(b.book, login)),
    };
  }

  /** Puts his one bookmark in a book on a page, or takes it away with a null cfi. */
  setBookmark(login: string, book: string, body: Record<string, unknown>): BookBookmark | null {
    this.onShelf(book, login);
    const { cfi, fraction } = body;
    if (cfi === null) { this.db.prepare("DELETE FROM books_bookmarks WHERE user_login=? AND book=?").run(login, book); return null; }
    if (typeof cfi !== "string" || !cfi.startsWith("epubcfi(") || cfi.length > 2000) throw new BooksError("Send the page as an EPUB CFI.");
    if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) throw new BooksError("Send how far through the book, from 0 to 1.");
    const now = Math.floor(Date.now() / 1000);
    this.db.prepare(`INSERT INTO books_bookmarks (user_login, book, cfi, fraction, saved_at) VALUES (?,?,?,?,?)
      ON CONFLICT(user_login, book) DO UPDATE SET cfi=excluded.cfi, fraction=excluded.fraction, saved_at=excluded.saved_at`).run(login, book, cfi, fraction, now);
    this.db.prepare("INSERT OR REPLACE INTO books_bookmark_history (user_login, book, cfi, fraction, saved_at) VALUES (?,?,?,?,?)").run(login, book, cfi, fraction, now);
    this.db.prepare(`DELETE FROM books_bookmark_history WHERE user_login=? AND book=? AND rowid IN (
      SELECT rowid FROM books_bookmark_history WHERE user_login=? AND book=? ORDER BY saved_at DESC, rowid DESC LIMIT -1 OFFSET 4)`).run(login, book, login, book);
    return { book, cfi, fraction, saved_at: now };
  }

  saveSpot(login: string, book: string, body: Record<string, unknown>): BookSpot {
    this.onShelf(book, login);
    const { cfi, fraction, chapter } = body;
    if (typeof cfi !== "string" || !cfi.startsWith("epubcfi(") || cfi.length > 2000) throw new BooksError("Send the spot as an EPUB CFI.");
    if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) throw new BooksError("Send how far through the book, from 0 to 1.");
    if (chapter !== undefined && (typeof chapter !== "string" || chapter.length > 200)) throw new BooksError("Send the chapter as text up to 200 characters.");
    const now = Math.floor(Date.now() / 1000);
    this.db.prepare(`INSERT INTO books_reader (user_login, book, cfi, fraction, chapter, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(user_login, book) DO UPDATE SET cfi=excluded.cfi, fraction=excluded.fraction, chapter=excluded.chapter, updated_at=excluded.updated_at`)
      .run(login, book, cfi, fraction, (chapter as string | undefined)?.trim() ?? "", now);
    return { book, cfi, fraction, chapter: (chapter as string | undefined)?.trim() ?? "", updated_at: now };
  }

  // ── Notes and highlights, private per member ──────────────────────────
  notes(login: string, book: string): BookNote[] {
    this.onShelf(book, login);
    return this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM books_notes WHERE user_login=? AND book=? ORDER BY fraction, id`).all(login, book) as BookNote[];
  }

  addNote(login: string, book: string, body: Record<string, unknown>): BookNote {
    this.onShelf(book, login);
    const { cfi, quote, note, chapter, fraction } = body;
    if (typeof cfi !== "string" || !cfi.startsWith("epubcfi(") || cfi.length > 2000) throw new BooksError("Send the passage as an EPUB CFI.");
    if (typeof quote !== "string" || !quote.trim() || quote.length > 5000) throw new BooksError("Send the passage's text, up to 5,000 characters.");
    if (note !== undefined && (typeof note !== "string" || note.length > NOTE_MAX)) throw new BooksError("Send the note as text up to 20,000 characters.");
    if (chapter !== undefined && (typeof chapter !== "string" || chapter.length > 200)) throw new BooksError("Send the chapter as text up to 200 characters.");
    if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) throw new BooksError("Send how far through the book, from 0 to 1.");
    const now = Math.floor(Date.now() / 1000);
    const { lastInsertRowid } = this.db.prepare("INSERT INTO books_notes (user_login, book, cfi, quote, note, chapter, fraction, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(login, book, cfi, quote.trim(), (note as string | undefined)?.trim() ?? "", (chapter as string | undefined)?.trim() ?? "", fraction, now, now);
    return this.note(login, Number(lastInsertRowid))!;
  }

  updateNote(login: string, book: string, id: number, body: Record<string, unknown>): BookNote {
    this.onShelf(book, login);
    const { note } = body;
    if (typeof note !== "string" || note.length > NOTE_MAX) throw new BooksError("Send the note as text up to 20,000 characters.");
    const done = this.db.prepare("UPDATE books_notes SET note=?, updated_at=? WHERE id=? AND user_login=? AND book=?").run(note.trim(), Math.floor(Date.now() / 1000), id, login, book);
    if (!done.changes) throw new BooksError("That note is gone.", 404);
    return this.note(login, id)!;
  }

  deleteNote(login: string, book: string, id: number): void {
    this.onShelf(book, login);
    this.db.prepare("DELETE FROM books_notes WHERE id=? AND user_login=? AND book=?").run(id, login, book);
  }

  private note(login: string, id: number): BookNote | undefined {
    return this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM books_notes WHERE id=? AND user_login=?`).get(id, login) as BookNote | undefined;
  }
}
