# WhatsApp watcher

The Pro is linked to the owner's personal WhatsApp as a device, through WhatsApp Web in a headless Chrome. The watcher reads a chat (a group or a person) listed in `~/.mana/whatsapp/groups.json` a few seconds after a new message lands in it, and opens no chat on a timer (see "Listening"). It opens a chat only as itself, checked by its number or WhatsApp id where WhatsApp shows one (see "Which chat is which").

When a thread has been quiet for 15 minutes, Claude sorts its messages into issues and chatter and says which of the owner's projects each issue is about. One it's sure of becomes a row in that project's Google Sheet, whichever chat it came from. One it isn't sure of is written nowhere, and the owner is asked. He hears of all of them on Telegram, and then Mana looks into the project's code and tells him what it found, with a reply he can send (see "From message to row" and "What Mana finds out"). He sets up no sheet: he shares it with Mana's Google address, and code works out whose it is and how it's laid out (see "Sheets").

Mana also answers people in the chats where he lets it, and there it can look things up in the chat's sheet, add to it and change it (see "Replies"). Voice notes become text (see "Voice notes"). A message goes out only after the owner approves that one message (on the cockpit's WhatsApp page, or in his chat with the agent that wrote it), or as one of the two kinds he lets go by themselves in a chat: a voice note's text, and Mana's own answer. It goes only to a chat in `sendTo` or a watched one (see "Sending, with the owner's approval"). A paused chat isn't opened, read or acted on until he resumes it (see "Pause"). Mana can also have a WhatsApp account of its own, read by a second copy of the watcher, and is the owner's full assistant in his own chat with it (see "Mana's own account"). Dev Mana on the Mac runs it on a copy of production's files and sends nothing (see "Dev's copy").

What the owner says about a chat is in three choices: Replies (Off, Suggest or Live), Voice notes as text (Only me, or Everyone in the chat) and Instructions, in his own words. All three can stay as they are for a new chat. (why: docs/decisions/0061-mana-works-out-the-project-and-its-sheet.md)

Runtime: `watcher.mjs`, kept alive by launchd (`ai.mana.whatsapp`). The cockpit's WhatsApp page shows the chats it reads, what Mana did with each message, and the watcher's status and pairing QR (see "The cockpit's page"), through the watcher's loopback port (owner only, `dashboard/src/lib/whatsapp.ts`). The QR is also at `/api/whatsapp/pair`.

## From message to row

1. A few seconds after a new message changes a watched chat's row in the chat list, the watcher opens that chat (it types the chat's title into the chat list's search box and checks the chat that opens is the one in `groups.json`) and reads the messages on screen. New message ids go into `state.json`. A new voice note's audio is taken from the page then, and transcribed in the background.
2. When a chat's newest unhandled message is 15 minutes old, its thread is sorted: every watched chat's but a paused one's and the owner's own chat with Mana. A thread in which only the owner wrote costs nothing and is marked done, and so are messages Mana already did something for on request (a row added, a brief sent). A thread with a voice note still being transcribed waits for it, up to 20 minutes after the note was seen.
3. The watcher reads the sheet the chat's reports usually go in, if it has one, and asks Claude: up to 100 messages, oldest first, with the chat's instructions, the owner's projects (the cockpit's directory, `GET /api/whatsapp/actions/apps`, kept for an hour), that sheet's columns, its open rows, a few finished ones, and what Mana numbered itself there in the last 14 days.
4. Claude answers with items, each an issue or a skip. Messages about the same case come back as one issue. Each issue says its project and whether Claude is sure of it, and which row it goes on with, if any. An issue for a project whose sheet Claude didn't see is asked about once more, for that sheet alone.
5. What becomes of each issue:
   - **Filed:** sure of the project, and the project has a sheet problems go in: a new row there, or more on a row that's there.
   - **Already answered:** a finished row in it is the same ask. Nothing is written, and the owner gets that row's answer.
   - **Noted:** sure, but there's no sheet for it, or the chat's instructions say not to file. Mana numbers it itself (m1, m2, …).
   - **Asked:** not sure of the project. Nothing is written anywhere, and the owner picks where it goes on the page: a project, a sheet no project has, or nowhere. Then it's filed as if Claude had been sure (`placeAsked`).
6. The thread is marked done. Then the cockpit adds the week tasks and writes the notes (see "Tasks and notes").
7. Telegram gets one message with a block per issue, in the chat's words, and a button to each row (see "Telegram"). The outcome goes to `triage.jsonl`, the skips to `skipped.jsonl`.

**When it fails.** The messages stay unhandled and the triage tries again after 2 minutes, then 5, then every hour. The chat's header on the page says in a sentence what's wrong and what the owner can do, and the third failure in a row says the same on Telegram and in Notifications; Google's and Claude's own words go to the log only. A sheet Mana can't read fails the thread before Claude is asked. When only the write failed, the retry reuses Claude's answer (for a day), and what went into one sheet is kept while another one fails. A write nobody heard back from is looked for in the sheet before anything is written again. So a retry files nothing twice. Once the last sheet is written, nothing fails the thread any more. A failure and a kept answer from an older version of the watcher count for nothing: the thread is asked about again at once.

## Tasks and notes

When Claude sorts a thread it has at most two tools that read Mana's memory (`WA_MCP_CONFIG`), and none that changes anything: its answer proposes, and the watcher and the cockpit carry it out. Besides its row, an issue can get two things:

- **A week task**, when the owner himself has to do something: a to-do of at most 8 words. The cockpit adds it to the current week (`POST /api/whatsapp/actions/task`) and files it under a goal as it does any new task. After its words come links to the chat (`#/app/whatsapp?chat=<name>`), the sheet row, and the note when there is one. Claude's words go in as plain text: markdown and links in them are dropped.
- **A note with a plan**, for a real piece of work that belongs to none of his projects: the likely cause, steps, open questions, and a prompt for a coding session. The cockpit writes it into his Notes (`POST /api/whatsapp/actions/note`), titled "WhatsApp: <the issue> (<chat>, No N)", with who reported what and when. HTML in Claude's words shows as text, and its markdown links only to web addresses. Work that does belong to a project is looked into instead, and its agents hear of it (see "What Mana finds out").

An issue whose project the owner is still asked about gets neither. His instructions for a chat can switch off filing, tasks, or briefs and notes there. The cockpit reads them once when they're saved and puts what it understood into the entry as `does`; the watcher goes by that while it belongs to the instructions as they are now (`lib/chat-entry.mjs` `doesOf`). Everything else he writes there reaches Claude with every call about the chat.

**One of each per issue.** The cockpit keeps `actions.json` here: each issue's key (its sheet's chat or project and the row's No, `Ops#14`; without a sheet, Mana's own number, `Ops#m3`) with its task's id and its note's file name. An issue that goes on gets no second task, and its note gets one dated "Update" section. A note renamed in Notes stays the issue's; a deleted one is written again, whole, on the issue's next update.

**When it can fail.** Tasks and notes come after the rows are written and the thread is marked done, so a failure here never files a row twice: the task or note is lost, and the log and the ping say why. A cockpit that doesn't answer, or answers with a 5xx, is asked again after 1 second and after 3. The watcher calls the cockpit on this machine only (`WA_COCKPIT_API`) with `WA_COCKPIT_SECRET`; without the secret no task or note is made, and the ping says so.

## What Mana finds out

After a batch is filed, the cockpit is asked once per project that Claude was sure of to look into its code (`POST /api/whatsapp/actions/look`, `dashboard/src/lib/whatsapp-look.ts`): what happens there today, whether it's possible already, how big a change is. It gets the issues and the chat's last 40 messages. The owner gets Mana's words and a reply he can send, on Telegram and under the messages on the page. **None of it goes into a chat by itself.** What needs building also goes to the project's inbox, marked as waiting for his OK, which the cockpit does.

A look takes minutes, so it runs beside everything else, one at a time, after its thread is done (`lib/looks.mjs`), and nothing waits for it. Until it's settled it's in `state.json` (`looks`), over a restart too, and it's asked with the same key, so none runs twice. It's asked again only when the cockpit started nothing or can't be reached, for 2 hours at most. When nobody could look, a real piece of work still reaches its project as a brief in people's own words. What came of a look is a line of its own in `triage.jsonl` (`look`). An issue that only says one is solved gets no look. How many looks a day and what one may cost is the cockpit's to limit.

## Sheets

The owner shares a Google Sheet with Mana's Google address (the service account; `/status` names it as `sheetsEmail`) and does nothing else. The owner's watcher is the only one that opens or writes to one, for the chats of both accounts.

**Whose a sheet is** (`lib/sheet-links.mjs`). Every 10 minutes, and at once when a chat came, got other instructions or was sent a sheet's link, the watcher lists what's shared with it and matches it in code, on hard evidence only:

| `how` | The evidence |
|---|---|
| `asked` | The owner said so on the page, or in the chat itself ("@mana use the Quote portal backlog here", which also goes into its instructions). His word wins over everything, a no too. |
| `settings` | An older entry of the chat named it (see "The group map"). |
| `named` | The chat's instructions hold the sheet's name or its link. |
| `linked` | A link to it was sent in the chat. |
| `project` | The file's name, or a visible tab's, is the project's and no other project's. It then belongs to the group chats of that project, never to a chat with one person. |

Claude never links a sheet to a chat. For a sheet nothing claims it may say which chat it's likely for, and the owner is asked once, with a card in Notifications and on the chat's settings.

A chat's link lets the people in it see and change the sheet. A project's link only says where problems about that project are filed, and opens nothing to the chat they came from. Of a project's sheets, the one that takes its problems is one somebody settled for the project's own chat, else one with the project's name, else one with a tab of its name; it needs a tab with a column for the problem and a status, a number or a day beside it, and Mana must be allowed to edit it. In a file with several projects' tabs, each project gets only its own tab. A chat that belongs to no project files into its own sheet.

On Mana's own account a link or a name counts only in a chat the owner let in. A group both accounts are in is one chat, the owner's, with one set of sheets, once both accounts have read the same message of it: its title alone proves nothing, since anyone can name a group.

**How it's laid out** (`lib/sheet-cells.mjs`, `lib/sheet-live.mjs`). Nobody names columns or tabs. The header row, each column's kind (number, date, choice with its options, person, link, text), the date format, the running number, the finished states and a new row's usual state are worked out from the cells. Claude is asked once what each column is for. All of it is kept in `sheets.json` with a hash of each tab's headers and dropdowns, and worked out again only when that changes; the log says what did. A tab is known by its gid, so renaming one changes nothing. A hidden tab is never read, and what's in a hidden column or row never leaves the watcher.

