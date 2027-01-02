// The Projects page (cockpit pane "office", client components/office): every
// app in the office directory with where it stands, read from the State block
// at the top of its project note (20_Projects/<name>.md, which the MCP's
// update_project_state writes), and how many handoffs wait in its inbox.
// Built 2026-11-22, when the owner asked for a Projects page he gets value from.
//
// The block is parsed by mcp/src/project-state.js, and notes and inbox names
// are matched to apps by mcp/src/directory.js: the same code the agents run,
// so this page and an agent's start_session never disagree about a project.

import { promises as fs, watch } from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-ignore: plain JS shared with the MCP (no types); the signatures are pinned just below
import { readState as readStateJs, STATE_STALE_DAYS as staleDaysJs } from "../../../mcp/src/project-state.js";
// @ts-ignore: plain JS shared with the MCP (no types); the signatures are pinned just below
import { buildDirectory as buildDirectoryJs, inboxKeysFor as inboxKeysForJs, displayName as displayNameJs, norm as normJs } from "../../../mcp/src/directory.js";
import type { OfficeAppRow } from "../types";
import { appDataPath } from "./paths";
import { directoryAliases } from "./directory-aliases";
import type { ProjectDetail, ProjectMessage, ProjectState, ProjectStateSummary, ProjectSummary, ProjectsResponse, StateItem } from "./projects-types";

interface NoteRef { name: string; path: string }
export type ProjectApp = Pick<OfficeAppRow, "id" | "name" | "status" | "purpose" | "icon" | "path" | "repo">;
interface Directory { apps: ProjectApp[]; notesFor: Map<ProjectApp, NoteRef[]>; looseNotes: NoteRef[] }
interface Message { id: number; from_agent: string; to_agent: string; subject: string | null; created_at: number; read_at: number | null }


const readState: (noteText: string) => ProjectState | null = readStateJs;
const STATE_STALE_DAYS: number = staleDaysJs;
const buildDirectory: (apps: ProjectApp[], opts: { aliases?: unknown; notes?: NoteRef[]; home?: string }) => Directory = buildDirectoryJs;
const inboxKeysFor: (dir: Directory, app: ProjectApp) => Set<string> = inboxKeysForJs;
const displayName: (app: { name: string }) => string = displayNameJs;
const norm: (s: unknown) => string = normJs;

// The list shows at most this many blockers and next steps (the MCP allows 3 of each).
const LIST_ITEMS = 3;
// A project's detail sends this many handoffs: unread ones to it first, then the newest.
const DETAIL_MESSAGES = 30;

/** Watch the directory so an atomic note replacement still sends a change. */
export function watchProjectNotes(vaultRoot: string, onChange: () => void): void {
  const directory = path.join(vaultRoot, "20_Projects");
  try {
    const watcher = watch(directory, { persistent: false }, (_event, name) => {
      if (name && !name.endsWith(".md")) return;
      if (name) stateCache.delete(path.join(directory, name));
      onChange();
    });
    watcher.on("error", (error) => console.warn("Projects live updates:", error.message));
  } catch (error) {
    console.warn("Projects live updates:", error);
  }
}

