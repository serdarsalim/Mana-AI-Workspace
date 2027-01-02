// Learning paths: the JSON Claude writes, every try at a stop, and the recordings of his voice. Private: everything is
// scoped to currentUser(), which the route wrapper sets.
//
// Nobody's opinion is stored. The server works out a try's score with the same score() the page uses, and progress is
// read from the tries every time (../learn-path.ts), so there is no second number that could disagree.
import { randomUUID } from "node:crypto";
import { existsSync, promises as fs, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { best, nextPrize, PATHS_FULL, pathsFull, score, standing, stopsOf, takesPlace, type LearnPath, type Parts, type Try } from "../learn-path";
import type { LearnBrief, LearnPaths, LearnPathStatus, LearnPathSummary, LearnPathView } from "../types";
import { claudeRoute } from "./ai";
import { currentUser, db, runAsUser } from "./db";
import { DEV } from "./dev-mode";
import { checkPath } from "./learn-path-check";
import { writeChapter, writePath } from "./learn-path-writer";
import { manaPaths } from "./paths";
import { wavSeconds } from "./whisper-window";

export class LearnPathError extends Error {
  /** `problems`: what checkPath found wrong with a path, a line each. */
  constructor(readonly status: number, message: string, readonly problems?: string[]) { super(message); }
}

interface PathRow { id: number; title: string; status: LearnPathStatus; path_json: string | null; error: string | null; brief_json: string | null; updated_at: number }
interface TryRow { id: number; path_id: number; stop_id: string; score: number; parts_json: string; who: string | null; link: string | null; take: string | null; at: number }

const now = (): number => Math.floor(Date.now() / 1000);
const words = (v: unknown): string => typeof v === "string" ? v.trim() : "";
const cut = (s: string, max: number): string => s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;

// ── What Claude is writing ──

// By path. Only this process writes paths, so a row that says 'writing' and isn't in here was cut off by a restart.
const jobs = new Map<number, { login: string; chapter?: string }>();
const NO_CLAUDE = "This copy of Mana can't reach Claude. The ready-made paths work without it.";

/** Runs one piece of writing off to the side and saves what comes back, as the user who asked for it. */
function inBackground(id: number, job: { chapter?: string; failed: string }, work: () => Promise<LearnPath>): void {
  const login = currentUser(), mine = { login, chapter: job.chapter };
  jobs.set(id, mine);
  const save = (sql: string, ...values: unknown[]) => { if (jobs.get(id) === mine) db.prepare(sql).run(...values, now(), id); };
  void runAsUser(login, async () => work()).then(
    (path) => save("UPDATE learn_paths SET title = ?, path_json = ?, status = 'ready', error = NULL, updated_at = ? WHERE id = ?", path.title, JSON.stringify(path)),
    (e: unknown) => {
      console.error(`[learn] writing path ${id} failed: ${e instanceof Error ? e.message : String(e)}`);
      save("UPDATE learn_paths SET status = CASE WHEN path_json IS NULL THEN 'failed' ELSE 'ready' END, error = ?, updated_at = ? WHERE id = ?", job.failed);
    },
  ).catch((e: unknown) => console.error(`[learn] path ${id} couldn't be saved:`, e))
    .finally(() => { if (jobs.get(id) === mine) jobs.delete(id); });
}

/** Throws when Claude can't be asked now. A run takes minutes and costs money, so there is one at a time for each person. */
function mayAsk(): void {
  if (DEV) throw new LearnPathError(409, NO_CLAUDE);
  // Switched off in the owner file: he hears that now, and not as a path that failed for no reason he can see.
  const route = claudeRoute(["-p"], "Writing a path");
  if (route.kind === "off") throw new LearnPathError(503, route.error.message);
  if ([...jobs.values()].some((j) => j.login === currentUser())) throw new LearnPathError(409, "Mana is still writing something for you. Try again when it's done.");
}

// ── Paths ──

/** The row, or the same one marked as failed when a restart cut its writing off. */
function settled(row: PathRow): PathRow {
  if (row.status !== "writing" || jobs.has(row.id)) return row;
  const error = "The writing stopped before the path was done. Start it again.";
  db.prepare("UPDATE learn_paths SET status = 'failed', error = ? WHERE id = ?").run(error, row.id);
  return { ...row, status: "failed", error };
}

function rowOf(id: number): PathRow {
  const row = db.prepare("SELECT * FROM learn_paths WHERE id = ? AND user_login = ? AND archived_at IS NULL").get(id, currentUser()) as PathRow | undefined;
  if (!row) throw new LearnPathError(404, "That path isn't here.");
  return settled(row);
}

const pathOf = (row: PathRow): LearnPath | null => row.path_json ? JSON.parse(row.path_json) as LearnPath : null;
const briefOf = (row: PathRow): LearnBrief | null => row.brief_json ? JSON.parse(row.brief_json) as LearnBrief : null;

function viewOf(row: PathRow): LearnPathView {
  const path = pathOf(row), writing = jobs.get(row.id)?.chapter, brief = path ? null : briefOf(row);
  return { id: row.id, status: row.status, path, tries: triesOf(row.id, path), ...(writing ? { writing } : {}), ...(row.error ? { error: row.error } : {}), ...(brief ? { brief } : {}) };
}

function summaryOf(row: PathRow): LearnPathSummary {
  const path = pathOf(row), tries = triesOf(row.id, path), next = path && nextPrize(path, tries);
  return {
    id: row.id, title: row.title, goal: path?.goal ?? cut(briefOf(row)?.goal ?? "", 200), status: row.status,
    stops: path ? stopsOf(path).length : 0, done: path ? standing(path, tries).done.size : 0, updated: row.updated_at, ...(next ? { next } : {}),
  };
}

const lastOpened = (): number | undefined => (db.prepare("SELECT id FROM learn_paths WHERE user_login = ? AND archived_at IS NULL AND opened_at IS NOT NULL ORDER BY opened_at DESC, id DESC LIMIT 1").get(currentUser()) as { id: number } | undefined)?.id;

/** Everything the Learn screen draws first, in one answer. */
export function learnPaths(): LearnPaths {
  const rows = (db.prepare("SELECT * FROM learn_paths WHERE user_login = ? AND archived_at IS NULL ORDER BY updated_at DESC, id DESC").all(currentUser()) as PathRow[]).map(settled);
  const last = lastOpened(), open = rows.find((r) => r.id === last);
  return {
    paths: rows.map(summaryOf), open: open ? viewOf(open) : null,
    starters: readyMade().map(({ name, path }) => { const stops = stopsOf(path); return { name, title: path.title, goal: path.goal, stops: stops.length, minutes: stops.reduce((n, s) => n + s.minutes, 0), things: path.chapters.map((c) => c.prize.thing) }; }),
  };
}

/** One path with all its tries. It becomes the one the screen opens on. */
export function openPath(id: number): LearnPathView {
  const row = rowOf(id);
  // The page asks again and again while Claude writes, so only a change is written down. Two paths opened within one
  // second still have an order.
  if (lastOpened() !== id) db.prepare("UPDATE learn_paths SET opened_at = MAX(?, 1 + (SELECT COALESCE(MAX(opened_at), 0) FROM learn_paths WHERE user_login = ?)) WHERE id = ?").run(now(), currentUser(), id);
  return viewOf(row);
}

export function archivePath(id: number): void {
  const { changes } = db.prepare("UPDATE learn_paths SET archived_at = COALESCE(archived_at, ?) WHERE id = ? AND user_login = ?").run(now(), id, currentUser());
  if (!changes) throw new LearnPathError(404, "That path isn't here.");
  jobs.delete(id);   // what is still being written for it is dropped, and he can start another one
}

/** Throws when he has three paths going. Every way to get one more comes through here: the page, the chat, an agent. */
function room(): void {
  const rows = (db.prepare("SELECT * FROM learn_paths WHERE user_login = ? AND archived_at IS NULL").all(currentUser()) as PathRow[]).map(settled);
  if (pathsFull(rows.map(summaryOf))) throw new LearnPathError(409, PATHS_FULL);
}

/** Undoes archivePath. The path with all its tries is back, and open. */
export function bringBack(id: number): LearnPathView {
  const away = db.prepare("SELECT * FROM learn_paths WHERE id = ? AND user_login = ? AND archived_at IS NOT NULL").get(id, currentUser()) as PathRow | undefined;
  if (away && takesPlace(summaryOf(away))) room();
  const { changes } = db.prepare("UPDATE learn_paths SET archived_at = NULL WHERE id = ? AND user_login = ?").run(id, currentUser());
  if (!changes) throw new LearnPathError(404, "That path isn't here.");
  return openPath(id);
}

function add(title: string, status: LearnPathStatus, path: LearnPath | null, brief: LearnBrief | null): number {
  return Number(db.prepare("INSERT INTO learn_paths (user_login, title, status, path_json, brief_json) VALUES (?, ?, ?, ?, ?)")
    .run(currentUser(), title, status, path && JSON.stringify(path), brief && JSON.stringify(brief)).lastInsertRowid);
}

const refuse = (problems: string[]): never => { throw new LearnPathError(400, "This path doesn't follow the format.", problems); };

/** A finished path, from an agent or from the ready-made ones. */
export function savePath(raw: unknown): LearnPathView {
  const { path, problems } = checkPath(raw);
  if (problems) return refuse(problems);
  room();
  return openPath(add(path.title, "ready", path, null));
}

/** New content for a path he has, from an agent. It stays his path: the same id, every try, and its place among the others. Saved as a second path it would start at nothing (docs/decisions/0113). */
export function replacePath(id: number, raw: unknown): LearnPathView {
  const was = pathOf(rowOf(id)), { path, problems } = checkPath(raw);
  if (problems) return refuse(problems);
  // A try counts for the id of its stop, and says nothing about a stop of another kind.
  const tried = new Set(triesOf(id, was).map((t) => t.stop)), kinds = new Map(was && stopsOf(was).map((s) => [s.id, s.kind]));
  const other = stopsOf(path).filter((s) => tried.has(s.id) && kinds.get(s.id) !== s.kind);
  if (other.length) return refuse(other.map((s) => `stop ${s.id}: has tries as ${kinds.get(s.id)}, and they would count for this ${s.kind}. Give it an id of its own`));
  if (jobs.has(id)) throw new LearnPathError(409, "Claude is writing on this path. Change it when that is done.");
  db.prepare("UPDATE learn_paths SET title = ?, path_json = ?, status = 'ready', error = NULL, updated_at = ? WHERE id = ?").run(path.title, JSON.stringify(path), now(), id);
  return viewOf(rowOf(id));
}

const READY_MADE = join(manaPaths().tools, "learn", "paths");
/** The paths that come with Mana, by file name. One that breaks the format is left out and named in the log. */
function readyMade(): { name: string; path: LearnPath }[] {
  if (!existsSync(READY_MADE)) return [];
  return readdirSync(READY_MADE).filter((f) => /^[a-z0-9][a-z0-9-]*\.json$/.test(f)).sort().flatMap((file) => {
    try {
      const { path, problems } = checkPath(JSON.parse(readFileSync(join(READY_MADE, file), "utf8")));
      if (path) return [{ name: file.slice(0, -".json".length), path }];
      throw new Error(problems.join("; "));
    } catch (e) {
      console.error(`[learn] ready-made path ${file} can't be used: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  });
}

export function startReadyMade(name: unknown): LearnPathView {
  const found = readyMade().find((r) => r.name === name);
  if (!found) throw new LearnPathError(404, "There is no ready-made path with that name.");
  return savePath(found.path);
}

const BRIEF_MAX = 2000;
/** Has Claude write a path for a goal. Answers at once; the path is there when its status is 'ready'. */
export function askForPath(body: Record<string, unknown>): LearnPathView {
  const goal = words(body["goal"]), can = words(body["now"]), minutes = body["minutes"] ?? undefined;
  if (!goal) throw new LearnPathError(400, "Say what you want to be able to do.");
  if (goal.length > BRIEF_MAX || can.length > BRIEF_MAX) throw new LearnPathError(400, "Keep it to 2,000 characters.");
  if (minutes !== undefined && !(typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 5 && minutes <= 240)) throw new LearnPathError(400, "The minutes are a whole number from 5 to 240.");
  room();
  mayAsk();
  const brief: LearnBrief = { goal, ...(can ? { now: can } : {}), ...(minutes ? { minutes } : {}) }, id = add(cut(goal, 60), "writing", null, brief);
  inBackground(id, { failed: "Mana couldn't write this path. Try again, or say the goal in other words." }, () => writePath(brief));
  return openPath(id);
}

/** Has Claude write a chapter that is only planned so far. Answers at once, with `writing` set to it. */
export function askForChapter(id: number, chapterId: string): LearnPathView {
  const row = rowOf(id), path = pathOf(row), chapter = path?.chapters.find((c) => c.id === chapterId);
  if (!path || !chapter) throw new LearnPathError(404, "That chapter isn't in this path.");
  // Asked twice, on a slow line or in a page that hasn't noticed: the answer is where it stands.
  if (jobs.get(id)?.chapter === chapterId || !chapter.stops.some((s) => "planned" in s)) return viewOf(row);
  mayAsk();
  db.prepare("UPDATE learn_paths SET error = NULL WHERE id = ?").run(id);
  const brief = briefOf(row) ?? { goal: path.goal };
  inBackground(id, { chapter: chapterId, failed: "Mana couldn't write the next chapter. Try again." }, () => writeChapter(path, chapterId, brief, triesOf(id, path)));
  return viewOf(rowOf(id));
}

// ── Tries ──

const TAKES = join(manaPaths().uploads, "learn");
/** A copy of the database without the recordings (dev, a restored backup) offers none. */
const recorded = (row: TryRow): boolean => !!row.take && existsSync(join(TAKES, row.take));

const tryRows = (pathId: number): TryRow[] => db.prepare("SELECT * FROM learn_tries WHERE path_id = ? AND user_login = ? ORDER BY id").all(pathId, currentUser()) as TryRow[];
const toTry = (row: TryRow): Try => ({
  id: row.id, stop: row.stop_id, score: row.score, parts: JSON.parse(row.parts_json) as Parts, at: row.at,
  ...(row.who ? { who: row.who } : {}), ...(row.link ? { link: row.link } : {}), ...(recorded(row) ? { take: true as const } : {}),
});
/** His tries at the stops a path has now. A path that was changed in place can have lost one: its tries stay in the table, and count again when the stop is back. */
function triesOf(pathId: number, path: LearnPath | null): Try[] {
  const here = new Set(path && stopsOf(path).map((s) => s.id));
  return tryRows(pathId).filter((r) => here.has(r.stop_id)).map(toTry);
}

function tryRow(id: number): TryRow {
  const row = db.prepare("SELECT * FROM learn_tries WHERE id = ? AND user_login = ?").get(id, currentUser()) as TryRow | undefined;
  if (!row) throw new LearnPathError(404, "That try isn't here.");
  return row;
}

function partsOf(v: unknown): Parts {
  const parts = v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v) : null;
  if (!parts || parts.length > 16 || !parts.every(([name, n]) => /^[a-z]\w{0,23}$/i.test(name) && Number.isFinite(n))) throw new LearnPathError(400, "parts holds up to 16 numbers, each under a short name.");
  return Object.fromEntries(parts) as Parts;
}

/** What a try can show as proof: an address others can open, or the photo he just sent to /api/upload. */
const PROOF = /^(https:\/\/[^\s"<>]+|\/api\/uploads\/[a-f0-9-]{36}\.(webp|png|jpe?g))$/;

/** Writes a try down. What was counted comes from the page, the score is worked out here. */
export function addTry(pathId: number, body: Record<string, unknown>): Try {
  const path = pathOf(rowOf(pathId)), stop = path && stopsOf(path).find((s) => s.id === body["stop"]);
  // A page that was open while the path changed in place can still send a stop it has lost.
  if (!stop) throw new LearnPathError(400, "This path doesn't have that stop. If it changed since you opened it, open Learn again.");
  if ("planned" in stop) throw new LearnPathError(400, "That stop isn't in this path yet.");
  const parts = partsOf(body["parts"]), who = words(body["who"]), link = words(body["link"]);
  if (who.length > 60) throw new LearnPathError(400, "Keep the name to 60 characters.");
  if (link && (link.length > 300 || !PROOF.test(link))) throw new LearnPathError(400, "The link starts with https:// and has 300 characters at most.");
  const { lastInsertRowid } = db.prepare("INSERT INTO learn_tries (user_login, path_id, stop_id, score, parts_json, who, link, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(currentUser(), pathId, stop.id, score(stop, parts), JSON.stringify(parts), who || null, link || null, now());
  db.prepare("UPDATE learn_paths SET updated_at = ? WHERE id = ?").run(now(), pathId);
  return toTry(tryRow(Number(lastInsertRowid)));
}

/** A stop in real life that he did, told in a chat. The other kinds are measured on the page, so nobody can talk his way past them. */
export function didIt(pathId: number, stopId: string, told: { who?: string; link?: string; before?: string; after?: string }): Try {
  const path = pathOf(rowOf(pathId)), stop = path && stopsOf(path).find((s) => s.id === stopId);
  if (!stop || "planned" in stop) throw new LearnPathError(400, "That stop isn't in this path yet.");
  if (stop.kind !== "do") throw new LearnPathError(400, "Only a stop in real life can be marked as done in a chat. This one counts on the Learn page.");
  const minutes = [told.before, told.after].map((v) => v === undefined ? null : Number(v)), [before, after] = minutes;
  if (minutes.some((n) => n !== null && !(Number.isInteger(n) && n >= 0 && n <= 10080))) throw new LearnPathError(400, "before and after are minutes a week, as whole numbers.");
  return addTry(pathId, { stop: stopId, parts: { done: 1, ...(stop.saves && before != null && after != null ? { before, after, saved: Math.max(0, before - after) } : {}) }, who: told.who, link: told.link });
}

// ── Recordings ──
// Files, not rows: dev copies the whole database over a slow line at every start (scripts/dev/pull-prod-data.sh, which
// leaves this folder out). /api/uploads can't reach a folder in here, so only readTake gives one out, to the person
// who made it.

export const TAKE_MAX = 10 * 1024 * 1024;

/** Saves the recording of a try, and lets go of the ones nobody will play again: the first, the best and the two latest
 *  of a stop stay. Every try keeps its measurements. Answers the tries of this stop that can still be heard. */
export async function saveTake(tryId: number, wav: Buffer): Promise<{ takes: number[] }> {
  const row = tryRow(tryId);
  if (wav.length > TAKE_MAX) throw new LearnPathError(413, "A recording has 10 MB at most.");
  if (!wavSeconds(wav)) throw new LearnPathError(400, "That isn't a WAV recording.");
  // Sent again because the answer got lost: the first one stays, browsers keep it for good.
  if (!row.take) {
    const file = `${randomUUID()}.wav`;
    await fs.mkdir(TAKES, { recursive: true, mode: 0o700 });
    await fs.writeFile(join(TAKES, file), wav, { mode: 0o600 });
    const { changes } = db.prepare("UPDATE learn_tries SET take = ? WHERE id = ? AND take IS NULL").run(file, tryId);
    if (!changes) await letGo(file);
  }
  const rows = tryRows(row.path_id).filter((r) => r.stop_id === row.stop_id && recorded(r));
  const keep = new Set([rows[0]?.id, best(rows.map(toTry)).get(row.stop_id)?.id, ...rows.slice(-2).map((r) => r.id)]), old = rows.filter((r) => !keep.has(r.id));
  for (const r of old) db.prepare("UPDATE learn_tries SET take = NULL WHERE id = ?").run(r.id);
  await Promise.all(old.map((r) => letGo(r.take!)));
  return { takes: rows.filter((r) => keep.has(r.id)).map((r) => r.id) };
}
const letGo = (file: string): Promise<void> => fs.unlink(join(TAKES, file)).catch(() => undefined);

/** The bytes a Range header asks for, null for the whole file. */
export function rangeOf(header: string | undefined, size: number): { start: number; end: number } | "outside" | null {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? [];
  if (!from && !to) return null;
  const start = from ? Number(from) : Math.max(0, size - Number(to)), end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start <= end ? { start, end } : "outside";
}

/** How to answer for a recording: which bytes of which file, and the headers. Safari plays audio only from a server that
 *  gives out the parts it asks for. A recording never changes, so the browser keeps it. */
export function readTake(tryId: number, range?: string): { status: 200 | 206 | 416; headers: Record<string, string | number>; file: string; start: number; end: number } {
  const row = tryRow(tryId);
  if (!recorded(row)) throw new LearnPathError(404, "There is no recording of that try.");
  const file = join(TAKES, row.take!), size = statSync(file).size, part = rangeOf(range, size);
  if (part === "outside") return { status: 416, headers: { "content-range": `bytes */${size}` }, file, start: 0, end: 0 };
  const { start, end } = part ?? { start: 0, end: size - 1 };
  return {
    status: part ? 206 : 200, file, start, end,
    headers: {
      "content-type": "audio/wav", "content-length": end - start + 1, "accept-ranges": "bytes", "cache-control": "private, max-age=31536000, immutable",
      ...(part ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    },
  };
}
