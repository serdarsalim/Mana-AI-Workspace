# Goals tool

This folder declares the Goals tool in the framework registry. Goals predates the framework — its tables, REST endpoints, MCP tools, voice ops, and persona are all already wired into the dashboard codebase. This folder is the retrofit declaration:

- **`tool.json`** — manifest exposing Goals through `/api/tools` discovery.
- **Persona** lives at `60_Agent-System/goals-advisor.md` (not `tools/goals/persona.md`) because it predates the convention and is referenced from too many places to move safely tonight. The manifest's `personaPath` points there.
- **Schema** lives in `dashboard/db/schema.sql` for the same reason — it's older than the framework, and migrating it requires care (3 tables, ~10 columns, multiple `ensureColumn` patches).
- **`panel: null`** — Goals' UI is `<goals-section>` + `<week-section>`, registered directly in the cockpit shell. Future tools should ship their panel under `ui/`.

## What the future move looks like

When we're ready to do the full retrofit:

1. Move `60_Agent-System/goals-advisor.md` → `tools/goals/persona.md` (this folder), leaving a redirect note in the old location for a release.
2. Extract goals/key_results/weekly_commitments DDL from `dashboard/db/schema.sql` → `tools/goals/schema.sql`. Verify cockpit startup applies it (additive — CREATE TABLE IF NOT EXISTS).
3. Update `PERSONA_DOCS` in `dashboard/src/lib/mentor.ts` to read from the tool manifest instead of hardcoded paths.
4. Move `<goals-section>` and `<week-section>` Lit components into `tools/goals/ui/`. Update the cockpit shell to load tool panels by manifest reference instead of hardcoded imports.

That's the V2 framework story. V1 lives with the declaration-without-move pattern documented here, which is honest: the manifest tells `/api/tools` Goals exists; the code points to where it actually lives.
