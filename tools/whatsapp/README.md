# WhatsApp watcher

The Pro is linked to the owner's personal WhatsApp as a device, through WhatsApp Web in a headless Chrome. The watcher reads a chat (a group or a person) listed in `~/.mana/whatsapp/groups.json` a few seconds after a new message lands in it, and opens no chat on a timer (see "Listening"). It opens a chat only as itself, checked by its number or WhatsApp id where WhatsApp shows one (see "Which chat is which"). When a thread has been quiet for 15 minutes, Claude sorts its messages into issues and chatter, each issue becomes a row in the chat's Google Sheet, and the owner's Telegram gets the issues the way the chat said them (see "Telegram"). A chat can also have an issue that needs the owner added as a task in his week, and a note with a plan written per issue (see "What Claude can do"). Voice notes in a chat set to transcribe them become text first, and the WhatsApp page in Mana shows each one's transcript and summary (see "Voice notes"). It sends a WhatsApp message only after the owner approves that one message (on the cockpit's WhatsApp page, or in his chat with the agent that wrote it), a voice note's text in a chat he set to post them back, or Mana's own answer when it's called in a chat he lets it answer, and only to a chat in `sendTo` or a watched one (see "Sending, with the owner's approval"). A chat can also draft answers to questions for the owner, which wait for him like any draft (see "Replies"). A paused chat isn't opened, read or acted on until he resumes it (see "Pause"). Mana can also have a WhatsApp account of its own, read by a second copy of the watcher (see "Mana's own account"). Dev Mana on the Mac runs it on a copy of production's files and sends nothing (see "Dev's copy").

Runtime: `watcher.mjs`, kept alive by launchd (`ai.mana.whatsapp`). The cockpit's WhatsApp page shows the chats it reads, what Mana did with each message, and the watcher's status and pairing QR (see "The cockpit's page"), through the watcher's loopback port (owner only, `dashboard/src/lib/whatsapp.ts`). The QR is also at `/api/whatsapp/pair`.

## From message to row

1. A few seconds after a new message changes a watched chat's row in the chat list, the watcher opens that chat (it types the chat's title into the chat list's search box and checks the chat that opens is the one in `groups.json`) and reads the messages on screen. New message ids go into `state.json`. A new voice note's audio is taken from the page then, and transcribed in the background.
2. When a chat's newest unhandled message is 15 minutes old, the watcher reads the chat's sheet: its open rows (their status is the sheet's `newStatus`) and the others filed in the last 14 days, at most 40. A chat with its sheet off shows Claude the issues Mana numbered for it in the last 14 days instead. Then the thread goes to Claude: up to 100 messages, oldest first, with the chat's knowledge base (without its sheet block) and those rows. If only the owner wrote, nothing is read or asked and the thread is marked done. A thread with a voice note still being transcribed waits for it, up to 20 minutes after the note was seen.
3. Claude answers with items, each an issue or a skip. Messages about the same case come back as one issue, and an issue that goes on with one of the rows it was shown comes back as "update No 14". With the chat's task or note switch on, an issue also carries the task or the plan Claude proposes.
4. The watcher reads the tab again and writes. An update adds a dated line with what the new messages add to that row's problem (`07.12.2026: …`), adds new links to its link cell and replaces its steps; its No, date, status, the team's answer and the owner's decision stay. Each new issue gets a row at the end, numbered from the tab's highest No plus one: date, business, reporter, problem, link, status (`newStatus`), number and Claude's resolution steps. An update naming a No the tab doesn't have is filed as a new row, and the log says so.
5. The thread is marked done. Then, for a chat with them on, the cockpit adds the week tasks and writes the notes (see "What Claude can do").
6. Telegram gets one message with a block per issue, in the chat's words, and a button to each row (see "Telegram"). The outcome goes to `triage.jsonl`, each issue with its row and, for an update, `updated: true`; the skips go to `skipped.jsonl`.

If Claude or the sheet fails, the messages stay unhandled and the triage tries again after 2 minutes, then 5, then every hour. The third failure in a row sends one Telegram message saying, in plain words, whether the sheet or Claude failed. A sheet the watcher can't read fails the thread before Claude is asked. When only the sheet write failed, the retry reuses Claude's answer instead of paying for a new one. Updates are written before new rows, and an update written twice changes nothing, so a retry after a half-done write files nothing twice.

## What Claude can do

A chat's settings say what Mana does with what Claude reads there, a switch each: Fill a Google Sheet (`sheetEnabled`, on unless set `false`), Add tasks to my week (`tasksEnabled`) and Write a plan in my notes (`notesEnabled`), both off unless set `true`. Claude runs with no tools whatever is on: its answer proposes, per issue, and the watcher carries out only what the chat has on. The prompt asks only for what's on, so a chat pays for nothing else. With all three off, the chat is read (and its voice notes transcribed) but never sorted.

- **Week task.** With tasks on, Claude gives a `task` for an issue that needs the owner: a to-do of at most 8 words, starting with a verb, in the language the knowledge base gives for him (a line like "Alex's language: English"), else the language the rest is written in. The cockpit adds it to the current week (`POST /api/whatsapp/actions/task`) and files it under a goal as it does any new task. After its words come links to the chat (`#/app/whatsapp?chat=<name>`, which opens the WhatsApp page on that chat), the sheet row, and the plan when there is one. Claude's words go in as plain text: markdown and links in them are dropped.
- **Plan note.** With notes on, Claude gives a `plan` per issue: a title, the likely cause, steps, open questions, and a prompt for a coding session, in English. The cockpit writes it as a note in the owner's Notes (`POST /api/whatsapp/actions/note`), titled "WhatsApp: <the issue> (<chat>, No N)": who reported what and when, with links to the chat and the sheet row, then each part as a section and the prompt in a fenced block. HTML in Claude's words shows as text, and its markdown links only to web addresses. A chat with notes on may spend up to `WA_NOTES_CAP_USD` on a triage instead of `WA_TRIAGE_CAP_USD`.
- **One of each per issue.** The cockpit keeps `actions.json` here: each issue's key (the chat and the sheet's No, `Ops#14`; with the sheet off, Mana's own number, `Ops#m3`) with its task's id and its note's file name. An issue that goes on gets no second task, and its note gets one dated "Update" section. A note renamed in Notes stays the issue's; a deleted one is written again, whole, on the issue's next update.
- **With the sheet off.** The watcher numbers the issues itself (`issues` in `state.json`) and shows Claude the last 14 days of them, so an issue that goes on is still one issue with one task and one note.
- **When it can fail.** Tasks and notes come after the rows are written and the thread is marked done, so a failure here never files a row twice: the task or note is lost, and the log (`error triage <chat> (actions):`) and the ping say why. A cockpit that doesn't answer, or answers with a 5xx, is asked again after 1 second and after 3. The watcher calls the cockpit on this machine only (`WA_COCKPIT_API`) with `WA_COCKPIT_SECRET`; without the secret no task or note is made, and the ping says so.

The Telegram message has a line under each issue for what was added ("+ Task: …", "+ Note: …"), with a button to it, the chat page says it under the batch ("Filed as row 13, with a task in your week and a plan", the plan opening its note), and the Dashboard counts the tasks added and the notes written. (why: docs/decisions/0037-whatsapp-what-claude-can-do.md)

## Which Claude

Every Claude call (a triage, a draft answer, an @mana's answer, a voice note's summary) runs on the chat's own model and effort when its settings pick them (`model`, `effort`; a chat's settings, Model), else on the default for every chat (Settings › General › WhatsApp, which the cockpit writes to `claude.json` here), else on `WA_MODEL` at normal effort. Each of the two is picked on its own. The watcher reads `claude.json` before each call, so a change counts from the next one without a restart; a part that doesn't read is left out, and the log says so once. Effort reaches the CLI as `--effort` the way the cockpit's chat panel passes it: nothing at Normal, and nothing on Haiku 4.5, which has no effort setting. Claude models only, since the watcher runs the claude CLI. The triage's log line and `triage.jsonl` say which model answered.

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

**A group renamed in WhatsApp.** The owner's watcher follows it by itself (`lib/renames.mjs`). Every 5 seconds it looks at the chat list, opening nothing. When a watched group isn't in it, and a row with a title Mana doesn't know still shows the group's last message or WhatsApp's notice of the rename, it checks that a search for the old title finds nothing and opens that row's chat. It's the group only when it holds messages the group had. Its name in Mana then follows, with its messages, drafts and settings. When the row shows neither (others wrote since, or the last message is under 6 characters), the group shows as not found, and "Find it again" in its settings connects it. (why: docs/decisions/0054-whatsapp-group-renames.md)

**A title with emoji.** The chat list keeps a title as text ("Sam ❤️"). The open chat's header draws each emoji as an image, read as its alt text, which may lack the emoji's variation selector ("Sam ❤"); that markup is guessed, and only the Pro can check it. So every comparison of titles (the search results, the header, the chat list's rows while listening, Add chat's pick and its "In Mana as") goes through `lib/title.mjs`: NFC, without variation selectors, zero-width joiners and direction marks, whitespace collapsed, and an unsaved contact's number by its digits. "Sam ❤️" and "Sam ❤" are one title; "Sam" is another chat. A title with emoji is typed into the search without them first (its longest stretch of words, "Sam"), then as it is when that finds nothing; a title that is only emoji is typed as it is. The results are matched on the whole title.

The cockpit's Add chat picks a chat from WhatsApp's recent list or its search and writes its title and number from the start (see "The cockpit's page"). The id and number come only from what the page shows: the watcher never asks WhatsApp Web's own modules, as for voice notes and listening. (why: docs/decisions/0028-whatsapp-chats-picked-and-known-by-number.md)

## Sending, with the owner's approval

Every send starts as a draft, and a draft goes out only when the owner approves it. Nothing approves a chat or a sender for later messages. He approves on the cockpit's WhatsApp page (the steps below), or in his chat with the agent before it calls the tool ("Sent on chat approval"). Two kinds go without his tap: a voice note's text in a chat he set to post its notes back on its own ("Auto"), and Mana's own answer to an @mana in a chat with Mana answers @mana on.

1. Something queues it: `node tools/whatsapp/draft.mjs "<chat>" "<text>"` on the Pro (`--text -` reads stdin, `--list` shows the queue), the MCP tool whatsapp_draft, or `POST /drafts` on the loopback. The chat must be in `sendTo` or be a watched one, by its exact name in Mana (`name` in `groups.json`). Any other chat is refused, and the refusal stays in the queue as `refused`.
2. The owner gets a Telegram alert, "Draft ready to review in Automation Check." He opens ManaMeet and chooses Send or Skip at the foot of the named chat.
3. Once approved, the watcher opens the chat as itself (see "Which chat is which": never a chat whose number or id differs), types the text into the composer and reads it back. If the text differs after the editor settles, it tries the editor’s plain-text paste handler once. It checks the text again immediately before sending and checks it's still that chat (by its number or id where the header shows one, else by its title), and presses send (`lib/send.mjs`). When WhatsApp closed the chat or showed another one before the press, nothing was sent: the watcher opens the chat again as itself and types the text again, at most twice, and the log says what WhatsApp showed. Then it waits up to 15 seconds to see the message go out: the composer empty and a new message of his with that text. Sends and reads take turns on Chrome (`lib/turns.mjs`): a send that comes during a read waits for it, and never types while a read opens chats. A page still loading (Chrome's daily restart, a reload) gets up to a minute before the send fails.
4. The outcome goes to `work/sent.jsonl`, and the Telegram alert is updated with the chat name and the result: "✓ Sent 21:04", "Skipped", "Not sent: it expired" or "Not sent: <why>". A draft nobody answers expires after 24 hours (`WA_DRAFT_TTL_HOURS`).