/** 20_Projects/*.md, as the MCP lists them (same names, same order). */
async function listProjectNotes(vaultRoot: string): Promise<NoteRef[]> {
  let entries: import("node:fs").Dirent[] = [];
  try { entries = await fs.readdir(path.join(vaultRoot, "20_Projects"), { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => ({ name: path.basename(e.name, ".md"), path: `20_Projects/${e.name}` }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Notes run long (memories get appended under the block), so each is read
// again only when it changes.
const stateCache = new Map<string, { mtimeMs: number; size: number; state: ProjectState | null }>();
async function stateOf(vaultRoot: string, note: NoteRef): Promise<ProjectState | null> {
  const file = path.join(vaultRoot, note.path);
  try {
    const st = await fs.stat(file);
    const hit = stateCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.state;
    const state = readState(await fs.readFile(file, "utf8"));
    stateCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, state });
    return state;
  } catch {
    return null;
  }
}

/** The directory as the memory server builds it: every name an app goes by, its note and its folder (an app's path
 * starts at the home folder, or at MANA_PORTFOLIO_HOME). */
export async function directoryFor(vaultRoot: string, apps: ProjectApp[]) {
  const notes = await listProjectNotes(vaultRoot);
  return { notes, dir: buildDirectory(apps, { aliases: directoryAliases(), notes, home: process.env.MANA_PORTFOLIO_HOME || os.homedir() }) };
}

const brief = (i: StateItem): StateItem => ({ text: i.text, status: i.status });

function summarize(s: ProjectState): ProjectStateSummary {
  return {
    updated: s.updated,
    by: s.by,
    goal: s.goal,
    blockers: s.blockers.slice(0, LIST_ITEMS).map(brief),
    next: s.next.slice(0, LIST_ITEMS).map(brief),
  };
}

/** The inbox dispatcher on the Air: paused since when, or when it last logged. null when it never ran here. */
async function dispatcherState(vaultRoot: string): Promise<ProjectsResponse["dispatcher"]> {
  const at = (key: "inboxPaused" | "inboxLog") => fs.stat(appDataPath(vaultRoot, key)).then((s) => s.mtimeMs, () => null);
  const [paused, log] = await Promise.all([at("inboxPaused"), at("inboxLog")]);
  if (paused != null) return { paused: true, since: Math.round(paused) };
  if (log != null) return { paused: false, since: Math.round(log) };
  return null;
}

/**
 * Every app with its State block (when its note has one) and its unread
 * handoffs, plus project notes that have a block but no app. In name order:
 * the page sorts by what needs the owner, against his own date.
 */
export async function listProjects(opts: { vaultRoot: string; apps: ProjectApp[]; unread: Array<Pick<Message, "to_agent">> }): Promise<ProjectsResponse> {
  const { dir } = await directoryFor(opts.vaultRoot, opts.apps);
  const waiting = new Map<string, number>();
  for (const m of opts.unread) waiting.set(norm(m.to_agent), (waiting.get(norm(m.to_agent)) ?? 0) + 1);
  const unreadFor = (keys: Iterable<string>) => [...keys].reduce((n, k) => n + (waiting.get(k) ?? 0), 0);

  const fromApps = dir.apps.map(async (app): Promise<ProjectSummary> => {
    const note = dir.notesFor.get(app)?.[0] ?? null;
    const state = note ? await stateOf(opts.vaultRoot, note) : null;
    return {
      key: `app:${app.id}`,
      id: app.id,
      name: displayName(app),
      status: app.status,
      purpose: app.purpose,
      icon: app.icon,
      note: note?.path ?? null,
      state: state ? summarize(state) : null,
      unread: unreadFor(inboxKeysFor(dir, app)),
    };
  });
  // A note no app claims shows only once someone gave it a State block.
  const fromNotes = dir.looseNotes.map(async (note): Promise<ProjectSummary | null> => {
    const state = await stateOf(opts.vaultRoot, note);
    if (!state) return null;
    return {
      key: `note:${note.name}`, id: null, name: note.name, status: null, purpose: null, icon: null,
      note: note.path, state: summarize(state), unread: unreadFor([norm(note.name)]),
    };
  });
  const projects = [...(await Promise.all(fromApps)), ...(await Promise.all(fromNotes)).filter((p): p is ProjectSummary => p !== null)];
  projects.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return { projects, staleDays: STATE_STALE_DAYS, dispatcher: await dispatcherState(opts.vaultRoot) };
}

/** One project's whole State block and its handoffs. null when the key names no app or note. */
export async function projectDetail(opts: { vaultRoot: string; apps: ProjectApp[]; messages: Message[]; key: string }): Promise<ProjectDetail | null> {
  const { notes, dir } = await directoryFor(opts.vaultRoot, opts.apps);
  let note: NoteRef | null;
  let keys: Set<string>;
  const appId = /^app:(\d+)$/.exec(opts.key)?.[1];
  if (appId) {
    const app = dir.apps.find((a) => a.id === Number(appId));
    if (!app) return null;
    note = dir.notesFor.get(app)?.[0] ?? null;
    keys = inboxKeysFor(dir, app);
  } else if (opts.key.startsWith("note:")) {
    note = notes.find((n) => n.name === opts.key.slice(5)) ?? null;
    if (!note) return null;
    keys = new Set([norm(note.name)]);
  } else return null;

  const inbound = (m: Message) => keys.has(norm(m.to_agent));
  const waiting = (m: Message) => inbound(m) && m.read_at == null;
  const mine = opts.messages
    .filter((m) => inbound(m) || keys.has(norm(m.from_agent)))
    .sort((a, b) => Number(waiting(b)) - Number(waiting(a)) || b.created_at - a.created_at || b.id - a.id);
  const messages: ProjectMessage[] = mine.slice(0, DETAIL_MESSAGES).map((m) => ({
    id: m.id, from_agent: m.from_agent, to_agent: m.to_agent, subject: m.subject,
    created_at: m.created_at, read_at: m.read_at, inbound: inbound(m),
  }));
  return {
    key: opts.key,
    note: note?.path ?? null,
    state: note ? await stateOf(opts.vaultRoot, note) : null,
    messages,
    more: mine.length - messages.length,
    backups: [], // filled by the route, which reads the app's backups column
  };
}
