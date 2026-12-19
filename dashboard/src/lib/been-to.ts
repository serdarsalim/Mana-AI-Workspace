import type Database from "better-sqlite3";
import countries from "../data/been-to-countries.json";
import type { BeenToCountry, BeenToCity } from "../types";

export class BeenToError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export type { BeenToCountry, BeenToCity };
const codes = new Set(countries.map(c => c.code));
const alpha3 = new Map(countries.map(c => [c.alpha3, c.code]));
const COUNTRY_COLS = "country_code,visited,lived,notes,pros,cons,created_at,updated_at";
const CITY_COLS = "id,country_code,name,latitude,longitude,notes,created_at,updated_at";
function text(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || value.length > max) throw new BeenToError(`${label} must be text up to ${max.toLocaleString()} characters.`);
  return value.trim();
}
function labels(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20) throw new BeenToError("Use up to 20 pros or cons.");
  return value.map(x => text(x, "Label", 200)).filter(Boolean);
}
function boolean(value: unknown): number {
  if (typeof value !== "boolean") throw new BeenToError("Visited and lived must be true or false.");
  return value ? 1 : 0;
}
export function countryCode(value: unknown): string {
  if (typeof value !== "string") throw new BeenToError("Choose a country.");
  const raw = value.toUpperCase();
  const code = alpha3.get(raw) || raw;
  if (!codes.has(code)) throw new BeenToError("Choose a recognised country.");
  return code;
}
function coordinate(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > max) throw new BeenToError("Choose a valid location on the map.");
  return Math.round(value * 1e6) / 1e6;
}
type CountryDb = Omit<BeenToCountry, "pros" | "cons"> & { pros: string; cons: string };
function decode(row: CountryDb): BeenToCountry { return { ...row, pros: JSON.parse(row.pros), cons: JSON.parse(row.cons) }; }

