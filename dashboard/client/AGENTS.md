# The cockpit's client

## Pages live in windows
On a computer every page opens in a window, beside others (`src/lib/desktop.ts`, `src/components/desktop/`; why: docs/decisions/0089, 0096). On a phone or a tablet the same page has the screen to itself. A page is written once and works in both:

- A key or paste listener on `document` or `window` starts with `if (!hearsKeys(this)) return;`. Without it, a key pressed in one window acts in all of them.
- Taken on every page: ⌘K search, ⌘J the chat, ⌘N a new chat (a new note while Notes has the keys), and ⌃⌥ with ←, →, F or C, which place the window in front (`PLACE_KEYS` in `mana-desktop.ts`).
- Marking something read, a poll that costs model calls, sound, the microphone: only while `onFrontPage(this)`. `watchFront` says when that changes.
- The address bar belongs to the page in front. A page's first read is `pageHash(this)`; after that it reads `location.hash` only inside a `hashchange` handler, and only when the address names it.
- `sm:`, `md:`, `lg:`, `xl:` and their `max-` forms ask for the window's width inside a window and the screen's elsewhere. A handwritten `@media (max-width)` always asks the screen: use the classes, or give the page a `min` width in `src/lib/desktop.ts`.
- In code, `pageWidth(this)` instead of `innerWidth`.
- A window has no title row: the page starts at its top edge, with the three buttons over its top left corner (why: docs/decisions/0092). Nothing may sit under them: the row at a page's top left gets the class `by-lights`, a column that begins with a list gets `below-lights` (`desktop.css`). Only the chat has a bar of its own.
- The Dock and the top bar already say the app's name. A page's own heading that repeats it gets the class `page-name`.
- A page with something open (a chat, a person, a project) says so with `sayOnScreen` (`src/store/on-screen.ts`), so Mana knows what a question is about.
- Something that covers the whole screen from inside a page carries `data-covers-screen`, or the Dock and top bar stay over it.
- Menus and dialogs mount on `document.body`. Never put `transform`, `filter`, `contain` or `content-visibility: auto` on a window at rest: each traps what a page pins to the screen.
- A new window's size is a line in `OPENINGS` (`src/lib/desktop.ts`).

## Learn
A learning path is data, and the page builds every screen from it: a new path never needs code or a drawing (`src/components/learn/`; how it works and what to keep: docs/learn.md).