**Send and Skip in Telegram.** The watcher puts no Send or Skip under a draft's Telegram message. Where an older message has them, they decide until its draft expires: a link button opens the approve page through the cockpit (`WA_COCKPIT_URL`, behind its sign-in), which shows the whole message and decides on a tap, and with `WA_APPROVAL_BOT_TOKEN` set the second bot's buttons decide in Telegram (the watcher asks Telegram for the presses with getUpdates, which the site bot can't use: its webhook serves the website's chat). A press counts only from the user in `TELEGRAM_CHAT_ID`. With the second bot set, the draft messages come from it. (why: `docs/decisions/0023-whatsapp-sending-with-approval.md`, `docs/decisions/0030-whatsapp-telegram-buttons-and-voice-notes.md`, `docs/decisions/0038-whatsapp-telegram-like-the-chat.md`)

**Keys.** Each draft has its own random key, carried only by the approve page's links, and approving or rejecting there needs it. The cockpit has a second way in: `WA_COCKPIT_SECRET` in an `x-mana-secret` header plus the signed-in login in `x-mana-user`, recorded as `cockpit:<login>`. `GET /drafts` never shows a key.

**Auto.** The voice-note transcriber posts a note's transcript or summary back to its own chat when the chat's `transcribe.postBack` is `auto` (see "Voice notes"). The draft carries `auto: true` and the cockpit secret; with the secret, `from: "transcribe"` and a watched chat set to post back, it is approved at once and sent only while the chat still requests that kind of post-back. Telegram hears of it only if it fails. Anything else with the flag waits like any draft, and the log says why (`auto ignored: ...`).

**Mana's answer to an @mana.** In a chat with `manaAnswers` on, the watcher queues Mana's answer itself (see "Replies"): a draft from `mana`, starting "Mana: ", with `mana: true` and the id of the message it answers (`answers`), approved at once (`auto:mana`) and sent. Right before it types, the watcher checks the chat is still watched, not paused and has the switch on; otherwise the send fails and says why. `work/sent.jsonl` keeps it with `mana: true`, the chat's page tags it "Mana's answer" ("to @mana, sent on its own" on hover). Telegram alerts the owner if the send fails. (why: `docs/decisions/0039-whatsapp-replies.md`)

**Sent on chat approval.** When the owner approves an agent's exact text for a chat in his conversation with it ("yes, send that"), the agent calls whatsapp_draft with `authorization`, his words. The MCP passes them as `approval` on `POST /drafts`. The watcher keeps a draft approved by `chat:<agent>` with his words and sends it at once, with no second ask. Telegram hears of it only if it fails. `work/sent.jsonl` keeps his words, and the cockpit's page tags the message "On your chat approval", his words on hover. Same chat allowlist; empty words are refused (400). Without `authorization` the agent's message is a draft like any other, and the tool's description tells agents to draft when the text changed after he approved it. This trusts the agent to quote him honestly, as save_memory's authorization does; the loopback is the only way in. (why: `docs/decisions/0032-whatsapp-send-on-chat-approval.md`)

**The owner's own message.** The composer on the cockpit's WhatsApp page sends at once: his Send is the approval. So do Send summary to chat and Send transcript to chat in a voice note's menu, quoting the note. The cockpit passes it on as `POST /send` with `x-mana-secret` and his login in `x-mana-user`. The watcher keeps it as a draft marked `direct`, approved by `cockpit:<login>`, tells Telegram nothing, and sends it like any approved draft. The chat must be in `sendTo` or watched.