// The login is explicit on every read and write, including child-pin mutations.
// Database injection lets the privacy/import invariants run against an in-memory DB.
export class BeenToStore {
  constructor(private db: Database.Database) {}
  list(login: string): { countries: BeenToCountry[]; cities: BeenToCity[] } {
    return {
      countries: (this.db.prepare(`SELECT ${COUNTRY_COLS} FROM been_to_countries WHERE user_login=? ORDER BY country_code`).all(login) as CountryDb[]).map(decode),
      cities: this.db.prepare(`SELECT ${CITY_COLS} FROM been_to_cities WHERE user_login=? ORDER BY name COLLATE NOCASE,id`).all(login) as BeenToCity[],
    };
  }
  saveCountry(login: string, rawCode: string, patch: Record<string, unknown>): BeenToCountry {
    const code = countryCode(rawCode);
    // Validate before inserting, so malformed writes never create blank records.
    const values: Record<string, unknown> = {};
    if (patch.visited !== undefined) values.visited = boolean(patch.visited);
    if (patch.lived !== undefined) values.lived = boolean(patch.lived);
    if (patch.notes !== undefined) values.notes = text(patch.notes, "Notes", 30000);
    if (patch.pros !== undefined) values.pros = JSON.stringify(labels(patch.pros));
    if (patch.cons !== undefined) values.cons = JSON.stringify(labels(patch.cons));
    if (!Object.keys(values).length) throw new BeenToError("No country changes supplied.");
    if (values.lived === 1) values.visited = 1;
    else if (values.visited === 0) values.lived = 0;
    return this.db.transaction(() => {
      this.db.prepare("INSERT OR IGNORE INTO been_to_countries(user_login,country_code) VALUES (?,?)").run(login, code);
      const keys = Object.keys(values);
      this.db.prepare(`UPDATE been_to_countries SET ${keys.map(k => `${k}=?`).join(",")},updated_at=strftime('%s','now') WHERE user_login=? AND country_code=?`).run(...Object.values(values), login, code);
      return decode(this.db.prepare(`SELECT ${COUNTRY_COLS} FROM been_to_countries WHERE user_login=? AND country_code=?`).get(login, code) as CountryDb);
    })();
  }
  addCity(login: string, body: Record<string, unknown>): BeenToCity {
    const code = countryCode(body.country_code);
    const name = text(body.name, "City name", 160);
    if (!name) throw new BeenToError("Enter a city name.");
    const lat = coordinate(body.latitude, 90), lon = coordinate(body.longitude, 180);
    const notes = body.notes === undefined ? "" : text(body.notes, "Notes", 30000);
    return this.db.transaction(() => {
      this.saveCountry(login, code, { visited: true });
      this.db.prepare("INSERT OR IGNORE INTO been_to_cities(user_login,country_code,name,latitude,longitude,notes) VALUES (?,?,?,?,?,?)").run(login, code, name, lat, lon, notes);
      return this.db.prepare(`SELECT ${CITY_COLS} FROM been_to_cities WHERE user_login=? AND country_code=? AND name=? AND latitude=? AND longitude=?`).get(login, code, name, lat, lon) as BeenToCity;
    })();
  }
  patchCity(login: string, id: number, body: Record<string, unknown>): BeenToCity {
    const values: Record<string, unknown> = {};
    if (body.name !== undefined) {
      values.name = text(body.name, "City name", 160);
      if (!values.name) throw new BeenToError("Enter a city name.");
    }
    if (body.notes !== undefined) values.notes = text(body.notes, "Notes", 30000);
    if (!Object.keys(values).length) throw new BeenToError("No city changes supplied.");
    const result = this.db.prepare(`UPDATE been_to_cities SET ${Object.keys(values).map(k => `${k}=?`).join(",")},updated_at=strftime('%s','now') WHERE user_login=? AND id=?`).run(...Object.values(values), login, id);
    if (!result.changes) throw new BeenToError("City pin not found.", 404);
    return this.db.prepare(`SELECT ${CITY_COLS} FROM been_to_cities WHERE user_login=? AND id=?`).get(login, id) as BeenToCity;
  }
  deleteCity(login: string, id: number): void {
    if (!this.db.prepare("DELETE FROM been_to_cities WHERE user_login=? AND id=?").run(login, id).changes) throw new BeenToError("City pin not found.", 404);
  }
  importCulturia(login: string, raw: unknown): { imported: number; skipped: number } {
    if (!Array.isArray(raw) || raw.length > 300) throw new BeenToError("Choose a Culturia country entries JSON export (up to 300 entries).");
    const seen = new Set<string>();
    const owners = new Set<string>();
    const rows = raw.map((r: unknown) => {
      if (!r || typeof r !== "object" || Array.isArray(r)) throw new BeenToError("Invalid Culturia entry.");
      const row = r as Record<string, unknown>;
      if (typeof row.user_id === "string") owners.add(row.user_id);
      if (owners.size > 1) throw new BeenToError("Export only your own Culturia entries.");
      const code = countryCode(row.country_code);
      if (seen.has(code)) throw new BeenToError("The export has more than one entry for a country. Export only your own entries.");
      seen.add(code);
      const visited = boolean(row.been_there ?? false), lived = boolean(row.lived_there ?? false);
      return { code, notes: text(row.content ?? "", "Notes", 30000), pros: labels(row.pros ?? []), cons: labels(row.cons ?? []), visited: !!(visited || lived), lived: !!lived };
    });
    // Existing Mana records always win. The import is atomic and repeatable.
    return this.db.transaction(() => {
      let imported = 0, skipped = 0;
      for (const row of rows) {
        if (this.db.prepare("SELECT 1 FROM been_to_countries WHERE user_login=? AND country_code=?").get(login, row.code)) { skipped++; continue; }
        this.saveCountry(login, row.code, row);
        imported++;
      }
      return { imported, skipped };
    })();
  }
}
