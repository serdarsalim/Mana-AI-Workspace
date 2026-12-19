<!-- doc-mode: overwrite -->
# Books

Mana's reader for the owner's public-domain classics. Opens from the Tools grid
and can be pinned to the sidebar. Every member gets it; each member's reading
spot is private. Why it is built this way: docs/decisions/0020-books-reader.md.

## Behaviour

- Books opens on the book read last, at the page left. Books still under
  copyright can sit on the shelf as cards: the cover, a few lines about the
  book and a link, no text (Fight Club, About a Boy). The arrow in the
  header goes to the shelf: one cover per book, with the chapter he is in.
- Laid out like the Quran reader. Left: one search box (text in the whole
  book, a chapter like "two 6", or a page like "p 120") over the contents.
  When a line isn't in the book word for word, it lists the closest
  passages: most of the words near each other, forgiving spelling and
  dialect, rare words counting more;
  the panel button opens it as a drawer over the page. Middle: one page at a time, no frame, the
  page turner right under it with the page number (type one to jump). Pages
  are the engine's 1,500-character slices, so page 47 is the same passage at
  any font size. No percent and no minutes left: reading isn't a race.
- Right-click on the page: Ask Mana, Add note, Highlight, Copy, Bookmark
  this page (with no selection: Ask Mana about this page). On touch, a
  selection shows Ask, Note and Highlight instead.
- Contents and notes are drawers over the page, never columns beside it, so
  opening one never moves or narrows the page (the owner's call). Both start
  closed; a tap on the page or Escape closes them.
- Notes open in the right drawer: the notes button, a new note, or a click
  on a highlight. Each shows the passage, his note, its
  chapter and page; searchable; delete has Undo.
- One bookmark per book, as in the Quran: filled with a ribbon on its page,
  and elsewhere the button shows its page number to jump back. Right-click,
  Shift+F10 or a long press on it lists his last four bookmarks in the
  book; picking one moves the bookmark there and opens that page.
- A book in two languages (Kafka: German and English) is one cover on the
  shelf, showing the edition read last. The DE/EN button in the header, like
  the Quran's ع/EN, opens the other edition in the same chapter, as far into
  it; translations don't match line for line, so it lands within a page or
  two. Spots, notes and bookmarks stay per edition.
- The T button sets the look, kept per device (Sepia until he picks one,
  the owner's call): Auto (Mana's own page, no
  colour of its own), Paper, Sepia or Night (near-black, not pure black);
  serif or sans; text size.
- Ask Mana opens the chat with the passage quoted and the book, chapter and
  page, so Mana keeps to what he already knows. Not on the public site.
- The spot saves about a second after each page turn and when the page
  closes, as an EPUB CFI, so it survives a font or window change.

## Adding a book

Classics only, public domain where the site is hosted, unless the owner decides
otherwise (decision 0020). Run from the repo:

    python3 -I tools/books/add-book.py --txt <file.txt> --slug <slug> \
      --title "..." --author "..." --year <year> --source "..." \
      --source-url <url> --rights "..." --cover "<bg>,<ink>"

`--epub <file>` copies a ready EPUB (Standard Ebooks) instead. `--info
--about "..." --link <url>` adds a card without the text. Any other
source is first cleaned into the plain chapter format (`--plain`, described
at the top of the script). `--lang de --group <slug>` adds an edition in
another language to an existing book. The script
writes `dashboard/data/books/<slug>.epub` and its entry in `books.json`. Commit
both; the public site picks the book up on the next ship.

## The shelf and its rights

The rights of each book are in `books.json`. Burmese Days and The Castle
(Muir translation) are public domain where the owner lives but not in the US,
the same call he made for 1984. The Trial is David Wyllie's translation,
copyrighted but shared under the Project Gutenberg License, which is kept as
the book's last chapter. Road to Mecca (Asad) is under copyright everywhere
until 2043 at the earliest, so the public shelf has its card, not its text.

The private shelf holds books the owner owns but may not publish (Road to
Mecca, from his own copy). They live in the data folder, never in git:
`dashboard/db/books/` on the Pro, `books/` in an owner data folder
(`MANA_DATA_ROOT`; dev's is `dev-data/books/`, pulled from the Pro).
`MANA_PRIVATE_BOOKS_DIR` overrides both. Only the owner's login
sees them, with a lock on the cover, and a private copy replaces the public
card with the same slug; the public site never gets them. Add
one with `add-book.py --private`, and copy the folder to the Pro by hand:
the ship doesn't carry it.

## Where things live

- Shelf and files: `dashboard/data/books/`; the private shelf: `dashboard/db/books/`. Spots, bookmarks, notes: the
  `books_reader`, `books_bookmarks` and `books_notes` tables.
- Server: `dashboard/src/lib/books.ts`, routes `/api/books` in `server.ts`.
- Screen: `dashboard/client/src/components/books/`. Public site stand-in:
  `dashboard/client/src/mocks/handlers/books.ts`.
