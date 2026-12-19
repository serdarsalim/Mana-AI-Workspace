<!-- doc-mode: overwrite -->
# Lap Book

A picture book for a baby on a parent's lap: one big picture and one big word
a page, in the family's language, the word spoken from a recording. Three
books, one a country: Türkiye (Turkish), Malaysia (Malay) and Österreich
(German). It opens from the Tools grid and every member gets it. No AI, and
nothing is kept per person on the server.

## Behaviour

- A tap anywhere says the word and wiggles the picture; the next tap turns the
  page. Each tap blocks the next for 1.3 seconds, so a baby can't flip through.
- Swipe to turn a page. An arrow key turns it and says the new card. A letter
  key opens the first card starting with it (Ç, Ş, Ü, Ä count as C, S, U, A),
  pressed again the next one; any other key opens a card at random. Keys wait
  0.6 seconds between presses, a held key counts once, and keys typed into a
  field are left alone.
- All cards shows every card as a tile; typing narrows it, accents ignored.
  A tap on a tile says its card (or plays its sound) and wiggles it, and the
  grid stays open, so a baby can tap around (a fast second tap does nothing). The tile's corner
  button or Enter opens the card's page. A tile won't play again within 0.4
  seconds. Words still waiting for a picture show greyed, as "picture coming".
  On a wide screen the tiles grow so the whole list fits without scrolling
  (90 to 240 px a tile; a longer list scrolls); a phone's grid scrolls.
- With "Say the word" off, each card plays a little sound instead.
- The country menu (top left, each country with its flag; a phone shows the
  flag alone) swaps the book in place. While it's open, keys move through the
  menu and never turn a page. The country and the word switch are remembered
  on each device.
- Full screen fills the screen; where a browser can't (an iPhone), the book
  covers Mana instead.
- It follows Mana's light or dark look. In the dark each page keeps a hint of
  its colour on near-black, so bedtime reading doesn't light up the room.
- Only the open page and its neighbours load, pictures and words alike. All
  cards loads the pictures it shows, so on a big screen its first opening
  pulls the whole book's pictures (about 2 MB; cached after).

## Where things are

- Books: `dashboard/data/lapbook/` in git. `books.json` lists each book's
  cards (word, page colour, sound, version); each card has
  `<book>/cards/<card>.webp` and `<book>/audio/<card>.mp3`. The lap-book repo
  writes it: `node tools/export-mana.mjs` in `~/my-portfolio/lap-book`, then
  commit the folder here. The pictures, words and the art style live there.
- Server: `dashboard/src/lib/lapbook.ts`. `GET /api/lapbook/books` returns the
  books with each card's file URLs; the files are served at
  `/api/lapbook/<book>/(cards|audio)/<card>.(webp|mp3)?v=<version>`, cached
  for a year.
- Screen: `dashboard/client/src/components/lapbook/`, loaded only when the
  book opens. The player is a port of the lap-book repo's `mock/index.html`.
- Public website: the same books, bundled with the site
  (`dashboard/client/src/mocks/handlers/lapbook-files.ts`); each card's URLs
  point at its files under `/assets`.