**Replies to a voice note.** A transcript or a summary goes back quoting its note. The watcher opens the note's message menu, picks Reply, checks that the quote shows over the composer, types, and checks the quote is still there before it presses send. When it can't quote (the note scrolled out of the page, a menu or a quote that didn't show), the text goes as a plain message starting "Re voice note HH:MM", and the log says why. A menu it opened without a Reply item is closed with its own button, or an Escape sent to that menu; with no menu open it presses nothing, since WhatsApp Web closes the open chat on an Escape no menu takes. A quote already open in the chat is closed first; one that won't close fails the send. The menu, the Reply item and the quote banner are found by guessed WhatsApp Web markup (`JS_QUOTE_REPLY` and `JS_QUOTE_PRESENT` in `lib/wa.mjs`), which only the Pro can check.

**A safe test.** The owner's own number is the chat to try a send on. Add that chat with Add chat on the cockpit's page, as send only, queue a draft with `draft.mjs`, approve it and look at the chat. In `--no-chrome` mode an approved draft fails with "no WhatsApp in fixture mode" and goes through the same bookkeeping.

**When it goes wrong.**
- `not seen as sent`: the watcher pressed send but didn't see the message go out in 15 seconds. It never retries, since WhatsApp may have sent it anyway and a retry could send it twice. Look at the chat before queueing it again.
- `chat not found`: no chat in WhatsApp Web has that title.
- `another chat is open`, `the chat kept closing`: another chat came up, or WhatsApp closed the chat, again after the chat was opened a third time. Nothing was typed into another chat.
- `isn't the one in groups.json`, `couldn't confirm`, `two chats are called`: the chat under that title has another number or id, showed nothing to check an id against, or shares its title with a chat Mana can't tell it from (see "Which chat is which"). Nothing was typed.
- `composer text differs`: what WhatsApp Web shows in the composer isn't the draft; the watcher clears it and sends nothing.
- A draft still approved when the watcher starts again (it stopped mid-send, or before the send began) is marked failed rather than sent, for the same reason: check the chat.
- Every send that failed is a card in Mana's Notifications that opens its chat (see "Notifications"). Without Telegram settings, the draft's message goes to the log instead.

## Replies

Two switches under Replies in a chat's settings, both off unless `groups.json` sets them `true` (`lib/replies.mjs`). Neither waits for the triage's 15 quiet minutes, since someone is waiting for the answer, and neither changes the triage: the chat's issues are filed as before. Claude reads the chat's knowledge base and its last 30 messages, gets no tools, and may spend at most `WA_REPLY_CAP_USD` a call; a call that fails is tried once more after 30 seconds. A switch answers only what comes in after it's turned on.

- **Draft answers when someone asks me something** (`draftAnswers`). A question to the owner gets a draft reply in his voice and in the language he'd use there. It waits in the queue like any draft, at the foot of the chat in Mana and as a Telegram alert naming the chat, and goes out only when he sends it. In a chat with one person, any question can be one for him; in a group, also a message that names him (`WA_MY_NAMES`, or WhatsApp Web's "@You") or answers one of his. That first sieve is word rules (a question mark, Turkish question particles and words, English and German question starts), and Claude drafts only when the message asks the owner something the thread hasn't answered. The draft comes once the chat has been quiet 2 minutes, 10 minutes after the question at the latest, with at most one Claude call per chat every 10 minutes, so a busy chat's questions share one draft. A question the owner answers first gets none, and so does one more than 6 hours old (the watcher was down).
- **Answer when called** (`manaAnswers`). A message that calls Mana in its own text (not in a quote it carries) gets Mana's answer. "@mana" as a word is a sure call ("@manager" doesn't count). "Mana" without the @ is a maybe: Claude reads the thread, answers only when someone is talking to Mana, and otherwise says nothing, since "mana" is also a word in Turkish and Malay. At most 20 maybes a chat are asked about in an hour (`MAYBE_PER_HOUR`). The answer goes to the chat, sent on its own from the owner's account and starting "Mana: ", so nobody takes it for his words (see "Mana's answer to an @mana"). In a chat Mana's own account is in, the switch does nothing: that account answers. The reply is eligible as soon as the watcher reads the call ([0046](../../docs/decisions/0046-whatsapp-answer-mentions-on-read.md)). The owner's own @mana counts too, typed on his phone or in Mana. Never answered: a message that starts with "Mana:", so Mana can't answer itself; one the watcher sent for someone else; a voice note; an @mana more than 30 minutes old; and anything past 5 answers in the chat in the last hour (`MANA_PER_HOUR`). Anyone in the chat can ask, so anyone there can learn what the knowledge base says.

What became of each message is kept on it in `state.json` (`ask` or `mana`), so it's handled once. The chat's page says under an @mana why Mana didn't answer it ("Mana found nothing to answer", "Not answered: Mana already answered @mana here as often as it may this hour"), and under any message whose reply failed for good. The Dashboard counts the drafts suggested and the @mana answers sent, and Claude cost includes the reply calls. (why: `docs/decisions/0039-whatsapp-replies.md`)

## Mana's own account

Mana's account is this watcher run a second time with `WA_ACCOUNT=mana` (launchd ai.mana.whatsapp-mana, port 8847). Its folder is the owner's plus "-mana" (`~/.mana/whatsapp-mana`), with its own Chrome profile, `groups.json`, `state.json` and `env`. Settings its `env` doesn't have come from the owner's, and both use the owner's `claude.json` (`lib/env.mjs`, `lib/mana-account.mjs`).

- **Every chat, no list.** It looks at the chat list every 5 seconds and adds each chat it finds to its own `groups.json`, up to 200 (`MAX_CHATS`). Its chat with itself ("Message yourself") is left out. On a chat's first read it acts on the last 10 minutes and keeps older messages as read. A chat renamed in WhatsApp stays the same chat, known by the messages they share.
- **When it answers.** Every text message in a person's chat. In a group, @mana, a WhatsApp mention of its account, or "Mana" in a message Claude judges is for it; a reply to one of Mana's messages is judged the same way. Its answers carry no "Mana: ". At most 20 an hour in a chat (`OWN_PER_HOUR`) and 60 over all chats (`OWN_TOTAL_PER_HOUR`).
- **What it leaves out.** No sheet, tasks, notes, draft answers or voice notes, and agents don't see its chats in memory.
- **Who answers in a shared chat.** `WA_PHONE` in its `env` is Mana's number. The owner's watcher reads that and Mana's `groups.json`: in a chat Mana's account is in, and in the owner's own chat with Mana, it never answers as Mana, so the two can't answer each other.
- **Telling them apart.** Its Telegram messages start "Mana's own WhatsApp: ", its notifications say the same, and the cockpit's page has a switch at the top of the chat list (its routes are the owner's under `/api/whatsapp-mana/`).

