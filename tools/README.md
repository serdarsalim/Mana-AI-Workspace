# Mana tools

Tools are units of capability in Mana. Each tool is a folder in this directory. Adding a tool = creating a folder. Removing a tool = moving its folder under `.archived/` (data stays in the DB until you explicitly prune).

## Anatomy of a tool

```
tools/<name>/
  tool.json         # manifest — name, mode (private/shared), persona, tables, mutations
  persona.md        # the agent doc — markdown, no frontmatter
  schema.sql        # additive DDL — CREATE TABLE IF NOT EXISTS / ALTER ADD COLUMN
  ui/<panel>.ts     # optional cockpit right-pane component(s)
```

## `tool.json` shape

```json
{
  "name": "grocery",
  "label": "Grocery",
  "mode": "shared",
  "persona": "grocery-keeper",
  "personaPath": "tools/grocery/persona.md",
  "tables": ["grocery_items"],
  "mutations": [
    { "name": "add_grocery",   "args": { "name": "string", "quantity": "string?", "category": "string?" } },
    { "name": "mark_bought",   "args": { "id": "number" } },
    { "name": "mark_used",     "args": { "id": "number" } },
    { "name": "remove_grocery","args": { "id": "number" } }
  ],
  "panel": "ui/grocery-section.ts",
  "ownerOnly": false
}
```

Field reference:
- `name` — kebab-case slug, must be unique. Used in REST paths and MCP tool names.
- `label` — display name in the cockpit UI.
- `mode` — `"private"` (rows scoped to current user via `user_login`) or `"shared"` (one set of rows, every user sees the same).
- `persona` — persona key (matches the `PersonaKey` union and the slash-command verb if you wire one).
- `personaPath` — vault-relative path to the persona doc. Defaults to `tools/<name>/persona.md`.
- `tables` — names of tables this tool owns. The cockpit applies `schema.sql` on startup.
- `mutations` — mutation surfaces exposed as REST/MCP/voice (V1 implements REST + MCP manually; auto-gen is V2).
- `panel` — optional path to a Lit component file for the cockpit right-pane view.
- `ownerOnly` — when true, only the owner sees + uses this tool.

## Schema rules (the discipline)

- **Additive only.** `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ADD COLUMN` (with default). The cockpit re-runs `schema.sql` on every startup; it must be idempotent.
- **Renames / drops require a migration file.** `tools/<name>/migrations/0001-rename-x.sql` — runs once, tracked.
- **Tools should not modify other tools' tables.** If a tool needs cross-tool data, query through the API.

## Lifecycle

- **Install**: create the folder. Restart the cockpit (5-second SSH build loop) to register.
- **Update**: edit the files in place. Cockpit picks up persona changes on the next chat turn; schema changes apply at next restart; UI changes apply at next client build.
- **Disable**: rename `tools/<name>/` to `tools/.archived/<name>/`. Data stays in the DB.
- **Remove for real**: write a separate migration that drops the tables. The framework will not auto-drop.

## Updating a tool

A tool is code: change its files in a checkout of Mana's code and ship them like any other change. Never edit them in place on the server.

Restart the cockpit after schema changes; it applies `schema.sql` on startup.

## Registry

The auto-generated index lives at `tools/directory.md`. Mana reads it to know which tools exist.