**What's written.** A new row gets the problem, the reporter, the day, the links, the next number and the usual first state, and the columns the instructions ask for. A row that goes on gets a dated line under its problem (`07.12.2026: …`) and the new links. The team's own columns (an answer, a decision) are never touched by filing, and a state only when the chat's instructions say so. When someone says an issue is solved, the owner is told which state it could get. A finished row isn't opened again: what comes back is a new row that names the old one. What doesn't fit a column is left out, and the log says so.

**What holds for every write**, filing's and the people's alike:

- The rows are read again right before it. Nothing is written when one isn't what it was when it was looked up, when a cell to be written holds a formula, or when a row someone else just began is in the way.
- All cells of a write go in one request. When Google doesn't answer, the cells are read again to see whether it landed.
- No row, column or tab is deleted. An added row that's taken back is emptied and stays.
- One write at a time per spreadsheet (`lib/sheet-door.mjs`).
- Each is a line in `sheet-changes.jsonl`: who asked, which row, from what to what.

**What people in a chat can do.** Where Mana talks, anyone may ask it to look rows up, add one, change one, or take the last change made on request back, for a day. The cockpit's room asks for it (`POST /sheet`). The watcher works out the chat's sheets itself, whatever the request says: another sheet's name, id or row answers as if it weren't there. What filing wrote can't be taken back that way.

**When a sheet can't take problems any more** (it was deleted or isn't shared any more, Mana may only read it, its tab is gone), the owner gets one Telegram message and one card saying what to do, and Mana keeps what people report itself until it's back. When Google doesn't answer, the thread waits and tries again. An unreadable `sheets.json` is never written over: nothing is filed until it reads.

## Which Claude

Every Claude call the watcher makes (a triage, a draft answer, whether a message is for Mana, a voice note's summary, what a sheet's columns are for) and the room's turns run on the owner's model and effort for all chats (Settings › General › WhatsApp, which the cockpit writes to `claude.json` here), else on `WA_MODEL` at normal effort. Each of the two is picked on its own. The watcher reads `claude.json` before each call, so a change counts from the next one without a restart; a part that doesn't read is left out, and the log says so once. Effort reaches the CLI as `--effort` the way the cockpit's chat panel passes it: nothing at Normal, and nothing on Haiku 4.5, which has no effort setting. Claude models only, since the watcher runs the claude CLI. The triage's log line and `triage.jsonl` say which model answered.

The dollar caps are runaway guards sized for Opus, never shown on the page. Fable costs 2 to 2.5 times as much per token, so on Fable each cap is 2.5 times higher; a cheaper model keeps the cap as set, and effort doesn't move it. (why: docs/decisions/0041-whatsapp-which-claude.md)

## Listening

Listening is the one way a chat gets read. A chat opens because a new message changed its row in the chat list, and only that chat opens. There is no read on a timer, and no fallback to one when listening breaks: a broken listener is a failure that shows in red and reaches the owner on Telegram.

- While WhatsApp Web is linked, a wait runs inside the page (`JS_WAIT_CHANGE` in `lib/wa.mjs`). It watches each watched chat's row in the chat list, by the text the row shows: the last message's preview, its time and the unread count. Icons don't count. When the open chat is a watched one, a new message row in it counts too. Like reading, it only looks.
- Each row is compared with the row as that chat's last read left it, so a message that lands while a read is busy in another chat is heard as soon as that read ends. A row that shows up counts, since a new message moves its chat to the top of the list. A row that scrolls out of view doesn't.
- The first change is checked again 1.5 seconds later, and the read starts if the row still differs, so a burst of messages lands in one read and a typing line that comes and goes wakes nothing. The read then waits a random 3 to 8 seconds, so the chat opens at a person's pace and never at the same delay twice, and starts at least 5 seconds after the last read ended (`lib/listen.mjs`), so the watcher's own reading and sending can't keep it reading. The log says `change: <chat>`, then `read (change): <chat> ...`.
- A typing line that stays up longer than 1.5 seconds counts as a change too, and costs a read that finds nothing new.
- The chat list draws only the rows in view, so a watched chat scrolled out of it is heard only when a new message brings it to the top.

**Catch-up.** Attaching the wait reads every watched chat once (`read (catch-up)` in the log), which also sets each row's baseline: when the watcher starts linked, after Chrome's daily restart, a page reload or a re-link, and when listening comes back after a problem. A chat added to `groups.json` gets the same read within 2 minutes. `POST /poll` (Check now in the cockpit) is a catch-up read on demand.

**Reads owed without a change.** A read that failed is tried again after 30 seconds, 2 minutes and 5 minutes (`read (retry)`); after that the chat waits for its next message, and the log says so. A voice note whose audio wasn't there yet gets its chat read again when the note may be tried (`read (voice note)`, see "Voice notes"). Nothing else opens a chat.

**When it can't listen.**