Set up on the Pro, after the owner's watcher: `tools/whatsapp/install.sh --account mana --phone +<Mana's number>`, then scan the code on Mana's side of the WhatsApp page with the phone that has the number. The switch shows once the folder is there. (why: `docs/decisions/0053-mana-own-whatsapp-account.md`)

## Pause

Pause, beside Stop watching in a chat's settings, sets `"paused": true` in `groups.json`, and the button then reads Resume. A paused chat stays in the list, with Paused under its name in Settings and in its header, and keeps every setting, but the watcher doesn't open, read or act on it: no triage, no voice note transcribed or posted, no draft answer, no answer from Mana. Pausing marks its messages still waiting for a triage as done without one (a skipped line says "the chat was paused") and gives up on its voice notes still waiting. On Resume the chat is read at once, and what came in during the pause is kept as read, marked `paused`, and never acted on: The owner pauses a chat so nothing there gets acted on, and a resume shouldn't act on a backlog he hasn't seen. The Replies switches start over from the resume too. `state.json` keeps since when each chat is paused (`paused`) and, until its next read, when it was resumed (`rebase`). The watcher compares `groups.json` with that, so a Pause and a Resume both made while it's down cancel out. (why: `docs/decisions/0040-whatsapp-pause.md`)

## Voice notes

A chat's voice notes become text when its entry in `groups.json` has `"transcribe": { "enabled": true }`. It's off by default, and `WA_VOICE=0` turns it off for every chat. Claude reads the text in place of the note.

1. While the watcher has the chat open for its read, it takes each new note's audio from the page. WhatsApp Web keeps no `<audio>` element on the page, so the watcher clicks the note's play button with playback refused and takes the audio the player was handed; nothing plays. Chrome decodes it (Ogg Opus, which whisper-cli can't read and the Pro has no ffmpeg for) into a 16 kHz mono WAV, saved in `work/voice`. At most 3 notes per chat and read. A note whose audio isn't there yet is tried again a minute later, when its chat is read again for it, and at most once a minute however often the chat is read. It fails at the fifth try.
2. A queue beside the reads runs whisper-cli on the WAVs, one at a time, at low priority: the multilingual model ggml-large-v3-turbo-q5_0, whisper's own beam search, 4 threads, the language in `WA_VOICE_LANGUAGE` (`auto` lets whisper tell). A run that fails is tried once more 2 minutes later, and one that takes longer than 15 minutes is stopped. The WAV is deleted as soon as the note is transcribed or given up on.
3. The note's message text says where it stands, and that's what Claude reads, with a line in its prompt that transcribed text may be misheard:
   - `[voice note, transcribing]`
   - `[voice, transcribed] <the text>`
   - `[voice note, not transcribed: <reason>]`: transcription is off for the chat, whisper not installed, no speech heard, took too long, or the audio never came out of the page.
4. A thread waits for its notes' transcripts up to 20 minutes after a note was seen (`WA_VOICE_WAIT_MINUTES`). Then the note fails with "took too long" and the thread goes on. `--force` skips the quiet window, not this wait.

The owner's own notes are transcribed too. A thread where only he wrote still costs no call.

On the Pro, under its usual load, a 3:15 Turkish note takes about 140 seconds, and every note pays about 25 seconds to load the model. Taking a 1.75-second note's audio out of the page takes 0.35 seconds (a 56 KB WAV). (why: docs/decisions/0024-whatsapp-voice-notes.md)

**Settings.** Under Voice notes, Summary (`summary`) and Full transcript (`transcript`) independently control the text shown in ManaMeet. Post back to WhatsApp can be Off, Summary, or Full transcript (`postBack` is `off` or `auto`; `content` selects the output). Mana needs an internal transcript when any of those options is on. Voice note text stays in ManaMeet and only goes back to WhatsApp when configured or sent by the owner. Older settings retain their active display and post-back options. A disabled legacy Transcribe switch leaves automatic posting off. The next save migrates the shape and drops the old Telegram switch.

**In ManaMeet.** When both texts are displayed, the summary appears above the folded transcript. If only the full transcript is on, the note shows its first two lines with Show more when needed. The note's menu offers Send summary to chat, Send transcript to chat, and Copy transcript when the relevant text is available. A manual send uses `POST /send` with `kind` and `replyTo`, and quotes the original note.

**Summary.** Claude writes two or three lines for a note of 20 seconds or more when the summary is needed in ManaMeet or for WhatsApp post-back. Notes of unknown length use a 300-character transcript minimum. The same summary (`voice.summary` in `state.json`) serves both destinations. Claude gets no tools and may spend up to $0.15 on the summary.

**Posting back.** The queue sends the selected output as a quoted reply. A short note in Summary mode produces no post. If making the summary fails, the log, Telegram and Mana's Notifications report the failure. The watcher checks that the chat still requests the same output before sending. Automatic sending needs `WA_COCKPIT_SECRET`; without it, a post-back waits for approval. The text limit is 4000 characters. Fixture and `--once` runs log what they would have posted. See [decision 0047](../../docs/decisions/0047-whatsapp-voice-output-and-telegram-alerts.md).

**A chat with nothing switched on.** `"sheetEnabled": false`, with `tasksEnabled` and `notesEnabled` off too, reads the chat and processes its notes when voice settings request it. It skips issue filing: its messages are marked handled with a `skipped.jsonl` line, reason "nothing switched on for this chat" (older lines say "sheet off for this chat"). Such an entry needs only `name`. A watched chat can be a person as well as a group, under the name WhatsApp shows.

**Setup.** `tools/whatsapp/install-whisper.sh` installs Homebrew's whisper-cpp when whisper-cli is missing, and downloads the model into the repo's tools/whisper/models (gitignored) as a `.part` file, renamed once its sha256 matches. `--check` changes nothing and exits 1 when something is missing. The watcher looks for both on every read, so it needs no restart after the install. Without them every note fails with "whisper not installed", and the log names what's missing. The Pro has both: whisper-cli in /usr/local/bin (Homebrew's whisper-cpp) and the model.

## Telegram

Telegram carries alerts for review and failures, along with issue updates. Draft alerts identify the chat. Voice-note text and successful answers to @mana stay with their conversations. The messages are made in one place, `lib/telegram-messages.mjs` (`test/telegram-messages.test.mjs` has each shape), and sent in Telegram's HTML mode with every text escaped (`lib/telegram.mjs`). When Telegram can't read one it goes again as plain text, and when it refuses a button, without its buttons.

- **Issues**, one message per triage: "Elif · Automation Check: <the problem>" for a new issue, "Elif · Automation Check, more on #14: …" for one that goes on, and under it "+ Task: …" or "+ Note: …" for what Mana made for it. A row of buttons per issue: Sheet, Task, Note ("Sheet #14" when there are several issues). Past 10 issues the rest are counted, with a button to the chat.
- **A draft waiting**: "Draft ready to review in Automation Check.", updated with the outcome. Review and decide it in ManaMeet.
- **A send nobody was asked about** (an agent's on his chat approval, a voice note posted back on its own, Mana's answer to an @mana) gets a message when it fails. His own messages from the cockpit get none.
- **A voice post-back that failed** says what happened: "Couldn't post the voice note's summary back to Automation Check: Claude made no summary."
- **Something stopped**: listening ("WhatsApp stopped reading at 21:38. Restart it in Mana.", then "WhatsApp is reading again after 13 min off."), the link to WhatsApp ("WhatsApp got logged out at 21:38, so no chat is read. Scan the code in Mana to link it again."), a chat's triage after three failures in a row ("Couldn't write to the sheet for Automation Check: Mana has no access to it."). Open in Mana goes to the WhatsApp page's Dashboard (`#/app/whatsapp?view=dashboard`) or to the chat.

Without Telegram settings, and in dev's copy, each message goes to the log instead, bold as `*…*` and its buttons on a line under it. (why: docs/decisions/0038-whatsapp-telegram-like-the-chat.md)

## Notifications

What went wrong is also a card in Mana's Notifications, the sidebar entry with the dot: one plain sentence, and a button that opens its chat on the WhatsApp page (`#/app/whatsapp?chat=<name>`), or the page's Dashboard when it's about no chat. The chat on the page shows none of these: it shows what's in WhatsApp. The cards are made in `lib/notices.mjs`, with Telegram's words where Telegram hears of it too:

- **A send that failed**, whoever sent it (the owner from the cockpit, an agent, a voice note's post-back, Mana's answer to an @mana): "Couldn't send to Sam Lee: another chat was open in WhatsApp.", the start of its text under it.
- **A voice note's post-back** that didn't happen: "Couldn't post the voice note's summary back to Automation Check: Claude made no summary."
- **A chat's triage** after three failures in a row: "Couldn't write to the sheet for Automation Check: Mana has no access to it." It goes once a triage of that chat goes through.
- **A chat's Replies** that gave up on an @mana or a question: "Mana couldn't answer @mana in Ops: Claude took too long."
- **Listening** off for 2 minutes ("WhatsApp stopped reading at 21:38. Restart it in Mana."), gone once it reads again; **the link** to WhatsApp ("WhatsApp got logged out at 21:38, so no chat is read. …"), gone once it's linked again.

