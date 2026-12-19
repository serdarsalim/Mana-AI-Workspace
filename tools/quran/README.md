<!-- doc-mode: overwrite -->
# Quran

Native Mana Quran reader. Opens from the Tools grid and can be pinned to the
sidebar like any tool. Every member gets it; notes and the reading spot are
private per member. Why these sources: docs/decisions/0003-quran-reader-sources.md.
Why the pages look as they do: docs/decisions/0004-quran-mushaf-pages.md.
Why these translations: docs/decisions/0022-quran-turkish-german-translations.md.

The screens say "verse"; the code, the API and the data say "ayah".

## Behaviour

- The list shows all 114 surahs with their transliterated,
  English and Arabic names and a pill with the number of notes; there is no
  Continue row, since the reader opens on his spot and the bookmark keeps a page.
  One row lights up: the surah his spot is in, even when the page holds the end
  of one surah and the start of the next. Search (the box says just "Search")
  forgives how a name is spelled: articles, doubled letters, a final h, e/i
  and o/u, and a typo or two ("baqarah", "yasin", "imran", "baqrah"). A name
  or number with a verse ("baqarah ayah 75", "al baqara:75", "2:255") offers
  a jump to that verse, "page 108" or "p108" to that page, and "ayatul
  kursi" to 2:255. Click the page result or press Enter from the search box.
  Click the surah name in the reader header to open the same search while
  reading. The dropdown shows one suggestion, which a click or Enter opens.
  It runs in the page on every keystroke, with no AI. The notes button beside the search swaps in every note he wrote, in
  mushaf order, and back; the search then filters the notes, and tapping one
  opens its verse with the note showing. Up and down arrows in the list
  open the next or previous row. On phones, the search bar sits below the
  list and its back arrow returns to the reading page. On wide screens the
  panel button in the reader's header folds the list away; the choice is kept
  per device.
- The gear opens Reading settings, a page over the reader with a cross and
  Done (Escape closes it too). It picks the layout and the script on mushaf
  pages, each kept per device, and the reciter, and holds the credits. Mushaf pages (the default) reads the Madani
  mushaf's 604 pages one at a time, running across surahs as tanzil.net
  does: the arrows and page box in the header turn them,
  and so do the arrow keys (left is the next page, as in an Arabic book). On
  a phone the language switch (left), page box and arrows (centre) and bookmark
  (right) sit under the page instead, and a sideways swipe turns the page,
  as in a reading app: the page follows the finger and turns as in an Arabic
  book (finger to the right is the next page); a short slow one springs
  back. Scrolling up and down stays for reading within the page.
  A surah starting on a page gets its heading and bismillah. Verse by verse
  shows each verse with the picked translation and its
  `surah:ayah` reference.
- Reading settings can turn off the tajweed colours (on by default, kept per device),
  after the common tajweed mushaf scheme: blues for madd, greens for
  idghaam, purples for ikhfa, red for qalqalah, grey for letters not
  pronounced, with a legend under the switch. The reader fetches each
  surah's colouring once, in the background, and Al-Fatiha's first verse
  colours every bismillah heading. The words themselves never change; the
  colours only wrap them. They show in Mana's script only (the printed
  mushaf's words are whole glyphs), and the settings say so.
- The header's language menu (ع, EN, TR or DE with a chevron) shows the whole
  reader in the Arabic or in one translation: English (Saheeh International),
  Türkçe (Diyanet İşleri) or Deutsch (Bubenheim & Elyas), kept per device.
  On Arabic pages the verse panel shows the translation he last picked.
  Diyanet translates some runs of verses as one sentence; a translation page
  shows it once, numbered "1–5", and the card or panel of a later verse in
  the run says which verse it is translated with. Translation pages use a Notes-width reading column
  in Roboto Serif inside the illuminated frame. Each ayah has its own
  paragraph, with its Lato number at the start of the first line. Shorter
  pages fit the screen when possible, and longer translations scroll. The
  Arabic surah heading and bismillah stay at the start of each surah, each
  with a small line under it in the reading language: the surah's name
  ("Surah Al-Baqara · The Cow", "Yaseen Suresi", "Sure Yaseen"; Tanzil has
  English meanings only) and the translator's own bismillah, taken from
  Al-Fatiha 1:1 of that translation.
