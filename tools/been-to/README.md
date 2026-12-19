# Been to

Native Mana travel journal. Opens from the Tools grid and can be pinned to the
sidebar using the existing tool placement menu. Data is private per resident.
On desktop the country sidebar sits on the left and the map fills the remaining
card width on the right, without the shell's centered width limit. Drag its
vertical divider to resize between 240px and 640px (while keeping room for the
map). The width saves per resident through settings. Arrow keys resize it;
double-click or Enter resets to 300px. Narrow screens retain the stacked layout.
The launcher opens tools in the current tab; Been to stays inside Mana.

## Behaviour

- Country records use ISO alpha-2 codes. Culturia alpha-3 codes are accepted at
  the API boundary and converted using the shared catalogue.
- Lived implies visited. Turning visited off also turns lived off, preserving
  notes and pins. Adding a city marks its country visited.
- Notes autosave on blur. Pending note drafts survive switching tools during
  the same browser session and are flushed when the pane closes.
- Country notes, pros, cons, city names and city notes display as full-height
  text. Click to edit inline; editors grow with the content. Blur saves,
  Escape cancels, and Ctrl/Command+Enter ends multiline editing. Pros and cons
  accept comma-separated or newline-separated labels.
- Israel is left out of the country catalogue (the owner's call, 2026-11-29): it isn't
  in the list or search, and its map shape draws as plain, unselectable land.
- Countries with small or missing map shapes are selectable by map dots or the
  searchable country list. A search looks across all countries regardless of
  the current list filter.
- City search covers all populated-place records in GeoNames' country exports,
  without a population threshold. The server caches each country on first use,
  searches local names and alternate spellings, and returns up to 30 matches
  with region labels. A custom city can still be placed on the map.
- Map markers stay small as the map zooms. Selected countries use amber fill;
  keyboard focus uses the country shape rather than a rectangular focus box.
- The map, projection library, flag styles and country catalogue load lazily.
  Assets have content hashes and use Mana's existing compression and cache.

## API

All routes derive identity from Mana's existing request authentication. Every
read and write is explicitly scoped by that identity, including pin IDs.

- `GET /api/been-to`: own country entries and city pins.
- `GET /api/been-to/places?country=AT&q=Kufstein`: geographic reference search.
  Country downloads are deduplicated and cached outside the repository at
  `~/.cache/mana/been-to-places/`. No personal travel data is sent to GeoNames;
  city queries are matched locally after downloading the country reference.
- `PATCH /api/been-to/countries/:code`: partial update of `visited`, `lived`,
  `notes`, `pros`, `cons`.
- `POST /api/been-to/cities`: `country_code`, `name`, `latitude`, `longitude`,
  optional `notes`. Exact duplicate pins are idempotent.
- `PATCH /api/been-to/cities/:id`: `name` and/or `notes`.
- `DELETE /api/been-to/cities/:id`: delete own pin and its notes.
- `POST /api/been-to/import`: `{ entries: [...] }`, a Culturia `country_entries`
  JSON array with `country_code`, `content`, `been_there`, `lived_there`, `pros`,
  and `cons`. Export only one user's entries. Imports validate before writing,
  apply atomically, and skip any country already present in Mana. Retrying an
  import cannot overwrite notes. The toolbar import control accepts this file.

The source reference, the owner's earlier culturia.xyz app, was cloned on the
Mana server for comparison. After the owner restored the paused Supabase project,
52 own country entries were imported on 2026-10-21: 52 visited, 6 lived in.
Every note, pro, con and presence flag was compared with the source after
import. Source credentials and personal exports are not committed.

## Data sources

Snapshots retrieved 2026-10-21. Public geographic reference data is committed;
personal visits and notes exist only in Mana's SQLite database.

- Map outlines: [world-atlas 2 / Natural Earth 1:110m](https://github.com/topojson/world-atlas),
  public domain. Preprojected with D3's Natural Earth projection at scale 175,
  translation `[500,252]`, and rounded to two decimals. Source:
  `https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json`.
- Country catalogue: [world-countries 5.1.0](https://github.com/mledoze/countries),
  ODbL 1.0. The derived catalogue in `dashboard/src/data/been-to-countries.json`
  remains under ODbL; see `country-data-LICENSE.txt`. Personal travel records
  are a separate database, not additions to this catalogue.
- City names and coordinates: [GeoNames country exports](https://download.geonames.org/export/dump/),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Search includes all
  feature-class P records, including small towns, villages and neighbourhoods,
  with alternate names and first-level administrative regions. Cached files
  can be removed to fetch a fresh country export. This replaces the earlier
  cities15000 snapshot. Custom pins cover places absent from the source.
- Flag assets: `flag-icons` (MIT), served as separate SVG files. No Unicode
  flag emoji or embedded base64 flags.

## Verification and deployment

Run in a local checkout, not through a mounted filesystem:

```sh
cd dashboard
pnpm typecheck
pnpm exec unrun src/lib/been-to.test.ts
cd client
pnpm typecheck
pnpm build
```

Server changes deploy with `dashboard/deploy-server.sh`. Tests use an in-memory
database and cover privacy, partial edits, status consistency, pin ownership,
coordinates, duplicate pins, atomic imports and preserving existing notes.