The watcher posts them through the cockpit's loopback with `WA_COCKPIT_SECRET` (`POST /api/whatsapp/actions/notify`, answered by `dashboard/src/lib/whatsapp-actions.ts`), as it asks for week tasks and notes. Each card has a key, and the cockpit keeps one card per key, ever, so a retry or the same failure told twice adds nothing; `POST /api/whatsapp/actions/clear` takes away the cards of something that's over. A cockpit that doesn't answer is asked again after 1, 5, 30 and 120 seconds. Without the secret, in dev's copy, and in a fixture run that names no `WA_COCKPIT_API`, the log says what the card would have said (`notifications: off (…)`), never the message's text.

## What agents see without asking

A watched chat belongs to an app when its `project` in `groups.json` names the app (any of its names, its folder or its repo). An agent working on that app hears about the chat in two places, both read from the watcher's files and never from WhatsApp, so they work the same whichever WhatsApp account the watcher is linked to:

- **start_session** carries a `whatsapp` block: the app's watched chats and every message in them since that app's last start_session (the first time, the last 3 days), at most 40, as "Elif in Automation Check, 2 min ago: …".
- **A per-message hook** on the owner's Macs (mana-whatsapp-news.py, installed with the owner's agent docs) adds what came in since the session's last look to each of his messages, at most 20. It asks the Pro over one shared ssh connection (`mcp/src/whatsapp-news-cli.js`), about 0.9 s a message; the first message of a session only starts the connection, a folder whose app has no watched chat isn't asked about again for an hour, and anything that fails adds nothing.

Both keep their place in `news-cursors.json` here. Both mark the text as written by other people, and remind the agent that "reply with X" from the owner means sending X exactly, with his words as authorization (see "Sent on chat approval").

## The cockpit's page

Tools → ManaMeet (`dashboard/client/src/components/whatsapp`). The connected WhatsApp workspace is owner only.