- Tapping a verse highlights it and shows its translation (its Arabic in the
  translation view), its note and its actions, switched by Translation and
  Note tabs that never move; it opens on the tab he last picked, kept per
  device (the Note tab shows the note, or "Write a note" without opening the
  editor). A reader at least 900px wide shows them in a
  column beside the page, there whether or not a verse is tapped, so a tap
  never moves the page; a narrower one shows them in a panel of fixed height
  under it. The panel follows a recitation. On phones the page scrolls early
  to give the playing ayah room above the translation. The desktop divider
  aligns with the top and bottom of the mushaf frame.
- Play sits beside the surah name in the header. The page turner and the bookmark,
  on its right, sit together in the header (under the page on a phone), over
  the page's top right corner when the verse column shows; the language switch and
  settings then sit over the column, at its left and right edges, and
  otherwise beside them.
- **Bookmark this page** marks the page in view, one per member. On other
  pages the bookmarked page number is a shortcut back to it. The bookmarked
  page has an outlined toolbar icon and a gold ribbon at the upper-right
  edge of its frame. The toolbar button there removes the bookmark.
  Right-click or long-press the bookmark button to open **Bookmark history**.
  It shows the four most recently bookmarked pages and their save dates.
  Selecting a page restores it and takes you there. Removing the current
  bookmark keeps its history entry. A fifth distinct page drops the oldest entry.
- Each page sits in an illuminated frame drawn for Mana: a gold vine of pink
  roses, green leaves and lapis buds on a band between two gold rules, a
  rosette at each corner (pale lapis band in light mode, lapis in dark). A
  surah's title sits in a cartouche with a pointed gold outline, a lapis
  hairline and mirrored floral sprays, and each verse ends
  in a small gold medallion holding its number, three-digit numbers set a
  little tighter; both have light and dark drawings. Every page has one height, as
  in print: the height of the reading area, so a whole page fits the screen
  with no scrolling. The text size starts from one size per screen size: the
  largest at which the mushaf's fullest pages fit (pages 552, 77, 575, 591,
  596 and 601, by text, surah headings and paragraphs), from 70% up to 150%.
  A lighter page then grows up to 20% past it until it fills the frame, so a
  big screen shows no empty foot; what room is left stays at the foot, as in
  print. A surah heading takes
  about two lines, title and bismillah, as in print. A page that still spills
  over shrinks a little more, and past 70% grows and scrolls. Phones keep
  their text size and scroll, the frame running to the screen's edges, with the page
  turner under the page. The page's text stays hidden until the
  Arabic font is in, so it never jumps from a stand-in font.
- Reading settings' "Script on mushaf pages" picks Mana's script (the
  default: Tanzil's text in the Hafs font, its lines following the screen)
  or the printed mushaf: the King Fahd Complex's QCF V1 page fonts (1405H
  Madani print), where each page has its own font and every word is a glyph,
  so the fifteen lines break exactly as in the printed copy, surah titles and
  bismillahs in their print places (a title can close one page with its
  bismillah opening the next, as before An-Nisa). The page is set as large as
  the reading area allows, all lines one width, and the frame hugs it like a
  page; a phone sets it by the width and scrolls. A tap on any word selects
  its verse. Its ayah markers are the font's own. It applies in Arabic only
  (the translation keeps Mana's layout) and shows only where its data is
  built. The page's lines (about 1 KB) and font (15 to 85 KB, 78 KB on
  average) load with it, then the pages either side, so a turn opens at once.
  If they fail to load the page falls back to Mana's script.
- The bismillah that opens each surah's first verse shows as the surah's
  heading (not for Al-Fatiha, where it is verse 1, nor At-Tawba, which has
  none). The words stay exactly as Tanzil has them, including the shadda
  Tanzil gives the bismillah of At-Tin and Al-Qadr, where the previous surah
  ends in a ba.
- The topmost verse in view saves as the reading spot shortly after scrolling
  stops, and turning a page or a playing verse moves it. Only his own
  scrolling, page turns or listening move it: a resize, the font arriving or
  a note opening keeps the verse he was on in place. Opening the Quran again
  lands there. On a phone it opens straight into the reader at that spot;
  Back shows the list.
- Actions are icon buttons named by a tooltip that shows at once on hover.
- Notes are per verse, written in the Note tab; it saves on blur and on
  Ctrl/Command+Enter, Escape cancels, an emptied note is deleted.
