<!-- doc-mode: overwrite -->
# Projects

Everything the owner builds, where each project stands, and the clients the
projects are for. Owner only. On screen it's "Projects"; in the code it's
`office`. Why a client is its own record and people stay in Circles:
docs/decisions/0088-clients-on-projects-people-in-circles.md.

## Data (`tools/office/schema.sql`)

- `office_apps`: one row per project: name, folder, purpose, goal, stack, repo,
  logo, docs, status, and how it's backed up. Its blockers and next steps aren't
  here. They're read from the State block agents keep in the project's note
  (`dashboard/src/lib/projects.ts`).
- `office_clients`: one row per client (`dashboard/src/lib/clients.ts`): name,
  legal name, what they do, address, contact, the deal, and `to_check`, a JSON
  list of open doubts. Only the name is required. Two clients can't have names
  that differ only in case, accents, spaces or punctuation.
- `office_client_apps`: which projects are whose. A project can have several
  clients.
- `office_client_people`: who works at a client, in `sort_order`, and what goes
  to them there (`handles`). The person is a row of `circle_people`. Their name,
  role (`title`) and `heard_as` (how dictation writes the name when it gets it
  wrong) are read from Circles, never copied.

Deleting a client, a project or a person takes the links with it and leaves
whatever is at the other end.

`CREATE TABLE IF NOT EXISTS` skips a table that's already there, so a new column
on any of these needs an `ALTER TABLE` too, run before the first read:
`ensureOfficeSchema` in `dashboard/src/lib/db.ts` does it for `office_apps`, and
`ensureCircleSchema` in `dashboard/src/lib/circle.ts` for `circle_people`.

## Routes

| Route | What it does |
|---|---|
| `GET /api/projects` | Every project with its blockers, next steps and unread handoffs |
| `GET /api/projects/detail?key=app:<id>` | One project: the whole State block, its handoffs and backups |
| `GET /api/office`, `POST /api/office` | The directory's rows (`?lean=1` leaves out the text of their docs), or a new one |
| `GET`, `PATCH`, `DELETE /api/office/:id` | One row |
| `GET /api/office/:id/icon` | A project's logo |
| `GET /api/clients` | Every client, with `app_ids` and `people` (`id`, `name`, `role`, `handles`, `heard_as`) |
| `POST /api/clients` | A new client from `name` and any other field. Answers its `id` |
| `PATCH /api/clients/:id` | Changes the fields it's sent. `to_check` is always the whole list |
| `DELETE /api/clients/:id` | Removes the client and its links |
| `PUT`, `DELETE /api/clients/:id/apps/:appId` | Links a project, or unlinks it |
| `PUT`, `DELETE /api/clients/:id/people/:personId` | Links somebody or changes their `handles` and `sort_order`, or unlinks them |

The client routes answer 400 for a value they can't take, 404 for something that
isn't there and 409 for a name that's taken, with an `error` line that's shown to
the owner as it is.

## Screens (`dashboard/client/src/components/office/`)

- The list (`projects-list.ts`): the clients in one row, then a row per project.
  A search finds a project by its client's name too.
- A project (`project-detail.ts`, at `#/app/office?project=<id>`): a line under
  its goal for each client. With one client there's also a card
  (`client-card.ts`): who's who, the deal and what's still to check.
- A client (`client-detail.ts`, at `#/app/office?client=<id>`): the business
  card, the people, and every project of theirs with the blockers added up.

The deal and the "To check" list are edited where they stand. A person here is a
name and a role that open their profile in Circles, and the profile is where the
rest is edited: the role, how dictation hears the name, and what goes to them at
each client. It leads back to the page it was opened from, because the link keeps
that address and its name in the browser's history entry
(`dashboard/client/src/components/ui/way-back.ts`).

## Agents

`start_session` and `get_project_context` put a project's clients in its brief,
and a client's own name finds the client (`mcp/README.md`). Agents can't change
clients: there's no tool for it.