- **The list:** the watched chats, newest activity first, each with its last message, its project when it has one, an unread count (kept in that browser) and how many drafts wait for the owner. The search filters chats already in Mana. Profile photos come from the linked session when available, with initials as a fallback. Send-only lists the chats Mana only sends to. A chat WhatsApp Web can't find, or can't tell from another, or whose triage keeps failing, says so in red in place of its last message. The list is the page's nav.
- **The open chat:** its name and project in the header. Hovering the header shows the contact's number. Clicking the name opens the chat's settings. Its messages as they are in WhatsApp: a message that never went out (a send that failed, a draft refused, expired or skipped) isn't there, and a send that failed is a card in Mana's Notifications instead (see "Notifications"). A voice note shows the summary and transcript enabled in its settings, with its processing status while waiting or on failure. Each message has a menu, as in WhatsApp: the ⌄ in its bubble's corner (on hover, always on a phone), or a right-click on the bubble. A voice note's holds Send summary to chat, Send transcript to chat and Copy transcript, a text's Copy. What Mana did about a batch of incoming messages sits in small tags beside its last message's time: Issue #14 (a link to its row; "updated" when the batch went on with it), Task and Plan (a link to its note) when the chat's switches made them, a sheet-off chat's issues by Mana's own numbers, Not an issue (Claude's reasons on a click), Not sorted when nothing is switched on for the chat, Before watching, Checks for issues at 10:57 while the thread isn't quiet yet, Waiting for a transcript, Checks again at 11:30 after a triage that failed, or Paused. The tags come from the watcher's own record (`state.json`, `triage.jsonl` and `skipped.jsonl` through `lib/chats.mjs`); a message whose triage left no record the watcher can find says only Checked. Who sent a message Mana wrote is a tag too: Sent by Mana, Mana's answer (to an @mana, on its own), On your chat approval. An @mana Mana didn't answer says Not answered, the reason on a click. Drafts waiting for the owner sit at the foot with Send and Skip, their label on its own line over the text, a draft answer's "Draft answer to <who asked>". The header says Paused while the chat is paused. The composer sends at once (`POST /send`).
- **Add chat:** the plus in the chat list opens recent chats from WhatsApp. Search by name or number to find an older chat. Each result shows its name, its last message and time, group or contact when its picture says so, its number when the title is one, and whether it's in Mana already. Picking one opens it in WhatsApp to read who it is, then asks whether Mana watches it or only sends to it, and for an optional project.
- **Settings:** the button at the top of the list opens them in the right pane, full width, and shows as active. The list stays beside them with a Watcher row at its top, and a chat clicked in the list shows its settings. A valid trailing Google Sheets block is edited in a separate foldout, with the same stored settings. The button again, or Back to chat, returns to the conversation. On a phone the list comes first, then the pane, with a way back.
  - A chat's settings save as he types: its name in Mana, the chat in WhatsApp (title, type, number, what Mana knows it by, and Pick in WhatsApp to choose it again), the project (optional), the knowledge base (`context`: plain words for Claude, with the sheet's json block at its bottom), What Claude can do (Fill a Google Sheet, whose (i) shows the block and the Google account to share the sheet with; Add tasks to my week; Write a plan in my notes; each (i) says what lands where), Replies (Draft answers when someone asks me something, and Mana answers @mana; see "Replies"), Voice notes (Summary, Full transcript, and Post back to WhatsApp), Model (which Claude does the chat's work and how hard it thinks, each at Use default until picked; see "Which Claude"), and Pause (Resume once paused; see "Pause") beside Stop watching. In Settings, a paused chat's row says Paused under its name. A sheet block that doesn't read is named under the knowledge base, and the chat waits unsaved until it reads.
  - The Dashboard, the first row: the watcher in one quiet line while it works, in red with the reason and Restart watcher while it doesn't, and under it the paused chats in one quiet line ("Paused: Teklif Portali"), each name opening its settings; Waiting for you (drafts for Send or Skip, a chat Mana can't read or file, a send that failed in the last day, each opening its chat); today's and the past week's numbers (messages read, issues filed, rows updated, tasks added, notes written, voice notes, messages sent split by how: approved, on chat approval, from voice notes, typed by you, answering @mana; drafts suggested; @mana answers; Claude's cost, the triage's and the replies'); and, folded, listening, the last read, pairing, a restart and the log. A failed send has a small Dismiss that takes it off Waiting for you for good (`work/dismissed.json`); it still shows in its chat and in the failed count. The numbers and the list are `GET /api/whatsapp/dashboard` (`dashboard/src/lib/whatsapp-dashboard.ts`), read from the files here, so they show while the watcher is down.

The page reads `/status` every 5 seconds while it's open, and the chat list and the open chat again when the status shows something moved. The settings come from `groups.json` through the cockpit, so the chats show while the watcher is down. Public Mana lists the owner’s direct visitor chat above the fictional examples (`dashboard/client/src/demo/whatsapp.ts`). It uses the existing visitor chat service. Actions in the fictional chats are simulated. (why: docs/decisions/0027-whatsapp-page.md, docs/decisions/0029-whatsapp-settings-in-the-right-pane.md)

### Attachments, reactions and photos

The watcher reads reaction icons and captures media that WhatsApp Web already loaded in a watched chat. It keeps files up to 8 MB in `work/attachments/`, outside the message JSON. The owner-only cockpit proxy serves a file by key. Reactions update when a chat is read again. Group messages show a sender photo when the linked page supplies one. Older media that the current read cannot reach shows as unavailable. Files without a remaining message or avatar reference are swept after one hour.

## Setup on the Pro

```sh
cd <the repo on the server> && tools/whatsapp/install.sh
```

The installer makes `~/.mana/whatsapp` (mode 700), copies `env.example` and `groups.example.json` there if `env` or `groups.json` is missing (mode 600), writes `~/Library/LaunchAgents/ai.mana.whatsapp.plist` pointing at the repo's `watcher.mjs`, and loads it. `--no-load` writes the files only. The job runs straight from the repo: after a ship, rerun the installer or `launchctl kickstart -k gui/$(id -u)/ai.mana.whatsapp` to restart it on the new code.

Then:

- **Telegram:** set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in `~/.mana/whatsapp/env`.
- **Google:** put the service account key at `~/.mana/whatsapp/google-service-account.json` and share each chat's sheet with the key's `client_email` as an editor. `/status` names it as `sheetsEmail`, and the (i) by Fill a Google Sheet in a chat's settings says it.
- **Pairing:** open the cockpit's `/api/whatsapp/pair` and scan the code from the phone: WhatsApp, Settings, Linked devices, Link a device. The page refreshes the code every 10 seconds, and the watcher asks WhatsApp Web for a new one when the old one expires. The login stays in `~/.mana/whatsapp/profile` across restarts.
- **The 14-day rule:** WhatsApp logs linked devices out when the phone hasn't been online for about 14 days. If that happens, the watcher pings Telegram once and the pairing page shows a fresh code.
- **Voice notes:** `tools/whatsapp/install-whisper.sh` puts whisper-cli and its model in place (see "Voice notes"). The Pro has both already.

## The group map

`~/.mana/whatsapp/groups.json`. The watcher reads it before every read and at least every 2 minutes while it listens, so adding or changing a group needs no restart. A group with mistakes is skipped, and the log and `/status` (`groupsProblem`) say what's wrong.

```json
{
  "sendTo": ["Automation Check", { "name": "Ahmet (Dublin)", "title": "Ahmet", "phone": "+353 87 123 4567" }],
  "groups": [
    {
      "name": "Automation Check",
      "project": "Acme Booking",
      "sheetEnabled": true,
      "transcribe": { "enabled": true, "summary": false, "telegram": true, "postBack": "off", "content": "transcript" },
      "context": "Acme Booking is the owner's booking automation for Globex: ...\n\nLanguage: Turkish\n\nBusiness codes: ...\n\n```json\n{ \"sheet\": { ... } }\n```"
    }
  ]
}
```

The same knowledge base as it reads in the chat's settings, plain words first and the sheet block last:

````text
Acme Booking is the owner's booking automation for Globex: ...

Language: Turkish

Business codes: GI = Globex Ireland (students to Ireland); GX = Globex (international students)

```json
{
  "sheet": {
    "url": "https://docs.google.com/spreadsheets/d/<spreadsheet id>/edit#gid=<the tab's gid>",
    "tab": "Issues",
    "dateFormat": "dd.mm.yyyy",
    "newStatus": "Bekliyor",
    "columns": { "date": "B", "business": "C", "who": "D", "problem": "E", "link": "F", "status": "G", "sonuc": "H", "no": "I", "claude": "J", "decision": "K" }
  }
}
```
````

`groups.example.json` has the full entry.

| Field | What it does |
|---|---|
| `name` | Mana's name for the chat, unique in the file. Without `title`, it's also the chat's title in WhatsApp, which the watcher searches for. |
| `title` | The chat's title in WhatsApp, when it isn't `name` (two contacts called Ahmet need two names in Mana). |
| `phone`, `jid` | Who the chat is: a contact's number, its WhatsApp id. Add chat and the reads fill them in (see "Which chat is which"). |
| `project` | Optional. What the chat reports about: Claude files issues about it, and the cockpit shows it beside the chat. |
| `context` | The chat's knowledge base, which Claude reads with every triage, in plain words: what the chat is, who's in it and where they're based, which language to write the problem and the steps in, what counts as an issue and what to ignore, the business codes. At its bottom, a fenced json block holds the sheet's settings (below); the block stays out of Claude's prompt (`lib/sheet-config.mjs`). The cockpit shows an empty one as a short starter to fill in. |
| `sheetEnabled` | Fill a Google Sheet in the chat's settings. `false`: no rows, and no sheet block needed; the chat is triaged only when `tasksEnabled` or `notesEnabled` is on, else it's read (and its voice notes transcribed) but never triaged. Default `true`: the knowledge base needs a sheet block that reads. |
| `tasksEnabled` | Add tasks to my week. `true`: an issue that needs the owner becomes a task in his week. Default off. See "What Claude can do". |
| `notesEnabled` | Write a plan in my notes. `true`: each issue gets a note with a plan in his Notes. Default off. |
| `draftAnswers` | Draft answers when someone asks me something. `true`: a question to the owner gets a draft reply that waits for his Send. Default off. See "Replies". |
| `manaAnswers` | Mana answers @mana. `true`: a message with @mana gets Mana's answer, sent on its own and starting "Mana: ". Default off. |
| `paused` | Pause. `true`: the watcher doesn't open, read or act on the chat until it's resumed. Default off. See "Pause". |
| `transcribe` | `{ "transcript": true, "summary": false, "postBack": "off", "content": "transcript" }`. Transcript and summary control what ManaMeet displays. `postBack: "auto"` posts its selected `content` to the same WhatsApp chat. Defaults are off for both displays and post-back. See "Voice notes" for legacy settings. |

The sheet block, `{ "sheet": { ... } }` in a fenced json block:

| Key | What it does |
|---|---|
| `url` | The link of the tab the rows go to. It names the spreadsheet, and its `gid` the tab, so Telegram's Sheet button and the cockpit open the sheet on it. Required. |
| `tab` | The tab's name. Required. |
| `dateFormat` | `yyyy`, `mm` and `dd` tokens. Default `yyyy-mm-dd`. |
| `newStatus` | The status a new row gets. A row with it counts as open, and Claude sees every open row, however old. |
| `columns` | Column letters by role. The watcher fills `date`, `business`, `who`, `problem`, `link`, `status`, `no` and `claude`; `sonuc` (the team's answer) and `decision` (the owner's; a column keyed or headed with the owner's first name counts too) are only read, for Claude. Rows are appended from the first mapped column to the last (`Issues!B:K` here). `problem` is required when `columns` is given; without `columns`, the tab's header row names them. |
| `rules` | Text, or a list of lines, for Claude about filling this sheet. |

The cockpit refuses to save a chat whose sheet is on with a block that doesn't read: broken JSON, two blocks, a key that isn't one of these, a `url` that isn't a Google Sheet, no `tab`, a `dateFormat` without its tokens, or column letters that clash. It says why under the knowledge base. The watcher skips such a chat, and reads past a key it doesn't know.

An entry from before may still hold `language`, `businesses` and the sheet in keys of its own (`spreadsheetId`, `sheetUrl`, `range`, `columns`, `dateFormat`, `status`). The watcher reads them as the block they fold into until the cockpit next saves the entry. The cockpit shows the entry folded (the language and business codes as lines, the keys as a block at the bottom, and the starter above them when the knowledge base has no words of its own) and its next save writes it so (`foldChat` in `dashboard/src/lib/whatsapp-model.ts`). An older entry's `timeZone` stays and keeps its clock; the cockpit sets none, so every other chat is on the owner's. (why: docs/decisions/0036-whatsapp-sheet-in-the-knowledge-base.md)

`sendTo`, at the top level, lists the chats a draft may go to besides the watched ones, groups or people: each a name, or an entry with `name` and, as a watched chat has them, `title`, `phone` and `jid`. It's read with the rest of the file, and before every draft. An entry that doesn't read is dropped with a `groups: sendTo` line in the log; with no `sendTo` and no groups, every draft is refused.

**Which column is which.** With `columns`, those letters. Without, the watcher reads the whole tab and takes, among its first 5 rows, the one that names a problem column and the most roles. Headers are matched by name in English, Turkish and German: No or #, Date or Tarih, Reporter or Kim, Problem or Sorun, Link or Örnek, Status or Durum, Sonuç or Result, Steps or Claude, Decision or the owner, and more (`ROLE_WORDS` in `lib/sheet-rows.mjs`). A header that names none of them stays empty in a new row. A tab with no problem column fails the triage with a sentence saying to name the columns in the block. Updates need a number column: without one, every issue is a new row.

**The example's sheet.** Its rows start at column B because column A is empty in every row: the Sheets API appends at the first column holding data, so a row sent from A would land one column to the right. `no` is a running number: the watcher reads the tab before each write and numbers the new rows from its highest number plus one.

## Settings

`~/.mana/whatsapp/env`, `KEY=value` lines, mode 600. The process environment wins. Restart after a change.

| Key | Default | |
|---|---|---|
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | none | Without them the pings only go to the log. |
| `WA_GOOGLE_KEY` | `~/.mana/whatsapp/google-service-account.json` | The service account key. |
| `WA_MCP_CONFIG` | none | An MCP config naming Mana's memory server as the owner file's `memoryServer` (default `mana`). With it, Claude can look things up in Mana's memory (`recall`, `get_project_context`, at most 8 turns). Without it, Claude gets no tools. `/status` says which as `triageTools` (`memory` or `none`), and the cockpit's chat settings say it under the knowledge base. |
| `WA_CLAUDE_BIN` | the first that exists of `/usr/local/bin/claude`, `/opt/homebrew/bin/claude`, `~/.npm-global/bin/claude`, `~/.local/bin/claude`; else `claude` on the PATH | The CLI, on this machine's own Claude login. |
| `WA_MODEL` | `claude-opus-5-6` | The model when neither the chat nor Settings › General › WhatsApp picks one (see "Which Claude"). |
| `WA_TRIAGE_CAP_USD` | `0.60` | The most one triage may spend (at least 0.05). |
| `WA_NOTES_CAP_USD` | `1.20` | The most one triage may spend in a chat with Write a plan in my notes on: a plan per issue is a longer answer. The higher of the two caps counts. |
| `WA_REPLY_CAP_USD` | `0.25` | The most one reply call may spend, for a draft answer or an @mana's answer (at least 0.05). |
| `WA_MY_NAMES` | the owner file's `firstName` | What people call the owner in their chats, comma-separated: a group message naming him may be a question for him (see "Replies"). |
| `WA_POLL_SECONDS` | `90` | Fixture runs (`--no-chrome`) only: how often they read the fixture (at least 15). WhatsApp Web is read when listening hears a change (see "Listening"), never on a timer. |
| `WA_QUIET_MINUTES` | `15` | How long a thread must be quiet before its triage. |
| `WA_PORT` | `8846` | The loopback port. The cockpit's `MANA_WHATSAPP_PORT` must match. |
| `WA_COCKPIT_URL` | the owner file's `publicUrl` (`MANA_PUBLIC_URL`), else the cockpit on this machine | Where Telegram's buttons and the links to a chat and a note in week tasks and notes point, and older draft messages' Send and Skip. |
| `WA_APPROVAL_BOT_TOKEN` | none | A second Telegram bot, with no webhook. With it, the draft messages come from it, and older draft messages' Send and Skip buttons decide in Telegram (see "Send and Skip in Telegram"). Without it, the draft messages go through `TELEGRAM_BOT_TOKEN`. |
| `WA_DRAFT_TTL_HOURS` | `24` | How long a draft waits for an answer (1 to 168). |
| `WA_COCKPIT_SECRET` | none | The cockpit's way to approve and reject without a draft's key, to send the owner's own messages and to pick a chat in Add chat, what lets a voice note's post-back send at once, and the watcher's way to have the cockpit add a week task or write a note. The cockpit reads it from this file. At least 16 characters (`openssl rand -hex 32`); shorter keeps that door shut. Never logged. |
| `WA_COCKPIT_API` | `http://127.0.0.1:7317` | Where the watcher asks the cockpit for week tasks and notes. Only an `http` address on this machine with no path; anything else falls back to the default, since the secret goes with every call. |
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