- Play recites from that verse and carries on into the following surahs,
  turning the page as it goes, with the bismillah before each surah's first
  verse (not for Al-Fatiha or At-Tawba). The header's Play starts from the
  selected verse, or with none selected from the top of the page in view, and
  pauses and resumes what is already playing there; the settings page picks Al-Matrood or Al-Ghamdi, saved per
  member. The recitation plays on when he opens another
  tool, the reading spot still following it, and the Quran picks it up on
  return. From the moment play is pressed a row shows the verse playing,
  with pause and stop: in the sidebar above the account, and above the tab
  bar on a phone (a pause button alone in the folded sidebar); it opens the
  Quran on a tap. Media keys and the lock screen pause it too. Phones show it on the lock screen.
- Verses play back to back on one audio clock, each file starting on the
  sample the last one ends, because reciters often join two verses in one
  breath and EveryAyah cuts its files right at the verse boundary. The sound
  reaches the speakers through an audio element, so the browser still treats
  it as media (lock screen, media keys); a browser that refuses that plays it
  straight to the speakers. The cockpit's CSP lets the page fetch EveryAyah's
  files for this. Pause, stop and a jump to another verse fade out over
  0.18s and back in over 0.12s, so the sound never cuts mid-wave (a click).
- Favourite recordings appear in the notes list. A surah can have several.
  Right-click Play for the selected ayah's recordings and full-Quran reciters.
  The browser remembers the most recent choices in order. If a recording
  ends or a clip is missing, playback continues with the most recent
  choice covering that ayah, then uses the reciter in settings as a fallback.
  The public demo plays them too, from plain files the public site serves
  (`scripts/dev/pull-quran-recordings.sh`, run by mana-public's `publish.sh`). See
  [the reciter picker decision](../../docs/decisions/0019-quran-reciter-picker.md).
- Right-clicking a verse (a long press on Android) selects it and opens
  Play from here, Play with reciter, Add or Edit note, Bookmark this page or
  Remove bookmark, Ask Mana, and Copy verse.
- Ask Mana opens the chat with the verse (Arabic and translation) attached as
  a quote; the question goes with his next message. The chat also knows which
  surah and verse are on screen.
- Recite to find: the mic, beside the notes and settings buttons (it finds
  another place rather than acting on the page, so it sits apart from Play),
  listens while he recites a few words
  of any ayah. The mic swells with his voice; the take ends at his first
  pause, at 12 seconds, or on a second tap. The Pro hears it with a
  Quran-trained Whisper and matches it to the text. One clear match opens
  that ayah, selected, and saves it as the reading spot. When the words fit
  several ayahs about equally (a phrase the Quran repeats), a "Which ayah?"
  list shows up to four, the ones nearest his reading spot first. Too few
  words, nothing close, a silent mic and a blocked mic each get a short line
  saying what to do (where Chrome or Safari keeps the microphone switch). It
  needs the Pro's Quran speech server; the public demo hides the mic. Why:
  docs/decisions/0015-quran-recite-to-find.md.
- Follow along: after a straight find the mic stays open and follows him.
  Every 3.5 seconds the last 6 seconds go up, matched only against his ayah,
  the four after it and the two before it; the highlight moves with him, the
  page turns with it, and it saves the reading spot. It steps on only when
  the words cross into the next ayah or start at its first letter, so a
  misheard stretch can't skip him ahead; it steps back (he repeats an ayah or
  starts it over) only on a clear hearing, and a refrain he's on stays put.
  Two clips in a row that don't hold his place (a restart, a stumble) and
  the next is found afresh in the surah, as recite to find does. It runs 2 to 5 seconds behind his voice, the
  round trip to the Pro. A tap on the mic, Escape, or 15 quiet seconds stop
  it. A find from the "Which ayah?" list doesn't follow on. Why:
  docs/decisions/0017-quran-follow-along.md.

## API

All routes use Mana's request identity; notes and the reader row are scoped
by it.

