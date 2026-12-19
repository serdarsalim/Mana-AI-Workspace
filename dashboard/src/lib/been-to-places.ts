import { promises as fs } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { BeenToError, countryCode } from "./been-to";

export interface Place {
  name: string; aliases: string; latitude: number; longitude: number;
  population: number; region: string;
}
export type PlaceResult = [name: string, aliases: string, latitude: number, longitude: number, region: string];
const compress = promisify(gzip), decompress = promisify(gunzip);
const fold = (value: string): string => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").replace(/ß/g, "ss").toLocaleLowerCase();

// All populated-place features, including villages, neighbourhoods and towns
// with zero/unknown population. No cities500/cities15000 population cut-off.
export function parsePlaceLine(line: string, country: string): Place | null {
  const r = line.split("\t");
  if (r.length < 19 || r[6] !== "P" || r[8] !== country) return null;
  const latitude = Number(r[4]), longitude = Number(r[5]);
  if (!r[1] || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { name: r[1], aliases: `${r[2]},${r[3]}`, latitude, longitude, population: Number(r[14]) || 0, region: r[10] || "" };
}
type IndexedPlace = Place & { key: string; search: string };
const index = (p: Place): IndexedPlace => ({ ...p, key: fold(p.name), search: fold(`${p.name},${p.aliases}`) });
function ranked(rows: IndexedPlace[], query: string): PlaceResult[] {
  const q = fold(query.trim());
  const matches = rows.filter(p => !q || p.search.includes(q));
  const score = (p: IndexedPlace) => !q || p.key === q ? 0 : p.key.startsWith(q) ? 1 : 2;
  return matches.sort((a,b) => score(a) - score(b) || b.population - a.population || a.name.localeCompare(b.name)).slice(0, 30)
    // Alternate names are searched here; they need not travel to the browser.
    .map((p): PlaceResult => [p.name, "", p.latitude, p.longitude, p.region]);
}
export function rankPlaces(rows: Place[], query: string): PlaceResult[] { return ranked(rows.map(index), query); }

export class GeoNamesPlaces {
  private ready = new Map<string, IndexedPlace[]>();
  private loading = new Map<string, Promise<IndexedPlace[]>>();
  constructor(private directory = path.join(homedir(), ".cache", "mana", "been-to-places")) {}
  async search(rawCountry: string, query: string): Promise<PlaceResult[]> {
    const code = countryCode(rawCountry);
    if (query.length > 120) throw new BeenToError("Use a shorter city search.");
    let rows = this.ready.get(code);
    if (!rows) {
      let pending = this.loading.get(code);
      if (!pending) {
        pending = this.load(code).then(data => {
          this.ready.set(code, data);
          if (this.ready.size > 8) this.ready.delete(this.ready.keys().next().value!);
          return data;
        }).finally(() => this.loading.delete(code));
        this.loading.set(code, pending);
      }
      rows = await pending;
    }
    return ranked(rows, query);
  }
  private async load(code: string): Promise<IndexedPlace[]> {
    const file = path.join(this.directory, `${code}-v1.json.gz`);
    try {
      const rows = JSON.parse((await decompress(await fs.readFile(file))).toString("utf8")) as Place[];
      if (Array.isArray(rows) && rows.every(p => typeof p.name === "string" && typeof p.aliases === "string" && Number.isFinite(p.latitude) && Number.isFinite(p.longitude))) return rows.map(index);
    } catch { /* Missing or interrupted caches rebuild from the public source. */ }
    const dir = await fs.mkdtemp(path.join(tmpdir(), "mana-places-"));
    try {
      const response = await fetch(`https://download.geonames.org/export/dump/${code}.zip`, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error(`GeoNames download returned ${response.status}`);
      const zip = Buffer.from(await response.arrayBuffer());
      if (zip.length > 100 * 1024 * 1024) throw new Error("Country file exceeds the download limit");
      const zipPath = path.join(dir, "country.zip");
      await fs.writeFile(zipPath, zip);
      const child = spawn("/usr/bin/unzip", ["-p", zipPath, `${code}.txt`], { stdio: ["ignore", "pipe", "pipe"] });
      child.stderr.resume();
      const done = new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", status => status === 0 ? resolve() : reject(new Error("Country archive could not be read")));
      });
      void done.catch(() => {});
      const places: Place[] = [], regions = new Map<string, string>();
      try {
        for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
          const place = parsePlaceLine(line, code);
          if (place) places.push(place);
          else {
            const r = line.split("\t");
            if (r[6] === "A" && r[7] === "ADM1" && r[8] === code && r[10] && r[1]) regions.set(r[10], r[1]);
          }
        }
        await done;
      } finally { if (child.exitCode === null) child.kill(); }
      for (const place of places) place.region = regions.get(place.region) || "";
      if (!places.length) throw new Error("No populated places in the country archive");
      await fs.mkdir(this.directory, { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temporary, await compress(Buffer.from(JSON.stringify(places))));
      await fs.rename(temporary, file);
      return places.map(index);
    } catch (error) {
      console.error(`[been-to] City catalogue ${code}:`, error instanceof Error ? error.message : error);
      throw new BeenToError("City search could not load. Try again or place a pin on the map.", 503);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  }
}