- `state.json`: messages from the last 30 days (handled or not), the last 2000 message ids per group, retry state, for a chat with its sheet off the issues Mana numbered (`issues`, each kept 30 days after its last update; the count never goes back), the paused chats (`paused`, `rebase`; see "Pause"), since when each chat's Replies are on (`replies`), and on a message what its Replies did (`ask`, `mana`). Written atomically. Messages it never triages are kept too, marked `history`: what was on screen at a chat's first read (also `firstRead`) and older history WhatsApp Web loads late. They go 30 days after their own date, the rest 30 days after they were seen.
- `triage.jsonl`: one line per triage: when, group, message ids, items (each issue with its No and row, `updated: true` when it went on with a row already there, and with the chat's switches on its `task`, `{id, added, title}` or `{id}` or `{error}`, and its `note`, `{name, added}` or `{name, appended}` or `{error}`), the sheet range written, cost, the `model` that answered (with its `effort` when it wasn't normal; neither for a kept answer), `sheet: false` for a chat with its sheet off, and the `tasks` added and `notes` written.
- `claude.json`: the default model and effort for every chat, `{ model, effort, updatedAt }`, which the cockpit writes from Settings › General › WhatsApp (see "Which Claude"). The watcher only reads it.
- `actions.json`: the cockpit's index of the week tasks and notes it made, by issue (see "What Claude can do"), kept a year; mode 600. The watcher never reads it.
- `skipped.jsonl`: one line per skip: who, and Claude's reason.
- `profile/`: Chrome's profile, with the WhatsApp Web login. Deleting it unlinks the Pro.
- `work/`: the working folder for the `claude` calls, and the drafts' files:
  - `work/drafts.jsonl`: the queue. Each change appends the whole draft (the last line per id wins), and past 2000 lines the file is rewritten. Drafts decided more than 7 days ago are dropped. It holds the keys; mode 600.
  - `work/approvals.json`: the approval bot's place in Telegram's updates, so a restart neither replays a press nor loses one.
  - `work/sent.jsonl`: The owner's record of every send and failed send, text included; Mana's answer to an @mana has `mana: true` and the message it answers (`answers`). Mode 600.
  - `work/dismissed.json`: the failed sends the owner dismissed on the Dashboard, by draft id, for a week. The cockpit writes it; the watcher never reads it.
  - `work/voice/`: voice notes' WAVs (mode 600, named by a hash of the message id), each only until its note is transcribed or given up on.

The log is `~/Library/Logs/mana-whatsapp.log`: a line per read with counts, saying why it read (`read (change):`, `read (catch-up):`, `read (retry):`, `read (voice note):`, `read (check now):`), a `change:` line for each change listening hears, `listen:` lines when listening stops, tries again and comes back, a line per triage, per draft and per reply (`replies Automation Check:`), a line per Add chat search and pick (`search:`, `resolve:`; a failed pick says why), a `pause` line when a chat is paused or resumed, and errors tagged with their step (`error chrome:`, `error read Automation Check:`, `error triage Automation Check (sheet):`). Draft alerts and send failure logs omit message text. Fixture runs can log their test transcript.

## Adding a group