- `GET /api/quran`: the version, the 114 surahs, his reading spot, reciter
  and note counts per surah, and `qcf`, the printed script's data version
  (null where it isn't built). About 3 KB on the wire.
- `GET /api/quran/qcf/:page?v=<qcf>`: one printed page's lines,
  `{ version, page, lines }`. A line is `["s", surah]` (its title),
  `["b", surah]` (its bismillah) or `{ c, w }`: `w` the words as
  `[surah, ayah, glyphs]` runs, glyphs being the page font's characters split
  by spaces, one per word, ayah-end markers included; `c` is 1 for a short
  line print centres. Cached for a year at the current version.
- `GET /api/quran/qcf/:page.woff2?v=<qcf>`: that page's font, cached for a year.
- `GET /api/quran/layout?v=<version>`: the Madani mushaf's layout, the
  `[surah, ayah]` each of the 604 pages and 30 juz starts at, each list
  closed by `[115, 1]`. About 5 KB before compression; with the current
  version it is cached for a year (`immutable`).
- `GET /api/quran/surah/:n?v=<version>`: one surah's ayahs and both Tanzil
  notices, cached the same way; Al-Baqara is about 48 KB on the wire, short
  surahs about 1 KB. A page that spans two surahs loads both.
- `GET /api/quran/translation/:id/:n?v=<version>`: one surah in one
  translation (`en`, `tr` or `de`), `{ surah, id, version, texts, notice }`,
  `texts[i]` being ayah i + 1; cached for a year. The reader loads Turkish and
  German this way; English also comes inside each surah.
- `GET /api/quran/tajweed/:n?v=<version>`: one surah's tajweed colouring,
  `{ surah, version, rules, spans, notice }`. Each span is
  `[ayah, start, end, rule]`: UTF-16 offsets into that ayah's `ar` exactly as
  the surah route returns it (so ayah 1 counts the bismillah before it), end
  exclusive, and `rule` an index into `rules`. Spans can overlap. Cached the
  same way; Al-Baqara is about 21 KB on the wire, short surahs about 0.5 KB.
  The version covers the tajweed file too, so a rebuilt file gets new URLs.
- `GET /api/quran/notes`: all his notes. The reader loads them once on open,
  for the note dots, the panel and the notes list.
- `GET /api/quran/surah/:n/notes`: his notes in one surah.
- `PUT /api/quran/notes/:surah/:ayah`: `{ notes }`; empty text deletes.
- `GET /api/quran/recording/:id/:sssaaa.mp3?v=<version>`: one ayah of a
  favourite recording, from `dashboard/data/quran/recordings/<id>/`
  (`<reciter>-<sss>-<first ayah>`, one folder per recording, so two
  recordings of a surah never collide), cached for a year. `GET /api/quran`
  lists them in `recordings` (reciter name, surah, first and last ayah,
  version). The reader shows each one in the notes list, in mushaf order
  with his notes; its play button plays that recording whatever reciter is
  set. A missing audio file returns `404` so the player can fall back.
- `PATCH /api/quran/reader`: `{ surah, ayah }` and/or `{ reciter }`.
- `PUT /api/quran/pin`: `{ page }` (1 to 604) bookmarks that page, `{ page: null }`
  removes the active bookmark. Both this endpoint and `GET /api/quran` return
  `pinnedPage` and `bookmarkHistory` (newest first, with `savedAt` in Unix seconds).
- `POST /api/quran/listen?near=<surah>:<ayah>`: one take of recitation as a
  16 kHz mono WAV (the reader sends 8-bit mu-law, 16 KB a second; at most
  2 MB). Relayed to the Quran speech server, then matched; returns
  `{ heard, status, matches }`, `status` being `found` (one ayah), `choose`
  (up to four near-ties, nearest `near` first), `short` or `none`. 503 when
  the speech server is down. Matching: `dashboard/src/lib/quran-find.ts`
  (tests in `dashboard/src/lib/quran-find.test.ts`); how well it does on real
  recitation: `dashboard/src/scripts/quran-find-eval.ts`. With
  `follow=<surah>:<ayah>` in place of `near`, it follows along instead:
  `found` with the ayah the words end in, from two before that ayah to four
  on (back only on a clear hearing), or `none`.

Code: `dashboard/src/lib/quran.ts` (tests in `dashboard/src/lib/quran.test.ts`),
`dashboard/client/src/components/quran/`. The public demo mirrors the API in
`dashboard/client/src/mocks/handlers/quran.ts`.

## Data sources

- Quran text: Tanzil Quran Text (Uthmani with pause marks, version 1.1),
  Creative Commons Attribution 3.0, from tanzil.net's download page with its
  terms accepted. Changing the text is not allowed, and the copyright block
  stays in every file that holds it. The files in `dashboard/data/quran/` are
  verbatim; each surah response carries the notice.
- Translations, from tanzil.net/trans, for non-commercial use only: Saheeh
  International (en.sahih), Diyanet İşleri (tr.diyanet) and A. S. F. Bubenheim
  and N. Elyas (de.bubenheim). Verbatim, each with its notice.
- Surah names, verse counts and the mushaf's page and juz starts: Tanzil's
  quran-data.js metadata (CC BY 3.0).
- Speech model for recite to find: Tarteel's tarteel-ai/whisper-base-ar-quran
  (Whisper base fine-tuned on Quran recitation, Apache 2.0), converted to
  whisper.cpp's format and quantized to 8 bits (82 MB) by
  `tools/quran/build-quran-whisper.sh`, which also installs it on the Pro
  (`--install-pro`). It runs there in its own whisper.cpp server,
  `tools/whisper/ai.mana.whisper-quran.plist`, on port 8911 beside
  dictation's, and nothing leaves the box. The model file stays out of git.
- Tajweed: quran-tajweed by Collin Fair (github.com/cpfair/quran-tajweed),
  Creative Commons Attribution 4.0, eighteen rules found by decision trees.
  Its offsets index Tanzil's 2017 text (1.0.2, without pause marks), so
  `tools/quran/build-tajweed.py` re-aligns them to the text above, letter by
  letter, and drops every annotation whose letters differ or are split by a
  mark: about 1%, nearly all idghaam and ikhfa across a word boundary where a
  pause mark now sits. The result is `dashboard/data/quran/tajweed.json`, with
  its notice in `dashboard/data/quran/tajweed-notice.md`. The file records the
  hash of the text it was aligned to, and the server refuses it once the
  Tanzil file changes, until it is rebuilt. The source annotates neither the
  bismillah before surahs 2 to 114 nor the madd at a paired pause mark (where
  the length depends on which mark the reader stops at).
- Recitations: EveryAyah.com per-ayah MP3s, streamed by the browser and never
  stored or proxied by Mana (Abdullah_Matroud_128kbps, Ghamadi_40kbps).
  EveryAyah publishes no terms of use.
- Own recordings: Abdul Basit's Hud and Shu'ara come from YouTube uploads
  (URLs in the manifests), for private Mana only. How to add one, from audio
  alone or a video with the ayah text on screen, with every lesson learned:
  `tools/quran/adding-recordings.md`. Read it before adding a recording.
- Font: KFGQPC Uthmanic Script Hafs from the King Fahd Complex, the font
  tanzil.net offers as "hafs", in `dashboard/client/src/assets/quran/` with
  its licence (free to use, copy and distribute; not to be sold or modified).
  It loads only with the reader.
- Printed mushaf: the King Fahd Complex's QCF V1 page fonts (604 files, about
  47 MB in all) and each page's line layout, in `dashboard/data/quran/qcf/`,
  built once by `tools/quran/build-qcf.py` from Quran Foundation's CDN and
  public API (the same fonts the community mirrors carry, byte for byte).
  Licence: the fonts are the King Fahd Complex's, whose font licence lets
  anyone use, copy and distribute them free of charge, but not sell or modify
  them, so they are served unchanged, never subset. Quran Foundation's
  developer terms let an app bundle fonts from its CDN with credit to it, which
  the settings page gives. The line layout is the printed book's own (which
  words fall on which line). Quran Foundation's terms keep API content for a
  week at most outside its Content Sync, and QUL (Tarteel) publishes the same
  layout for offline use with its licence marked "not yet confirmed". Mana is
  free and private, so the stored copy stays until either says otherwise;
  rebuilding from QUL's download would replace the source.
- Frame, cartouche and verse medallions:
  `dashboard/client/src/assets/quran/tazhib-frame.svg`, `surah-cartouche-light.svg`,
  `surah-cartouche-dark.svg`, `ayah-medallion-light.svg` and
  `ayah-medallion-dark.svg`, drawn for Mana.

Credits sit at the foot of the reader's settings page: Tanzil (linked, with
the licence), the three translations (Tanzil's translations page linked), EveryAyah, the
font, the printed mushaf's QCF fonts (King Fahd Complex, via Quran Foundation,
linked) and quran-tajweed (linked, with its licence).