- Every 2 minutes without a change, and 2 seconds after attaching, a check asks the page whether the wait still runs and ticks (`JS_LISTEN_CHECK` in `lib/wa.mjs`), whether the chat list's rows can be told apart, and whether each watched chat the list draws sits inside a row. It opens no chat.
- A failed check, a wait that ends on a problem (the chat list went away, rows it can't tell apart, a page that reloaded or closed), a page that isn't linked or a Chrome that isn't running stops listening. The log says `listen: not listening: <why>` at once, `/status` says `listening: false` with `listenProblem` and `listenProblemSince`, and the cockpit's WhatsApp app shows "Not listening" in red with the reason. Nothing is read meanwhile, except Check now.
- Attaching is tried again after 5 seconds, 30 seconds and 2 minutes, then every 5 minutes (`listen: trying again in <time>`). A try that works reads every watched chat to catch up, and the log says `listen: listening again (off for <time>)`.
- Once listening has been off for 2 minutes, the next try sends the owner one Telegram message, "WhatsApp stopped reading at 21:38. Restart it in Mana.", with a button to the Dashboard (about 2.5 minutes in), and he gets "WhatsApp is reading again after 13 min off." when it's back. A page reload that recovers within seconds sends nothing. A logged-out WhatsApp Web has its own ping (see "The 14-day rule") and isn't counted again.

`/status` has `listening` (true while the wait runs), `listenProblem` and `listenProblemSince` (why it doesn't, since when) and `lastChange` (when it last heard a watched chat change). The cockpit's WhatsApp app shows "Listening for new messages" and asks for the status every 5 seconds while it's open. Fixture runs (`--no-chrome`) have no chat list: they read the fixture every `WA_POLL_SECONDS`. `--once` runs read once and never listen.

It relies on two things in WhatsApp Web: a chat list row is the element with role listitem or row around the span whose title is the chat's title (the span reading clicks), and the open chat's messages are rows in #main with a data-id. Two chats in `groups.json` with one title share its row: a change there reads both. If the first is wrong, listening never starts, and the first run shows it: red in the cockpit, then a ping. (why: docs/decisions/0026-whatsapp-listening-only.md)

## Which chat is which

For regular reads and sends, the watcher opens a WhatsApp chat through search by its title. Two chats can share a title (two contacts called Ahmet), so each entry in `groups.json`, watched or in `sendTo`, says who it is as far as WhatsApp lets the watcher see:

- `name` is Mana's name for the chat. The watcher keeps the chat's messages under it, and drafts and the cockpit use it.
- `title` is the chat's title in WhatsApp, when it isn't `name`. The watcher searches for it and expects it in the chat's header (emoji in it: see below).
- `phone` is a contact's number, read from the contact's info panel. `jid` is the chat's WhatsApp id, read from a message row's data-id where the page shows one. Today's WhatsApp Web shows none (its message ids are bare), and a group has no number, so a group is known by its title alone.

Before each read and each send, `lib/open.mjs` opens the chat and checks it:

- **An entry with a number or an id.** Each search result with its title is opened in turn until one matches. When none does, a send fails and the read is skipped. A contact under none of them is looked for by its number, which finds it under a new title: the entry's `name` follows when it was WhatsApp's title and is free, else its `title` does, and the chat's messages move with it. An entry with only an id, which today's page doesn't show (a group's id from an older WhatsApp Web), can't be checked: a read goes ahead when only one chat has the title, and a send fails ("couldn't confirm").
- **An entry with neither** (a group, or a contact whose number isn't known yet). When one chat has the title, that's the chat. A read clicks the chat's header for its info at most every 6 hours, a group's once per watcher start, and a send always may; a number found there is written into `groups.json` (the old file kept as `groups.json.bak`). When two chats share the title, they're opened and compared, and while nothing tells them apart nothing is read or sent: the cockpit says so in red, and the fix is to pick the chat again in its settings, or to rename one of them in WhatsApp.

**The owner's own chat with Mana.** The chat he confirmed as his is answered with his memory (see "Mana's own account"), so a chat that only looks like his must never pass for it. `lib/open.mjs` finds it by its number, never by its title (`openProven`), and takes one thing as proof (`prove`): WhatsApp's own "Phone number" in the contact info. It counts when it's the only such label in a person's panel, not a group's or a business's, with his number under it, no other number beside it, and two looks in a row that agree (`sure`, `JS_CONTACT_INFO` in `lib/wa.mjs`). A title that is a number, a message's id or a number elsewhere in the panel can be a stranger's doing, so here they only ever speak against a chat.

- A read proves the chat before it takes the messages and again after (`readProven`), and they have to go on from what was read there before. A read that can't prove it keeps nothing, so nothing is answered. The log says why, the page says it in red, and two such reads in a row are a card (see "Notifications").
- His number has to be a saved contact on Mana's phone, so that WhatsApp shows it as the phone number and not as the title. A WhatsApp Business account can't be proven, since a business writes most of its panel itself.
- Each proof opens the contact info, which adds a few seconds to a read and to an answer.

**A group renamed in WhatsApp.** The owner's watcher follows it by itself (`lib/renames.mjs`). Every 5 seconds it looks at the chat list, opening nothing. When a watched group isn't in it, and a row with a title Mana doesn't know still shows the group's last message or WhatsApp's notice of the rename, it checks that a search for the old title finds nothing and opens that row's chat. It's the group only when it holds messages the group had. Its name in Mana then follows, with its messages, drafts and settings. When the row shows neither (others wrote since, or the last message is under 6 characters), the group shows as not found, and "Find it again" in its settings connects it. (why: docs/decisions/0054-whatsapp-group-renames.md)

**A title with emoji.** The chat list keeps a title as text ("Sam ❤️"). The open chat's header draws each emoji as an image, read as its alt text, which may lack the emoji's variation selector ("Sam ❤"); that markup is guessed, and only the Pro can check it. So every comparison of titles (the search results, the header, the chat list's rows while listening, Add chat's pick and its "In Mana as") goes through `lib/title.mjs`: NFC, without variation selectors, zero-width joiners and direction marks, whitespace collapsed, and an unsaved contact's number by its digits. "Sam ❤️" and "Sam ❤" are one title; "Sam" is another chat. A title with emoji is typed into the search without them first (its longest stretch of words, "Sam"), then as it is when that finds nothing; a title that is only emoji is typed as it is. The results are matched on the whole title.

The cockpit's Add chat picks a chat from WhatsApp's recent list or its search and writes its title and number from the start (see "The cockpit's page"). The id and number come only from what the page shows: the watcher never asks WhatsApp Web's own modules, as for voice notes and listening. (why: docs/decisions/0028-whatsapp-chats-picked-and-known-by-number.md)

## Sending, with the owner's approval

Every send starts as a draft, and a draft goes out only when the owner approves it. Nothing approves a chat or a sender for later messages. He approves on the cockpit's WhatsApp page (the steps below), or in his chat with the agent before it calls the tool ("Sent on chat approval"). Two kinds go without his tap: a voice note's text in a chat whose voice notes everyone may read ("Auto"), and Mana's own answer in a chat whose Replies are Live, or to the owner's own @mana.

1. Something queues it: `node tools/whatsapp/draft.mjs "<chat>" "<text>"` on the Pro (`--text -` reads stdin, `--list` shows the queue), the MCP tool whatsapp_draft, or `POST /drafts` on the loopback. The chat must be in `sendTo` or be a watched one, by its exact name in Mana (`name` in `groups.json`). Any other chat is refused, and the refusal stays in the queue as `refused`.
2. The owner gets a Telegram alert, "Draft ready to review in Quote portal." He opens ManaMeet and chooses Send or Skip at the foot of the named chat.
3. Once approved, the watcher opens the chat as itself (see "Which chat is which": never a chat whose number or id differs), types the text into the composer and reads it back. If the text differs after the editor settles, it tries the editor’s plain-text paste handler once. It checks the text again immediately before sending and checks it's still that chat (by its number or id where the header shows one, else by its title), and presses send (`lib/send.mjs`). When WhatsApp closed the chat or showed another one before the press, nothing was sent: the watcher opens the chat again as itself and types the text again, at most twice, and the log says what WhatsApp showed. Then it waits up to 15 seconds to see the message go out: the composer empty and a new message of his with that text. Sends and reads take turns on Chrome (`lib/turns.mjs`): a send that comes during a read waits for it, and never types while a read opens chats. A page still loading (Chrome's daily restart, a reload) gets up to a minute before the send fails.
4. The outcome goes to `work/sent.jsonl`, and the Telegram alert is updated with the chat name and the result: "✓ Sent 21:04", "Skipped", "Not sent: it expired" or "Not sent: <why>". A draft nobody answers expires after 24 hours (`WA_DRAFT_TTL_HOURS`).

**Send and Skip in Telegram.** The watcher puts no Send or Skip under a draft's Telegram message. Where an older message has them, they decide until its draft expires: a link button opens the approve page through the cockpit (`WA_COCKPIT_URL`, behind its sign-in), which shows the whole message and decides on a tap, and with `WA_APPROVAL_BOT_TOKEN` set the second bot's buttons decide in Telegram (the watcher asks Telegram for the presses with getUpdates, which the site bot can't use: its webhook serves the website's chat). A press counts only from the user in `TELEGRAM_CHAT_ID`. With the second bot set, the draft messages come from it. (why: `docs/decisions/0023-whatsapp-sending-with-approval.md`, `docs/decisions/0030-whatsapp-telegram-buttons-and-voice-notes.md`, `docs/decisions/0038-whatsapp-telegram-like-the-chat.md`)

**Keys.** Each draft has its own random key, carried only by the approve page's links, and approving or rejecting there needs it. The cockpit has a second way in: `WA_COCKPIT_SECRET` in an `x-mana-secret` header plus the signed-in login in `x-mana-user`, recorded as `cockpit:<login>`. `GET /drafts` never shows a key.

**Auto.** A voice note's transcript goes back to its own chat when everyone there may read it (`voice` is `everyone`; see "Voice notes"). The draft carries `auto: true` and the cockpit secret; with the secret, `from: "transcribe"` and such a chat, it is approved at once and sent only while the chat still says so. Where Mana's own account posts it, the draft is in that account's queue. Telegram hears of it only if it fails. Anything else with the flag waits like any draft, and the log says why (`auto ignored: ...`).

**Mana's answer.** The watcher queues Mana's answer itself (see "Replies"): a draft from `mana`, starting "Mana: ", with `mana: true` and the id of the message it answers (`answers`). Where it may go by itself it's approved at once (`auto:mana`) and sent. Right before it types, the watcher checks the chat is still watched, not paused and still lets Mana answer that message by itself; otherwise the send fails and says why. `work/sent.jsonl` keeps it with `mana: true`, the chat's page tags it "Mana's answer". Telegram alerts the owner if the send fails.

An answer made with the owner's memory carries the number he confirmed (`owner` on the draft). It goes out only while its chat is confirmed with that number, and right before the press, with the text already in the composer, the watcher proves once more that the open chat is his (see "Which chat is which").

**Sent on chat approval.** When the owner approves an agent's exact text for a chat in his conversation with it ("yes, send that"), the agent calls whatsapp_draft with `authorization`, his words. The MCP passes them as `approval` on `POST /drafts`. The watcher keeps a draft approved by `chat:<agent>` with his words and sends it at once, with no second ask. Telegram hears of it only if it fails. `work/sent.jsonl` keeps his words, and the cockpit's page tags the message "On your chat approval", his words on hover. Same chat allowlist; empty words are refused (400). Without `authorization` the agent's message is a draft like any other, and the tool's description tells agents to draft when the text changed after he approved it. This trusts the agent to quote him honestly, as save_memory's authorization does; the loopback is the only way in. (why: `docs/decisions/0032-whatsapp-send-on-chat-approval.md`)

**The owner's own message.** The composer on the cockpit's WhatsApp page sends at once: his Send is the approval. So do Send summary to chat and Send transcript to chat in a voice note's menu, quoting the note. The cockpit passes it on as `POST /send` with `x-mana-secret` and his login in `x-mana-user`. The watcher keeps it as a draft marked `direct`, approved by `cockpit:<login>`, tells Telegram nothing, and sends it like any approved draft. The chat must be in `sendTo` or watched.

**Replies to a voice note.** A transcript or a summary goes back quoting its note. The watcher opens the note's message menu, picks Reply, checks that the quote shows over the composer, types, and checks the quote is still there before it presses send. When it can't quote (the note scrolled out of the page, a menu or a quote that didn't show), the text goes as a plain message starting "Re voice note HH:MM", and the log says why. A menu it opened without a Reply item is closed with its own button, or an Escape sent to that menu; with no menu open it presses nothing, since WhatsApp Web closes the open chat on an Escape no menu takes. A quote already open in the chat is closed first; one that won't close fails the send. The menu, the Reply item and the quote banner are found by guessed WhatsApp Web markup (`JS_QUOTE_REPLY` and `JS_QUOTE_PRESENT` in `lib/wa.mjs`), which only the Pro can check.

**A safe test.** The owner's own number is the chat to try a send on. Add that chat with Add chat on the cockpit's page, as send only, queue a draft with `draft.mjs`, approve it and look at the chat. In `--no-chrome` mode an approved draft fails with "no WhatsApp in fixture mode" and goes through the same bookkeeping.

**When it goes wrong.**
- `not seen as sent`: the watcher pressed send but didn't see the message go out in 15 seconds. It never retries, since WhatsApp may have sent it anyway and a retry could send it twice. Look at the chat before queueing it again.
- `chat not found`: no chat in WhatsApp Web has that title.
- `another chat is open`, `the chat kept closing`: another chat came up, or WhatsApp closed the chat, again after the chat was opened a third time. Nothing was typed into another chat.
- `isn't the one in groups.json`, `couldn't confirm`, `two chats are called`: the chat under that title has another number or id, showed nothing to check an id against, or shares its title with a chat Mana can't tell it from (see "Which chat is which"). Nothing was typed.
- `couldn't confirm this is the owner's own chat`, `isn't confirmed as the owner's any more`: an answer made with his memory, and WhatsApp didn't show his number for the open chat, or he took the chat back meanwhile. Nothing was sent.
- `composer text differs`: what WhatsApp Web shows in the composer isn't the draft; the watcher clears it and sends nothing.
- A draft still approved when the watcher starts again (it stopped mid-send, or before the send began) is marked failed rather than sent, for the same reason: check the chat.
- Every send that failed is a card in Mana's Notifications that opens its chat (see "Notifications"). Without Telegram settings, the draft's message goes to the log instead.

## Replies

A chat's Replies say when Mana answers in it (`replies` in `groups.json`, `lib/replies.mjs`). Whatever it is, the chat's issues are sorted as before.

| | Someone calls Mana | Someone asks the owner something |
|---|---|---|
| **Off** (`off`) | Only the owner's own @mana is answered. | Nothing. |
| **Suggest** (`suggest`) | Mana's answer waits as a draft for his Send. His own @mana is answered at once. | A draft reply in his voice waits for his Send. |
| **Live** (`live`) | Mana answers by itself, starting "Mana: ". | A draft reply in his voice waits for his Send. |

A choice counts for what comes in after it's made.

- **Who calls Mana.** "@mana" as a word is a sure call ("@manager" doesn't count), wherever it stands but in a quote. "Mana" without the @ is a maybe, since it's also a word in Turkish and Malay: a small Claude call reads the thread and judges, and Mana stays silent when it isn't sure. For 10 minutes after Mana spoke (`FOLLOW_MS`), a message without its name is judged the same way, so nobody has to repeat it. Never answered: a message that starts with "Mana:", one the watcher sent for someone else, a voice note that couldn't be turned into text, and a call more than 30 minutes old. How often Mana answers in a chat has no limit (why: docs/decisions/0067-mana-answers-without-an-hourly-limit.md). The answer comes as soon as the watcher reads the call ([0046](../../docs/decisions/0046-whatsapp-answer-mentions-on-read.md)).
- **Where the answer comes from.** The chat's room in the cockpit (`POST /api/whatsapp/actions/room`, `dashboard/src/lib/whatsapp-room.ts`): one Claude turn that gets the chat's last 30 messages, its instructions, and tools for that chat alone. It can look things up in the chat's sheets and change them, search the web, put a task in the owner's week and send the project a brief. It gets nothing else of the owner's. In a chat on Suggest it does what was asked at once, and only its answer waits. Three answers run at a time over all chats, one per chat, so a long one holds up nobody else.
- **When Mana stops.** Its instructions for a chat (`60_Agent-System/mana-room.md`) have it judge that itself: nothing to a thanks or an automatic reply, and to somebody who keeps on at one thing once that it leaves it there. After that only the owner gets it going on that thing, until a few hours have gone by; a new question is answered. Transcripts aren't Mana talking: they go out whatever it has said, as the chat's Voice notes as text has it. The thread marks the messages the owner wrote (`owner`): on his account those he sent, and on Mana's, in a group both are in, those his account has as his (`ownersIds`, which waits up to 8 seconds for his account to read the message). (why: docs/decisions/0068-mana-knows-when-to-stop-and-has-wit.md)
- **No turn runs twice**, since it may change things. The turn's key is on its messages before the cockpit is asked (`mana.room`), and the same key goes with a retry, over a restart too. When the room can't be had, a question that needs nothing done is answered from the thread alone, with no tools and at most `WA_REPLY_CAP_USD`; for anything else the chat gets one line saying Mana can't do that right now, or that part of it may be done already.
- **Questions to the owner.** In a chat with one person, any question can be one for him; in a group, also a message that names him (`WA_MY_NAMES`, or WhatsApp Web's "@You") or answers one of his. That first sieve is word rules, and Claude drafts only when the message asks him something the thread hasn't answered. The draft comes once the chat has been quiet 2 minutes, 10 minutes after the question at the latest, with at most one Claude call per chat every 10 minutes, so a busy chat's questions share one. A question the owner answers first gets none, and so does one more than 6 hours old.
- **In a chat Mana's own account is in**, that account answers, and this one only drafts for the owner. There his choice for Mana is the chat's access on Mana's account (see "Mana's own account").

What became of each message is kept on it in `state.json` (`ask` or `mana`; what a room did for it is `did`), so it's handled once. The chat's page says under a message that called Mana why it wasn't answered, and under any message whose reply failed for good. The Dashboard counts the drafts suggested and Mana's answers, and Claude cost includes the reply calls.

## Mana's own account

Mana's account is this watcher run a second time with `WA_ACCOUNT=mana` (launchd ai.mana.whatsapp-mana, port 8847). Its folder is the owner's plus "-mana" (`~/.mana/whatsapp-mana`), with its own Chrome profile, `groups.json`, `state.json` and `env`. Settings its `env` doesn't have come from the owner's, and both use the owner's `claude.json` (`lib/env.mjs`, `lib/mana-account.mjs`).

- **Every chat, no list.** It looks at the chat list every 5 seconds and adds each chat it finds to its own `groups.json`, up to 200 (`MAX_CHATS`). Its chat with itself ("Message yourself") is left out. On a chat's first read it acts on the last 10 minutes and keeps older messages as read. A chat renamed in WhatsApp stays the same chat, known by the messages they share.
- **Who it talks with.** A new chat is held: Mana reads it, says nothing, and the owner decides (`lib/gate.mjs`). When someone new writes, Claude says in a line what they want and suggests a reply 45 seconds after their last message, with no memory and no tools; the suggestion waits as a draft and the owner gets a Telegram message, at most once a day per person. On the page he picks Let in (the reply goes out and Mana answers from then on), Answer once (it goes out, the chat stays on hold) or Ignore (Mana doesn't read the chat). Someone whose number is in one of the owner's own chats gets one line at once, that Mana passes the message on. A group the owner adds Mana to or writes in opens by itself; another is held and told once. Claude reads held chats at most 10 times an hour in all (`PER_HOUR`); past that he is told without a suggestion. The choice is `access` in Mana's `groups.json` ("open" or "ignored", absent while held), written through `POST /access`, and a chat's settings show it as Answers, On hold or Ignored. (why: docs/decisions/0056-who-may-talk-with-mana.md)
- **Who the owner is.** He says so on the page: "This is my own chat" in a contact chat's settings shows him its number and asks him to confirm it. He can confirm one chat per number he has. That puts `owner: true` on the chat's entry and keeps the number in `state.json` (`owners`), and only the two together make a chat his, so an edited `groups.json` doesn't. A group, or a chat whose number WhatsApp hasn't shown, can't be confirmed. "Not my chat" takes it back, and the chat is held. `WA_PHONE` in the owner's `env`, his own number (more than one with commas), is optional: a saved contact with that number is never held, and a bar over its composer asks him to confirm it. Until he does, it's answered like any other chat, without his memory.
- **His own chat.** In a chat he confirmed, Mana is his full assistant (`lib/assistant.mjs`). The watcher hands what he writes to the cockpit (`POST /api/whatsapp/actions/assistant`, `dashboard/src/lib/whatsapp-assistant.ts`), which runs it through the Mana chat he has there, with his memory, goals, calendar and notes, and the watcher sends the answer, at most 4000 characters. It asks before deleting, sending or spending. No other chat's messages go there. Mana waits until he has been quiet for 4 seconds, 15 at most, and answers everything since in one turn; what he writes meanwhile is the next one. A turn may take minutes and holds up no other chat. Only messages read as his count (see "Which chat is which"), written after he confirmed the chat and at most 30 minutes old.
- **No turn runs twice**, since it may change things as it runs. A batch is noted on its messages before the cockpit is asked (`mana.waiting`), and keeps its key and its messages until it's settled, over a restart too. It's asked again, at most 3 times 30 seconds apart, only when the cockpit started nothing or the connection failed: the cockpit answers a key it knows with what it has. A turn that failed gets one line in the chat saying why and whether some of it may be done, and a card.
- **What isn't his.** A message he forwards goes along marked as somebody else's (`forwarded`), so a client's words aren't taken for his. The mark is WhatsApp's own, read by its name in the page ("forwarded-header", or its icon) and not by the word it shows, which changes with WhatsApp's language. When it isn't found, the message counts as his. What he quotes goes along apart from his words, and for a voice note, a photo or a file there's a line saying Mana can't hear or see it yet.
- **When it answers.** In every other chat it talks in: every text message in a person's chat. In a group, @mana and a WhatsApp mention of its account are sure calls, and Claude judges every other message from the conversation, name or not: who spoke last, to whom, and about what. Unsure means silent. Up to 60 times an hour a chat it may judge ordinary talk and say nothing (`CONTEXT_PER_HOUR`), counted apart from messages with its name, and the page shows nothing under those. (why: docs/decisions/0055-mana-judges-by-the-conversation.md) Its answers carry no "Mana: ". How often it answers has no limit.
- **What its answers come from.** The chat's room, as in the owner's chats (see "Replies"), so the people in it can have the chat's sheet looked at and changed; the owner's watcher opens the sheet, and only for a chat he let in. In a group the owner's account is in too, the project, the instructions and the sheets are those of his entry. His own chat with it goes to his assistant instead.
- **What it leaves out.** The watcher sorts none of its chats: it files no issues and makes no tasks, notes, draft answers or transcripts by itself from them, and agents don't see them in memory. Only what the owner says in his own chat is remembered, by the cockpit, as in the chat he has there.
- **Who answers in a shared chat.** `WA_PHONE` in Mana's `env` is Mana's number. The owner's watcher reads that and Mana's `groups.json`: in a chat Mana's account is in, and in the owner's own chat with Mana, it never answers as Mana, so the two can't answer each other. In one Mana's account is told to ignore, only the owner's own @mana is answered from his. The owner's page says for such a chat what Mana's account does there (`manaHere`: its name there and `open`, `held` or `ignored`), and its choice is written through Mana's watcher's `POST /access`. Each watcher only ever reads the other's files.
- **Telling them apart.** Its Telegram messages start "Mana's own WhatsApp: ", its notifications say the same, and the cockpit's page has a switch at the top of the chat list (its routes are the owner's under `/api/whatsapp-mana/`).

Set up on the Pro, after the owner's watcher: `tools/whatsapp/install.sh --account mana --phone +<Mana's number>`, then scan the code on Mana's side of the WhatsApp page with the phone that has the number. The switch shows once the folder is there. (why: `docs/decisions/0053-mana-own-whatsapp-account.md`)

## Pause

Pause, beside Stop watching in a chat's settings, sets `"paused": true` in `groups.json`, and the button then reads Resume. A paused chat stays in the list, with Paused under its name in Settings and in its header, and keeps every setting, but the watcher doesn't open, read or act on it: no triage, no voice note transcribed or posted, no draft answer, no answer from Mana, and its sheet stays closed to the people in it. Pausing marks its messages still waiting for a triage as done without one (a skipped line says "the chat was paused") and gives up on its voice notes still waiting. On Resume the chat is read at once, and what came in during the pause is kept as read, marked `paused`, and never acted on: The owner pauses a chat so nothing there gets acted on, and a resume shouldn't act on a backlog he hasn't seen. Replies start over from the resume too. `state.json` keeps since when each chat is paused (`paused`) and, until its next read, when it was resumed (`rebase`). The watcher compares `groups.json` with that, so a Pause and a Resume both made while it's down cancel out. (why: `docs/decisions/0040-whatsapp-pause.md`)

## Voice notes

Every voice note in a watched chat becomes text, and the owner reads it on the page. Claude reads the text in place of the note, and answers it like a typed message as soon as it's there (see "Replies"). `WA_VOICE=0` turns it off for every chat.

1. While the watcher has the chat open for its read, it takes each new note's audio from the page. WhatsApp Web keeps no `<audio>` element on the page, so the watcher clicks the note's play button with playback refused and takes the audio the player was handed; nothing plays. Chrome decodes it (Ogg Opus, which whisper-cli can't read and the Pro has no ffmpeg for) into a 16 kHz mono WAV, saved in `work/voice`. At most 3 notes per chat and read. A note whose audio isn't there yet is tried again a minute later, when its chat is read again for it, and at most once a minute however often the chat is read. It fails at the fifth try.
2. A queue beside the reads runs whisper-cli on the WAVs, one at a time, at low priority: the multilingual model ggml-large-v3-turbo-q5_0, whisper's own beam search, 4 threads, the language in `WA_VOICE_LANGUAGE` (`auto` lets whisper tell). A run that fails is tried once more 2 minutes later, and one that takes longer than 15 minutes is stopped. The WAV is deleted as soon as the note is transcribed or given up on.
3. The note's message text says where it stands, and that's what Claude reads, with a line in its prompt that transcribed text may be misheard:
   - `[voice note, transcribing]`
   - `[voice, transcribed] <the text>`
   - `[voice note, not transcribed: <reason>]`: transcription is off, whisper not installed, no speech heard, took too long, or the audio never came out of the page.
4. A thread waits for its notes' transcripts up to 20 minutes after a note was seen (`WA_VOICE_WAIT_MINUTES`). Then the note fails with "took too long" and the thread goes on. `--force` skips the quiet window, not this wait.

The owner's own notes are transcribed too. A thread where only he wrote still costs no call.

On the Pro, under its usual load, a 3:15 Turkish note takes about 140 seconds, and every note pays about 25 seconds to load the model. Taking a 1.75-second note's audio out of the page takes 0.35 seconds (a 56 KB WAV). (why: docs/decisions/0024-whatsapp-voice-notes.md)

**Who reads it.** "Voice notes as text" in a chat's settings is Only me (`voice` is `me`) or Everyone in the chat (`everyone`).

**In ManaMeet.** The summary shows above the folded transcript. A note without a summary shows its first two lines, with Show more when needed. The note's menu offers Send summary to chat, Send transcript to chat, and Copy transcript when the text is available. A manual send uses `POST /send` with `kind` and `replyTo`, and quotes the original note.

**Summary.** Claude writes two or three lines for a note of 20 seconds or more, once, for the page (`voice.summary` in `state.json`). Notes of unknown length use a 300-character transcript minimum. Claude gets no tools and may spend up to $0.15 on it.

**Posting back.** With Everyone in the chat, the transcript goes into the chat as a quoted reply to its note, as soon as it's there. Only the transcript does: the summary is for the owner's page. If that fails, the log, Telegram and Mana's Notifications say so. The watcher checks that the chat still wants it before sending. Automatic sending needs `WA_COCKPIT_SECRET`; without it, a post-back waits for approval. The text limit is 4000 characters. Fixture and `--once` runs log what they would have posted. See [decision 0047](../../docs/decisions/0047-whatsapp-voice-output-and-telegram-alerts.md).

**Whose account posts it.** Mana's own, in a group it is in, also where its answers wait for the owner; the owner's everywhere else, and where Mana was told to ignore the group. The owner's watcher transcribes the note either way and hands the text to Mana's watcher (`POST /drafts` on its port, with the secret). Mana's takes it only for a voice note it has read in that chat itself, in a group whose entry in the owner's list says Everyone in the chat, so a group with a borrowed title gets nothing. It is one account or the other: a transcript Mana's can't post isn't posted from the owner's. While Mana's hasn't read the note, or isn't running, the owner's asks again for 4 minutes (`HAND_OVER_WAITS_MS`), then tells the owner. Mana's copy of the note gets the text too. A posted transcript isn't read as anybody's own message: the triage and Mana's answers leave it out, since the note already says it (`isPostedBack`). (why: docs/decisions/0065-mana-posts-the-transcripts-unless-it-ignores-the-group.md)

**Setup.** `tools/whatsapp/install-whisper.sh` installs Homebrew's whisper-cpp when whisper-cli is missing, and downloads the model into the repo's tools/whisper/models (gitignored) as a `.part` file, renamed once its sha256 matches. `--check` changes nothing and exits 1 when something is missing. The watcher looks for both on every read, so it needs no restart after the install. Without them every note fails with "whisper not installed", and the log names what's missing. The Pro has both: whisper-cli in /usr/local/bin (Homebrew's whisper-cpp) and the model.

## Telegram

Telegram carries alerts for review and failures, along with issue updates. Draft alerts identify the chat. Voice-note text and successful answers to @mana stay with their conversations. The messages are made in one place, `lib/telegram-messages.mjs` (`test/telegram-messages.test.mjs` has each shape), and sent in Telegram's HTML mode with every text escaped (`lib/telegram.mjs`). When Telegram can't read one it goes again as plain text, and when it refuses a button, without its buttons.

- **Issues**, one message per triage: "Maya · Ops chat, for Quote portal: <the problem>" for a new one (the project only when it isn't the chat's name), "…, more on #14: …" for one that goes on, and "…, says #14 is done: …" with the state it could get. Under it, what else there is to know: "Already answered in #9: …", "Came up before in #9.", "Not filed. Which project is it?", "+ Task: …" or "+ Note: …" for what Mana made for it. A row of buttons per issue: Sheet, Task, Note ("Sheet #14" when there are several issues). Past 10 issues the rest are counted, with a button to the chat.
- **What Mana found out**: "Quote portal: <what happens there today>" and "A reply for Maya" with words to copy, or to send from the page. Nothing of it has been sent to anyone.
- **A draft waiting**: "Draft ready to review in Quote portal.", updated with the outcome. Review and decide it in ManaMeet.
- **A send nobody was asked about** (an agent's on his chat approval, a voice note posted back on its own, Mana's answer) gets a message when it fails. His own messages from the cockpit get none.
- **A voice post-back that failed** says what happened: "Couldn't post the voice note's transcript back to Quote portal: Mana couldn't queue it."
- **A sheet that can't take problems any more**, once: "Mana can't open "Quote portal backlog" any more. Share it again with <Mana's Google address>. Until then Mana keeps what people report itself."
- **Something stopped**: listening ("WhatsApp stopped reading at 21:38. Restart it in Mana.", then "WhatsApp is reading again after 13 min off."), the link to WhatsApp ("WhatsApp got logged out at 21:38, so no chat is read. Scan the code in Mana to link it again."), a chat's triage after three failures in a row ("What came in on Quote portal isn't filed yet. Google Sheets isn't answering right now. Mana will try again by itself."). Open in Mana goes to the WhatsApp page's Dashboard (`#/app/whatsapp?view=dashboard`) or to the chat.

Without Telegram settings, and in dev's copy, each message goes to the log instead, bold as `*…*` and its buttons on a line under it. (why: docs/decisions/0038-whatsapp-telegram-like-the-chat.md)

## Notifications

What went wrong is also a card in Mana's Notifications, the sidebar entry with the dot: one plain sentence, and a button that opens its chat on the WhatsApp page (`#/app/whatsapp?chat=<name>`), or the page's Dashboard when it's about no chat. The chat on the page shows none of these: it shows what's in WhatsApp. The cards are made in `lib/notices.mjs`, with Telegram's words where Telegram hears of it too:

- **A send that failed**, whoever sent it (the owner from the cockpit, an agent, a voice note's post-back, Mana's answer to an @mana): "Couldn't send to Sam Lee: another chat was open in WhatsApp.", the start of its text under it.
- **A voice note's post-back** that didn't happen: "Couldn't post the voice note's transcript back to Quote portal: Mana couldn't queue it."
- **A chat's triage** after three failures in a row, in Telegram's words. It goes once a triage of that chat goes through.
- **A sheet** that can't take problems any more, in Telegram's words, gone once it can; and a sheet nothing claims that may be for a chat: "Is "Orders 2027" for the Ops chat?", gone once the owner says yes or no there.
- **A chat's Replies** that gave up on a call or a question: "Mana couldn't answer @mana in Ops: Claude took too long."
- **The owner's own chat with Mana**: a turn that failed, "Mana couldn't answer you in Alex Ireland: it took more than 5 minutes.", with whether some of it may be done under it; and two reads in a row that couldn't prove the chat is his, "Mana couldn't check that Alex Ireland is your own chat, so it isn't answering there.", gone once a read can.
- **Listening** off for 2 minutes ("WhatsApp stopped reading at 21:38. Restart it in Mana."), gone once it reads again; **the link** to WhatsApp ("WhatsApp got logged out at 21:38, so no chat is read. …"), gone once it's linked again.

The watcher posts them through the cockpit's loopback with `WA_COCKPIT_SECRET` (`POST /api/whatsapp/actions/notify`, answered by `dashboard/src/lib/whatsapp-actions.ts`), as it asks for week tasks and notes. Each card has a key, and the cockpit keeps one card per key, ever, so a retry or the same failure told twice adds nothing; `POST /api/whatsapp/actions/clear` takes away the cards of something that's over. A cockpit that doesn't answer is asked again after 1, 5, 30 and 120 seconds. Without the secret, in dev's copy, and in a fixture run that names no `WA_COCKPIT_API`, the log says what the card would have said (`notifications: off (…)`), never the message's text.

## What agents see without asking

A watched chat belongs to an app when its `project` in `groups.json` names the app (any of its names, its folder or its repo). An agent working on that app hears about the chat in two places, both read from the watcher's files and never from WhatsApp, so they work the same whichever WhatsApp account the watcher is linked to:

- **start_session** carries a `whatsapp` block: the app's watched chats and every message in them since that app's last start_session (the first time, the last 3 days), at most 40, as "Maya in Quote portal, 2 min ago: …".
- **A per-message hook** on the owner's Macs (mana-whatsapp-news.py, installed with the owner's agent docs) adds what came in since the session's last look to each of his messages, at most 20. It asks the Pro over one shared ssh connection (`mcp/src/whatsapp-news-cli.js`), about 0.9 s a message; the first message of a session only starts the connection, a folder whose app has no watched chat isn't asked about again for an hour, and anything that fails adds nothing.

Both keep their place in `news-cursors.json` here. Both mark the text as written by other people, and remind the agent that "reply with X" from the owner means sending X exactly, with his words as authorization (see "Sent on chat approval").

## The cockpit's page

Tools → ManaMeet (`dashboard/client/src/components/whatsapp`). The connected WhatsApp workspace is owner only.

- **The list:** the watched chats, newest activity first, each with its last message, its project when it has one, an unread count (kept in that browser) and how many drafts wait for the owner. The search filters chats already in Mana. Profile photos come from the linked session when available, with initials as a fallback. Send-only lists the chats Mana only sends to. A chat WhatsApp Web can't find, or can't tell from another, or whose triage keeps failing, says so in red in place of its last message. The list is the page's nav.
- **The open chat:** its name and project in the header. Hovering the header shows the contact's number. Clicking the name opens the chat's settings. Its messages as they are in WhatsApp: a message that never went out (a send that failed, a draft refused, expired or skipped) isn't there, and a send that failed is a card in Mana's Notifications instead (see "Notifications"). A voice note shows its summary and transcript, with its processing status while waiting or on failure. Each message has a menu, as in WhatsApp: the ⌄ in its bubble's corner (on hover, always on a phone), or a right-click on the bubble. A voice note's holds Send summary to chat, Send transcript to chat and Copy transcript, a text's Copy. What Mana did about a batch of incoming messages sits in small tags beside its last message's time: the rows it filed or added to, with a link to each and to the sheet, a row that already answers it, what it noted by its own numbers, Task and Plan (a link to its note), Not an issue (Claude's reasons on a click), Before watching, Checks for issues at 10:57 while the thread isn't quiet yet, Waiting for a transcript, Checks again at 11:30 after a triage that failed, or Paused. What Mana found out in a project's code sits there too, with the reply it drafted. An issue Mana wasn't sure about is there in full, with a list to pick its project or sheet from and File it. The tags come from the watcher's own record (`state.json`, `triage.jsonl` and `skipped.jsonl` through `lib/chats.mjs`); a message whose triage left no record the watcher can find says only Checked. Who sent a message Mana wrote is a tag too: Sent by Mana, Mana's answer, On your chat approval. A message that called Mana and got no answer says Not answered, the reason on a click. Drafts waiting for the owner sit at the foot with Send and Skip, their label on its own line over the text, a draft answer's "Draft answer to <who asked>". The header says Paused while the chat is paused. The composer sends at once (`POST /send`).
- **Add chat:** the plus in the chat list opens recent chats from WhatsApp. Search by name or number to find an older chat. Each result shows its name, its last message and time, group or contact when its picture says so, its number when the title is one, and whether it's in Mana already. Picking one opens it in WhatsApp to read who it is, then asks whether Mana watches it or only sends to it.
- **Settings:** the button at the top of the list opens them in the right pane, full width, and shows as active. The list stays beside them with a Watcher row at its top, and a chat clicked in the list shows its settings. The button again, or Back to chat, returns to the conversation. On a phone the list comes first, then the pane, with a way back.
  - A chat's settings: who it is in WhatsApp (Find it again when Mana can't find it there), Replies (Off, Suggest, Live), Voice notes as text (Only me, Everyone in the chat), Instructions, What Mana does here in plain lines, Pause (Resume once paused; see "Pause") and Stop watching. Each saves as it's made or left. The lines say which sheet problems go in and why, with Not this sheet beside it, and ask about a sheet that may be the chat's (`GET /sheets` and `POST /sheets/decide` through the cockpit). In a group Mana's own account is in too, Replies are what Mana's account does there, and the instructions are the ones in the owner's list. In Settings, a paused chat's row says Paused under its name.
  - The Dashboard, the first row: the watcher in one quiet line while it works, in red with the reason and Restart watcher while it doesn't, and under it the paused chats in one quiet line ("Paused: Quote portal"), each name opening its settings; Waiting for you (drafts for Send or Skip, a chat Mana can't read or file, a send that failed in the last day, each opening its chat); today's and the past week's numbers (messages read, issues filed, rows updated, tasks added, notes written, voice notes, messages sent split by how: approved, on chat approval, from voice notes, typed by you, Mana's answers; drafts suggested; Claude's cost, the triage's and the replies'); and, folded, listening, the last read, pairing, a restart and the log. A failed send has a small Dismiss that takes it off Waiting for you for good (`work/dismissed.json`); it still shows in its chat and in the failed count. The numbers and the list are `GET /api/whatsapp/dashboard` (`dashboard/src/lib/whatsapp-dashboard.ts`), read from the files here, so they show while the watcher is down.

The page reads `/status` every 5 seconds while it's open, and the chat list and the open chat again when the status shows something moved. The settings come from `groups.json` through the cockpit, so the chats show while the watcher is down. Public Mana lists the owner’s direct visitor chat above the fictional examples (`dashboard/client/src/demo/whatsapp.ts`). It uses the existing visitor chat service. Actions in the fictional chats are simulated. (why: docs/decisions/0027-whatsapp-page.md, docs/decisions/0029-whatsapp-settings-in-the-right-pane.md)

### Attachments, reactions and photos

The watcher reads reaction icons and captures media that WhatsApp Web already loaded in a watched chat. It keeps files up to 8 MB in `work/attachments/`, outside the message JSON. The owner-only cockpit proxy serves a file by key. Reactions update when a chat is read again. In a group it takes each sender's WhatsApp photo, looked at again once a day (`state.faces`), and every message of theirs shows it; a sender whose photo WhatsApp doesn't show has their initials. Older media that the current read cannot reach shows as unavailable. Files without a remaining message or avatar reference are swept after one hour.

## Setup on the Pro

```sh
cd <the repo on the server> && tools/whatsapp/install.sh
```

The installer makes `~/.mana/whatsapp` (mode 700), copies `env.example` and `groups.example.json` there if `env` or `groups.json` is missing (mode 600), writes `~/Library/LaunchAgents/ai.mana.whatsapp.plist` pointing at the repo's `watcher.mjs`, and loads it. `--no-load` writes the files only. The job runs straight from the repo: after a ship, rerun the installer or `launchctl kickstart -k gui/$(id -u)/ai.mana.whatsapp` to restart it on the new code.

Then:

- **Telegram:** set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in `~/.mana/whatsapp/env`.
- **Google:** put the service account key at `~/.mana/whatsapp/google-service-account.json` switch on the Google Sheets API and the Google Drive API in the key's Google Cloud project, and share sheets with the key's `client_email` as an editor (`/status` names it as `sheetsEmail`). Drive is asked for one thing, the list of what's shared; without it only the sheets that older entries name go on working.
- **Pairing:** open the cockpit's `/api/whatsapp/pair` and scan the code from the phone: WhatsApp, Settings, Linked devices, Link a device. The page refreshes the code every 10 seconds, and the watcher asks WhatsApp Web for a new one when the old one expires. The login stays in `~/.mana/whatsapp/profile` across restarts.
- **The 14-day rule:** WhatsApp logs linked devices out when the phone hasn't been online for about 14 days. If that happens, the watcher pings Telegram once and the pairing page shows a fresh code.
- **Voice notes:** `tools/whatsapp/install-whisper.sh` puts whisper-cli and its model in place (see "Voice notes"). The Pro has both already.

## The group map

`~/.mana/whatsapp/groups.json`. The watcher reads it before every read and at least every 2 minutes while it listens, so adding or changing a chat needs no restart. An entry with mistakes is skipped, and the log and `/status` (`groupsProblem`) say what's wrong.

```json
{
  "sendTo": ["Quote portal", { "name": "Ben (Dublin)", "title": "Ben", "phone": "+44 7700 900123" }],
  "groups": [
    {
      "name": "Quote portal",
      "context": "People at Acme report what goes wrong in the Quote portal, and ask for changes. Maya decides what comes first.\n\nWrite rows in English.",
      "replies": "suggest",
      "voice": "me"
    }
  ]
}
```

| Field | What it does |
|---|---|
| `name` | Mana's name for the chat, unique in the file. Without `title`, it's also the chat's title in WhatsApp, which the watcher searches for. |
| `title` | The chat's title in WhatsApp, when it isn't `name` (two contacts called Ben need two names in Mana). |
| `phone`, `jid` | Who the chat is: a contact's number, its WhatsApp id. Add chat and the reads fill them in (see "Which chat is which"). |
| `replies` | `off`, `suggest` or `live`. Default `off`. See "Replies". |
| `voice` | `me` or `everyone`: who gets a voice note as text. Default `me`. See "Voice notes". |
| `context` | The owner's instructions in plain words, which Claude reads with every call about the chat: what it is, who's in it, what to file and what not, which language to write in. It can be empty. |
| `does` | What Mana understood of the instructions, `{ of, file, tasks, briefs, notes }`, each habit `auto` or `off`. The cockpit writes it when they're saved. `of` is a hash of them: for other instructions than those, it counts for nothing. |
| `project` | Optional, and only a hint. The project the chat is usually about, when its name doesn't say so. An issue still goes to the project it's about. |
| `timeZone` | Optional. The chat's clock for times and dates, when it isn't the owner's. The cockpit sets none. |
| `paused` | `true`: the watcher doesn't open, read or act on the chat until it's resumed. See "Pause". |
| `access`, `owner` | On Mana's own account only: what the owner decided about the chat, and whether it's his own. The page writes both. See "Mana's own account". |

**An older entry** has switches (`sheetEnabled`, `tasksEnabled`, `notesEnabled`, `draftAnswers`, `manaAnswers`, `transcribe`), a model of its own, or a sheet block at the bottom of its instructions. The watcher reads it as one of today's (`foldEntry` in `lib/chat-entry.mjs`): `manaAnswers` is Live, `draftAnswers` alone is Suggest, a transcript that was posted back on its own is Everyone in the chat, and the sheet's link settles that sheet for the chat, by its gid, whatever its tab is called now. A sheet that was switched off settles nothing. The cockpit reads it the same way (`foldEntry` in `dashboard/src/lib/whatsapp-model.ts`) and writes today's shape on its next save; `test/fold-cases.json` holds the cases both are tested on.

`sendTo`, at the top level, lists the chats a draft may go to besides the watched ones, groups or people: each a name, or an entry with `name` and, as a watched chat has them, `title`, `phone` and `jid`. It's read with the rest of the file, and before every draft. An entry that doesn't read is dropped with a `groups: sendTo` line in the log; with no `sendTo` and no groups, every draft is refused.

## Settings

`~/.mana/whatsapp/env`, `KEY=value` lines, mode 600. The process environment wins. Restart after a change.

| Key | Default | |
|---|---|---|
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | none | Without them the pings only go to the log. |
| `WA_GOOGLE_KEY` | `~/.mana/whatsapp/google-service-account.json` | The service account key. |
| `WA_MCP_CONFIG` | none | An MCP config naming Mana's memory server as the owner file's `memoryServer` (default `mana`). With it, Claude can look things up in Mana's memory while it sorts a thread (`recall`, `get_project_context`, at most 8 turns). Without it, Claude gets no tools. `/status` says which as `triageTools` (`memory` or `none`). |
| `WA_CLAUDE_BIN` | the first that exists of `/usr/local/bin/claude`, `/opt/homebrew/bin/claude`, `~/.npm-global/bin/claude`, `~/.local/bin/claude`; else `claude` on the PATH | The CLI, on this machine's own Claude login. |
| `WA_MODEL` | `claude-opus-5-6` | The model when Settings › General › WhatsApp picks none (see "Which Claude"). |
| `WA_TRIAGE_CAP_USD` | `0.60` | The most one call about a sheet may spend, and with the next one, a triage (at least 0.05). |
| `WA_NOTES_CAP_USD` | `1.20` | The most one triage may spend, since a plan per issue is a longer answer. The higher of the two counts. |
| `WA_REPLY_CAP_USD` | `0.25` | The most one reply call without tools may spend: a draft answer, a judgement, or an answer from the thread alone (at least 0.05). What a room's turn may cost is the cockpit's. |
| `WA_MY_NAMES` | the owner file's `firstName` | What people call the owner in their chats, comma-separated: a group message naming him may be a question for him (see "Replies"). |
| `WA_POLL_SECONDS` | `90` | Fixture runs (`--no-chrome`) only: how often they read the fixture (at least 15). WhatsApp Web is read when listening hears a change (see "Listening"), never on a timer. |
| `WA_QUIET_MINUTES` | `15` | How long a thread must be quiet before its triage. |
| `WA_PORT` | `8846` | The loopback port. The cockpit's `MANA_WHATSAPP_PORT` must match. |
| `WA_COCKPIT_URL` | the owner file's `publicUrl` (`MANA_PUBLIC_URL`), else the cockpit on this machine | Where Telegram's buttons and the links to a chat and a note in week tasks and notes point, and older draft messages' Send and Skip. |
| `WA_APPROVAL_BOT_TOKEN` | none | A second Telegram bot, with no webhook. With it, the draft messages come from it, and older draft messages' Send and Skip buttons decide in Telegram (see "Send and Skip in Telegram"). Without it, the draft messages go through `TELEGRAM_BOT_TOKEN`. |
| `WA_DRAFT_TTL_HOURS` | `24` | How long a draft waits for an answer (1 to 168). |
| `WA_COCKPIT_SECRET` | none | The cockpit's way to approve and reject without a draft's key, to send the owner's own messages and to pick a chat in Add chat, what lets a voice note's post-back send at once, the watcher's way to have the cockpit do anything (tasks, notes, rooms, looks, cards), and the cockpit's way to a chat's sheets. The cockpit reads it from this file. At least 16 characters (`openssl rand -hex 32`); shorter keeps that door shut. Never logged. |
| `WA_COCKPIT_API` | `http://127.0.0.1:7317` | Where the watcher asks the cockpit. Only an `http` address on this machine with no path; anything else falls back to the default, since the secret goes with every call. |
| `WA_VOICE` | `1` | `0` turns voice-note transcription off for every chat. |
| `WA_WHISPER_BIN` | `/usr/local/bin/whisper-cli`, then `/opt/homebrew/bin/whisper-cli`, then `whisper-cli` on the PATH | |
| `WA_WHISPER_MODEL` | the repo's tools/whisper/models/ggml-large-v3-turbo-q5_0.bin | |
| `WA_VOICE_LANGUAGE` | `auto` | The language whisper listens for (`tr`, `en`, `de`); `auto` lets it tell. |
| `WA_VOICE_TIMEOUT_MINUTES` | `15` | The most one whisper run may take. |
| `WA_VOICE_WAIT_MINUTES` | `20` | How long a thread waits for its voice notes' transcripts. |
| `WA_CHROME` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` | |
| `WA_USER_AGENT` | desktop Chrome with the installed version | What WhatsApp Web sees. |
| `WA_SNAPSHOT` | off | `1` runs dev's copy of production (see "Dev's copy"). `scripts/dev/up.sh` sets it; the Pro never does. |

`WA_HOME` moves the whole `~/.mana/whatsapp` folder. It's for tests and dry runs; launchd doesn't set it.

## Files

Everything lives in `~/.mana/whatsapp`, outside the repo:

- `state.json`: messages from the last 30 days (handled or not), the last 2000 message ids per group, retry state, the issues Mana numbered itself (`issues`, each kept 30 days after its last update; the count never goes back), the looks still to come (`looks`), the owner's projects as the cockpit last named them (`apps`), the paused chats (`paused`, `rebase`; see "Pause"), since when each chat's Replies are on (`replies`), on Mana's own account the numbers whose chat the owner confirmed as his (`owners`), and on a message what its Replies did (`ask`, `mana`), what Mana did for it on request (`did`), whether WhatsApp marks it as forwarded (`forwarded`) and, in his own chat with Mana, the number it was proven to come from (`proof`). Written atomically. Messages it never triages are kept too, marked `history`: what was on screen at a chat's first read (also `firstRead`) and older history WhatsApp Web loads late. They go 30 days after their own date, the rest 30 days after they were seen.
- `triage.jsonl`: one line per triage: when, a key, group, message ids, items (each issue with its project and, by what became of it, its sheet, tab, No and row, `updated`, `closes`, `known`, `noted` or `asked`, and its `task` and `note`), the sheets written, cost, the `model` that answered (with its `effort` when it wasn't normal; neither for a kept answer), and the `tasks` added and `notes` written. What a look found is a line of its own with the same key and a `look`.
- `sheets.json`: the sheets shared with Mana, whose each is and why, how each is laid out, and what the owner refused (`lib/sheet-links.mjs`). Only the owner's watcher writes it; mode 600.
- `sheet-changes.jsonl`: every write into a sheet, one line each: when, for which chat and on whose word, the row, and each cell from what to what; mode 600. Undo and the page read it.
- `claude.json`: the default model and effort for every chat, `{ model, effort, updatedAt }`, which the cockpit writes from Settings › General › WhatsApp (see "Which Claude"). The watcher only reads it.
- `actions.json`: the cockpit's index of the week tasks and notes it made, by issue (see "Tasks and notes"), kept a year; mode 600. The watcher never reads it.
- `skipped.jsonl`: one line per skip: who, and Claude's reason.
- `profile/`: Chrome's profile, with the WhatsApp Web login. Deleting it unlinks the Pro.
- `work/`: the working folder for the `claude` calls, and the drafts' files:
  - `work/drafts.jsonl`: the queue. Each change appends the whole draft (the last line per id wins), and past 2000 lines the file is rewritten. Drafts decided more than 7 days ago are dropped. It holds the keys; mode 600.
  - `work/approvals.json`: the approval bot's place in Telegram's updates, so a restart neither replays a press nor loses one.
  - `work/sent.jsonl`: The owner's record of every send and failed send, text included; Mana's answer has `mana: true` and the message it answers (`answers`). Mode 600.
  - `work/dismissed.json`: the failed sends the owner dismissed on the Dashboard, by draft id, for a week. The cockpit writes it; the watcher never reads it.
  - `work/voice/`: voice notes' WAVs (mode 600, named by a hash of the message id), each only until its note is transcribed or given up on.

The log is `~/Library/Logs/mana-whatsapp.log`: a line per read with counts, saying why it read (`read (change):`, `read (catch-up):`, `read (retry):`, `read (voice note):`, `read (check now):`), a `change:` line for each change listening hears, `listen:` lines when listening stops, tries again and comes back, a line per triage, per draft and per reply (`replies Quote portal:`), per look (`look Quote portal (…)`), per change on request (`sheet Quote portal:`) and per thing learned about a sheet (`sheets:`), a line per Add chat search and pick (`search:`, `resolve:`; a failed pick says why), a `pause` line when a chat is paused or resumed, and errors tagged with their step (`error chrome:`, `error read Quote portal:`, `error triage Quote portal (sheet):`). Draft alerts and send failure logs omit message text. Fixture runs can log their test transcript.

## Adding a group

1. Make sure the owner's WhatsApp is in the group.
2. Add it with Add chat on the cockpit's page, which finds it in WhatsApp and writes its entry. By hand: an entry in `groups.json` with `name`, plus `title` when Mana's name isn't WhatsApp's.
3. For a sheet, share it with Mana's Google address. When neither its name nor its tabs say whose it is, name it in the chat's instructions, or send its link in the chat.

Within 2 minutes the watcher reads it once to catch up, or at once with Check now; after that, whenever a new message changes its row. The first read of a group is a baseline: it keeps the messages already on screen as history and triages none of them, so only messages that arrive after that count. The cockpit shows them under "Before watching", and the MCP tool whatsapp_messages returns them with `history: true`.

## Testing without WhatsApp

```sh
node --test tools/whatsapp/test/                     # all the tests, no network, no Chrome
WA_HOME=/tmp/wa-test node tools/whatsapp/watcher.mjs --once --no-chrome
```

- `--once` reads once, triages once and exits (1 if a triage failed).
- `--no-chrome` reads `fixture.json` in the watcher's folder instead of WhatsApp, every `WA_POLL_SECONDS` since it has no chat list to listen to. Its shape is a list of messages per group name (`fixture.example.json`). Fixture messages count as quiet already. Without a Google key nothing is written, sent or marked; the log shows the issues and the ping it would have sent. Claude is still called. A second run reuses its answer for the same messages for a day; delete `state.json` to ask again.
- `--force` triages now, without the quiet window or a retry pause.
- `WA_SNAPSHOT=1` runs the watcher as dev's copy of production (see "Dev's copy").
- A fixture row with `"voice": true` and `"audio": "note.wav"` (a WAV, absolute or relative to the fixture's folder) goes through whisper like a real voice note; without `audio` it fails. A row with `"voice": { "status": "done" }` and its text arrives already transcribed, as in `fixture.example.json`.

For a dry run of the example: copy `groups.example.json` to `/tmp/wa-test/groups.json` and `fixture.example.json` to `/tmp/wa-test/fixture.json`, then run the command above.

On the Pro, with the job running: `curl -s -X POST 'http://127.0.0.1:8846/poll?force=1'` reads now and triages without waiting.

## Loopback endpoints

`127.0.0.1:8846`, loopback only. A request with another `Host` (421) or with an `Origin` header, which browsers send (403), is refused.

- `GET /status`: `state` (`starting`, `qr`, `linked`, `error`; `snapshot` in dev's copy), `mode` (`whatsapp`, `fixture`, `snapshot`), `page` (what WhatsApp Web shows: `loading`, `qr-wait`, `unknown`, ...), `since`, `lastError`, `qrAt`, `lastPoll` (the last read), `listening`, `listenProblem`, `listenProblemSince` and `lastChange` (see "Listening"), `nextPoll` and `pollSeconds` (fixture runs only, else null), per group `lastRead`, `lastNew`, `messages`, `waiting`, `voicePending` (voice notes waiting for a transcript), `lastTriage`, `result` (how opening the chat went) and `failing`, `transcribing` (whisper is running), and `drafts` (pending, sent and failed counts), `sendTo`, `approvalBot`, `triageTools`, and in dev's copy `snapshot` (`pulledAt`). Counts and names only, never message text.
- `GET /qr.png`: the pairing QR while WhatsApp Web shows one; otherwise 404 with the state.
- `GET /shot.png`: the whole page, for debugging.
- `POST /poll`: read every watched chat now, a catch-up read (`read (check now)` in the log), and start a triage (`?force=1` skips the quiet window). It reads while listening is off too, as long as WhatsApp Web is linked. It answers after the read; the triage's outcome shows in `/status` and the log.
- `GET /chats`: the cockpit page's list: each watched chat with who it is as far as `groups.json` says (title, id, number, type), its last message, project, the times of its last incoming messages (for the unread count), drafts waiting, whether its triage is failing, and for one Mana's own account is in too, what that account calls it and does there (`manaHere`); then the send-only chats with their last draft. Previews only.
- `GET /messages?chat=&n=&before=`: one chat's messages, oldest first (`n` of them, default 100, at most 200; `before` a message id for older ones), with what Mana did about each incoming batch and the chat's drafts (`lib/chats.mjs`). 404 for a chat that's neither watched nor sent to.
- `POST /sheet`: what people in a chat ask Mana to do in its sheet, sent by the cockpit's room: `{account, chat, op, by, from}` with `op` `look` (`sheet?`, `find?`, `no?`, `tab?`, `limit?`), `add` (`cells`, `sheet?`, `tab?`), `change` (`ref`, `cells`) or `undo`. `account` is `owner` or `mana`, `from` the messages that asked, `cells` the columns to write by their header, `ref` a row as `look` gave it. On the owner's watcher only, with the cockpit's `x-mana-secret`. 403 when Mana doesn't work in the chat (paused, or on Mana's account not let in), 404 for a chat nobody has, 409 with a sentence to say in the chat when it can't be done. The same request again within an hour is answered again and not done again.
- `POST /told`: something the owner said about a chat for good, sent by the chat's room: `{account, chat, words, sheet?, from}`. `words` goes into the chat's instructions through the cockpit (`PATCH /api/whatsapp/chat`), and the sheet whose name or link `sheet` gives, out of `words`, is the chat's from then on: `{ok, sheet?, files?}`. 403 unless the owner wrote every message in `from` himself, 409 unless `words` stands in them exactly. In a group Mana's own account is in, the owner's account knows which messages are his. With the cockpit's `x-mana-secret`.
- `GET /sheets?account=&chat=`: a chat's sheets, `{chat, sheets, maybe, changes}`: each with its link, what it's good for (`job`: `log` or `reference`), whether Mana may edit it, and why it's the chat's; those that may be; the last 5 changes. With the cockpit's `x-mana-secret`.
- `POST /sheets/decide`: `{account, chat, id, use}`, the owner's word on whether a sheet is the chat's, answered like `GET /sheets`. With `x-mana-secret` and `x-mana-user`. Only a sheet the page already showed for the chat.
- `GET /places`: where an issue Mana wasn't sure about can go, `{projects: [{id, name}], sheets: [{id, name}]}`: the owner's projects, and the sheets with a tab for problems that no project has. With `x-mana-secret` and `x-mana-user`.
- `POST /place`: `{chat, key, i, to}`: he says where one goes. `key` is its batch's and `i` its place among the batch's issues, as `GET /messages` gives them; `to` is `{app}`, `{sheet}` or null for nowhere. Answered `{ok, no}` once it's filed. 409 for one that's settled or being filed. With `x-mana-secret` and `x-mana-user`, on the owner's watcher only.
- `GET /search?q=`: Add chat's list. With a blank query it returns up to 20 rows WhatsApp Web is already showing, in list order, with an opaque `browseKey` per row. It requires the cockpit's `x-mana-secret` and `x-mana-user`. A nonempty query searches WhatsApp by name or number, with the same 20-result cap. Rows include available name, type, preview, time, phone, and whether the chat is watched or send-only. Both take a turn on Chrome. A fixture run or dev's copy uses the chats the watcher knows.
- `POST /resolve`: `{q, index, name, browseKey?}`, only with the cockpit's `x-mana-secret` and `x-mana-user`. A blank `q` requires the recent row's `browseKey`, so a stale or moved row cannot open the wrong chat. Rows that WhatsApp draws identically require a search by number. Resolving opens the selected result and returns `{name, type, jid, phone}` from the chat header and contact info when available. A changed result returns 404. Each pick logs a `resolve:` line.
- `POST /send`: The owner's own message, `{chat, text}`, typed in the cockpit, or Send summary to chat or Send transcript to chat in a voice note's menu, `{chat, kind, replyTo}` (the note's id; the text is the note's transcript or summary, and it goes out quoting the note). Only with the cockpit's `x-mana-secret` and `x-mana-user`; 201 with the draft, already approved, and it goes out at once. 400 when the note isn't in the watcher's copy of the chat, or has no transcript or summary to send.
- `POST /access`: on Mana's own account, whether Mana talks in a chat, `{chat, decision}` with `open`, `once`, `ignore` or `hold`, or whether it's the owner's own, with `mine` or `notmine`. Only with the cockpit's `x-mana-secret` and `x-mana-user`. 409 with the reason: any of the first four in his own chat, `once` with no suggested reply waiting, `mine` in a group, without a number, or with a number he confirmed for another chat, `notmine` in a chat he never confirmed.
- `POST /drafts`: queue a draft, `{chat, text, from?, auto?, kind?, replyTo?}`. 201 with the draft, 403 when the chat isn't allowed, 400 when the draft is wrong (empty, over 4000 characters), 503 while the watcher stops or runs with `--once`.
- `GET /drafts`: every pending and approved draft and the last 50 decided ones, newest first, without keys. `?status=pending,failed` and `?n=` narrow it.
- `GET /drafts/<id>?k=<key>`: one draft, for the approve page. A wrong id and a wrong key both answer 404.
- `POST /drafts/<id>/approve`, `POST /drafts/<id>/reject`: with `{key}`, or the cockpit's `x-mana-secret` and `x-mana-user`. 403 for a wrong key, 409 when the draft is already decided or expired.
- `GET /approve`: the approve page older draft messages' Send and Skip links open (through the cockpit's `/api/whatsapp/approve`). It's the same page for every draft: it reads the id and key from its own address and asks the routes above.

## Dev's copy

Dev Mana on the Mac (`scripts/dev/up.sh`, OpenPort's Mana:dev) runs this watcher on a copy of production's files, so the WhatsApp page in dev shows the owner's real chats while nothing reaches WhatsApp, Telegram or any host but the Mac.

- **The copy.** `scripts/dev/pull-prod-data.sh` reads `~/.mana/whatsapp` on the Pro, read-only, by name: `groups.json`, `claude.json`, `state.json`, `triage.jsonl`, `skipped.jsonl`, `work/drafts.jsonl`, `work/sent.jsonl` and `work/dismissed.json`, plus the last 2000 lines of the log, into dev-data/whatsapp in the sandbox beside the checkout (its PULLED.txt lists them). It doesn't take `sheets.json` or `sheet-changes.jsonl`, so the page shows no sheets there. It never copies the env file (the secrets), the Chrome profile (the linked session), `work/approvals.json` or voice audio, and `scripts/dev/scrub.mjs --whatsapp` removes any that turns up, gives every draft a new approval key and blanks approve-link keys and bot tokens in the log. Every start of Mana:dev pulls a fresh copy, which wipes whatever dev did in the last one.
- **The watcher.** `up.sh` starts it with `WA_SNAPSHOT=1` and `WA_HOME` on the copy, on `MANA_WHATSAPP_PORT` (the dev server's port plus 11429: 18846 beside 7417), with a throwaway `WA_COCKPIT_SECRET` it hands only to the dev server, and stops it with the rest. Its log is `watcher.log` in the copy, after the pulled tail, and the dev server's log view reads it there.
- **What it does.** It starts no Chrome, reads nothing, and runs no triage, reply, whisper or sheet write, and a fetch to any host but the Mac fails (`lib/snapshot.mjs`). The owner's Send, a voice note's Send summary or transcript to chat and an approved draft land in the copy as sent, marked "Dev, not sent" on the page. Send and Skip decide drafts in the copy. Each Telegram message goes to the log after `telegram (dev, not sent):` as the owner would read it, bold as `*…*` and its buttons on a line under it (`[Open in Mana → …]`). Settings save into the copy's `groups.json`. Add chat searches the chats the copy knows. `/status` says `state: "snapshot"` with `snapshot.pulledAt`, and the page says it's a copy. Restart on the page does nothing in dev: restart Mana:dev. (why: docs/decisions/0031-whatsapp-dev-copy.md)

## What it never does, and what it does anyway

- It types into a chat's composer and presses send only for a draft the owner approved, a message he sent from the cockpit, a voice note's text in a chat whose notes everyone may read, or Mana's answer in a chat he lets it answer, after checking the open chat is that chat (see "Which chat is which"). Reading and Add chat type only into the search box of the chat list.
- It never asks WhatsApp Web's own modules (its require, its store, webpack) for anything: it reads only what the page shows, and a test keeps every page script off them.
- A question to the owner never gets an answer in his name without him: it becomes a draft that waits for his Send. Only what's asked of Mana gets an answer on its own, signed "Mana: ".
- Claude never gets a tool that writes from the watcher. The week tasks and notes are the cockpit's writes, asked for by the watcher. What Mana changes for people in a chat goes through the cockpit's room, whose tools reach that chat's sheets, the owner's week and the project's inbox and nothing else, and what it changes for the owner through his own chat with it.
- Claude never decides which chat gets a sheet, and never sees one that isn't the chat's while it answers there.
- What Mana finds in a project's code goes to the owner alone, never into a chat by itself.
- The owner's memory answers in no chat but the ones he confirmed as his own, and there only while WhatsApp shows the number he confirmed.
- It never deletes a row, a column or a tab in a sheet, never overwrites a cell that changed since it looked or that holds a formula, and by itself never writes in the team's own columns. Between the last look and Google's write a moment is left in which a person's change could be lost.
- Opening a chat marks its messages read for the whole account, seconds after they land. The groups it watches lose their unread badges on the owner's phone, and senders see his read receipts.
- To take a voice note's audio it clicks the note's play button, with playback refused, in the chat it already has open. Nothing plays on the Pro. Whether WhatsApp then shows the sender the note as played (the blue microphone) isn't checked yet.
- A voice note's audio stays on the Pro only until the note is transcribed or given up on. The transcript stays in `state.json` with its message, like any message text.
- WhatsApp Web shows the first 770 or so characters of a long message and a Read more button. Before every read the watcher presses that button on each message on screen (`JS_READ_MORE`), by its name in the page, which is the same in every language. A message kept with only its start gets the rest at the next read that has it on screen. One that stays cut is read as far as it shows, ends "…", and the log says so.
- It reads only what WhatsApp Web has on screen when it opens a chat. After a long outage, or a long stretch without listening, messages older than what's on screen at the catch-up read are missed; history that WhatsApp Web loads later is recognised by its date and kept as history, never triaged.
- Chrome restarts once a day, and whenever it dies (waiting 10 seconds, doubling up to 5 minutes). A page that neither links nor shows a QR for 5 minutes is reloaded, twice, before Chrome restarts.