1. Make sure the owner's WhatsApp is in the group.
2. Add it with Add chat on the cockpit's page, which finds it in WhatsApp and writes its entry. By hand: an entry in `groups.json` with `name`, plus `title` when Mana's name isn't WhatsApp's.
3. For a sheet: turn on Fill a Google Sheet in its settings, fill in the json block that puts at the bottom of its knowledge base, and share the sheet with the service account (the switch's (i) names it).

Within 2 minutes the watcher reads it once to catch up, or at once with Check now; after that, whenever a new message changes its row. The first read of a group is a baseline: it keeps the messages already on screen as history and triages none of them, so only messages that arrive after that count. The cockpit shows them under "Before watching", and the MCP tool whatsapp_messages returns them with `history: true`.

## Testing without WhatsApp

```sh
node --test tools/whatsapp/test/                     # all the tests, no network, no Chrome
WA_HOME=/tmp/wa-test node tools/whatsapp/watcher.mjs --once --no-chrome
```

- `--once` reads once, triages once and exits (1 if a triage failed).
- `--no-chrome` reads `fixture.json` in the watcher's folder instead of WhatsApp, every `WA_POLL_SECONDS` since it has no chat list to listen to. Its shape is a list of messages per group name (`fixture.example.json`). Fixture messages count as quiet already. Without a Google key nothing is written, sent or marked; the log shows the rows and the ping it would have sent. Claude is still called. A second run reuses its answer for the same messages for a day; delete `state.json` to ask again.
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
- `GET /chats`: the cockpit page's list: each watched chat with who it is as far as `groups.json` says (title, id, number, type), its last message, project, the times of its last incoming messages (for the unread count), drafts waiting and whether its triage is failing; then the send-only chats with their last draft. Previews only.
- `GET /messages?chat=&n=&before=`: one chat's messages, oldest first (`n` of them, default 100, at most 200; `before` a message id for older ones), with what Mana did about each incoming batch and the chat's drafts (`lib/chats.mjs`). 404 for a chat that's neither watched nor sent to.
- `GET /search?q=`: Add chat's list. With a blank query it returns up to 20 rows WhatsApp Web is already showing, in list order, with an opaque `browseKey` per row. It requires the cockpit's `x-mana-secret` and `x-mana-user`. A nonempty query searches WhatsApp by name or number, with the same 20-result cap. Rows include available name, type, preview, time, phone, and whether the chat is watched or send-only. Both take a turn on Chrome. A fixture run or dev's copy uses the chats the watcher knows.
- `POST /resolve`: `{q, index, name, browseKey?}`, only with the cockpit's `x-mana-secret` and `x-mana-user`. A blank `q` requires the recent row's `browseKey`, so a stale or moved row cannot open the wrong chat. Rows that WhatsApp draws identically require a search by number. Resolving opens the selected result and returns `{name, type, jid, phone}` from the chat header and contact info when available. A changed result returns 404. Each pick logs a `resolve:` line.
- `POST /send`: The owner's own message, `{chat, text}`, typed in the cockpit, or Send summary to chat or Send transcript to chat in a voice note's menu, `{chat, kind, replyTo}` (the note's id; the text is the note's transcript or summary, and it goes out quoting the note). Only with the cockpit's `x-mana-secret` and `x-mana-user`; 201 with the draft, already approved, and it goes out at once. 400 when the note isn't in the watcher's copy of the chat, or has no transcript or summary to send.
- `POST /drafts`: queue a draft, `{chat, text, from?, auto?, kind?, replyTo?}`. 201 with the draft, 403 when the chat isn't allowed, 400 when the draft is wrong (empty, over 4000 characters), 503 while the watcher stops or runs with `--once`.
- `GET /drafts`: every pending and approved draft and the last 50 decided ones, newest first, without keys. `?status=pending,failed` and `?n=` narrow it.
- `GET /drafts/<id>?k=<key>`: one draft, for the approve page. A wrong id and a wrong key both answer 404.
- `POST /drafts/<id>/approve`, `POST /drafts/<id>/reject`: with `{key}`, or the cockpit's `x-mana-secret` and `x-mana-user`. 403 for a wrong key, 409 when the draft is already decided or expired.
- `GET /approve`: the approve page older draft messages' Send and Skip links open (through the cockpit's `/api/whatsapp/approve`). It's the same page for every draft: it reads the id and key from its own address and asks the routes above.

## Dev's copy

Dev Mana on the Mac (`scripts/dev/up.sh`, OpenPort's Mana:dev) runs this watcher on a copy of production's files, so the WhatsApp page in dev shows the owner's real chats while nothing reaches WhatsApp, Telegram or any host but the Mac.

- **The copy.** `scripts/dev/pull-prod-data.sh` reads `~/.mana/whatsapp` on the Pro, read-only, by name: `groups.json`, `claude.json`, `state.json`, `triage.jsonl`, `skipped.jsonl`, `work/drafts.jsonl`, `work/sent.jsonl` and `work/dismissed.json`, plus the last 2000 lines of the log, into dev-data/whatsapp in the sandbox beside the checkout (its PULLED.txt lists them). It never copies the env file (the secrets), the Chrome profile (the linked session), `work/approvals.json` or voice audio, and `scripts/dev/scrub.mjs --whatsapp` removes any that turns up, gives every draft a new approval key and blanks approve-link keys and bot tokens in the log. Every start of Mana:dev pulls a fresh copy, which wipes whatever dev did in the last one.
- **The watcher.** `up.sh` starts it with `WA_SNAPSHOT=1` and `WA_HOME` on the copy, on `MANA_WHATSAPP_PORT` (the dev server's port plus 11429: 18846 beside 7417), with a throwaway `WA_COCKPIT_SECRET` it hands only to the dev server, and stops it with the rest. Its log is `watcher.log` in the copy, after the pulled tail, and the dev server's log view reads it there.
- **What it does.** It starts no Chrome, reads nothing, and runs no triage, reply, whisper or sheet write, and a fetch to any host but the Mac fails (`lib/snapshot.mjs`). The owner's Send, a voice note's Send summary or transcript to chat and an approved draft land in the copy as sent, marked "Dev, not sent" on the page. Send and Skip decide drafts in the copy. Each Telegram message goes to the log after `telegram (dev, not sent):` as the owner would read it, bold as `*…*` and its buttons on a line under it (`[Open in Mana → …]`). Settings save into the copy's `groups.json`. Add chat searches the chats the copy knows. `/status` says `state: "snapshot"` with `snapshot.pulledAt`, and the page says it's a copy. Restart on the page does nothing in dev: restart Mana:dev. (why: docs/decisions/0031-whatsapp-dev-copy.md)

## What it never does, and what it does anyway

- It types into a chat's composer and presses send only for a draft the owner approved, a message he sent from the cockpit, a voice note's text in a chat he set to post them back, or Mana's answer to an @mana in a chat he lets it answer, after checking the open chat is that chat (see "Which chat is which"). Reading and Add chat type only into the search box of the chat list.
- It never asks WhatsApp Web's own modules (its require, its store, webpack) for anything: it reads only what the page shows, and a test keeps every page script off them.
- A question to the owner never gets an answer in his name without him: it becomes a draft that waits for his Send. Only an @mana gets an answer on its own, signed "Mana: ".
- Claude never gets a tool that writes. The week tasks and notes are the cockpit's writes, asked for by the watcher for a chat that has them on.
- It never writes the sheet's `Sonuc` or decision columns, never changes a row's No, date or status, and never deletes a row: an update adds to its problem and links and replaces its steps.
- Opening a chat marks its messages read for the whole account, seconds after they land. The groups it watches lose their unread badges on the owner's phone, and senders see his read receipts.
- To take a voice note's audio it clicks the note's play button, with playback refused, in the chat it already has open. Nothing plays on the Pro. Whether WhatsApp then shows the sender the note as played (the blue microphone) isn't checked yet.
- A voice note's audio stays on the Pro only until the note is transcribed or given up on. The transcript stays in `state.json` with its message, like any message text.
- It reads only what WhatsApp Web has on screen when it opens a chat. After a long outage, or a long stretch without listening, messages older than what's on screen at the catch-up read are missed; history that WhatsApp Web loads later is recognised by its date and kept as history, never triaged.
- Chrome restarts once a day, and whenever it dies (waiting 10 seconds, doubling up to 5 minutes). A page that neither links nor shows a QR for 5 minutes is reloaded, twice, before Chrome restarts.
