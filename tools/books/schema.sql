-- Where each member stopped in each book: foliate's EPUB CFI (an exact spot
-- in the text that survives a font or screen-size change), how far through
-- the book that is (0 to 1), and the chapter's name for the shelf.
CREATE TABLE IF NOT EXISTS books_reader (
  user_login TEXT NOT NULL,
  book TEXT NOT NULL,
  cfi TEXT NOT NULL,
  fraction REAL NOT NULL DEFAULT 0 CHECK (fraction BETWEEN 0 AND 1),
  chapter TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (user_login, book)
);

-- His notes and highlights in a book: the passage (an EPUB CFI range and its
-- text), what he wrote about it (empty for a plain highlight), and where it
-- sits, so the notes column can list them in reading order.
CREATE TABLE IF NOT EXISTS books_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login TEXT NOT NULL,
  book TEXT NOT NULL,
  cfi TEXT NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  chapter TEXT NOT NULL DEFAULT '',
  fraction REAL NOT NULL DEFAULT 0 CHECK (fraction BETWEEN 0 AND 1),
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS books_notes_member ON books_notes (user_login, book, fraction);

-- His bookmark in each book, one per book like the Quran's: the bookmarked
-- page's first spot and how far through the book it is.
CREATE TABLE IF NOT EXISTS books_bookmarks (
  user_login TEXT NOT NULL,
  book TEXT NOT NULL,
  cfi TEXT NOT NULL,
  fraction REAL NOT NULL DEFAULT 0 CHECK (fraction BETWEEN 0 AND 1),
  saved_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (user_login, book)
);

-- His last four bookmarks in each book, newest first, for the bookmark
-- button's right-click menu (as the Quran keeps them).
CREATE TABLE IF NOT EXISTS books_bookmark_history (
  user_login TEXT NOT NULL,
  book TEXT NOT NULL,
  cfi TEXT NOT NULL,
  fraction REAL NOT NULL DEFAULT 0 CHECK (fraction BETWEEN 0 AND 1),
  saved_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (user_login, book, cfi)
);
-- Bookmarks set before the history existed start it.
INSERT OR IGNORE INTO books_bookmark_history (user_login, book, cfi, fraction, saved_at)
  SELECT user_login, book, cfi, fraction, saved_at FROM books_bookmarks;
