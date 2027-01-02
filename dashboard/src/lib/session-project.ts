// The project a Claude Code session was about, for the nightly capture
// (scripts/distill.ts). Work it finds in the session goes there unless it names
// another project (memory-service.ts, defaultProject).
//
// The session's folder decides, matched to an app the way the memory server
// matches the folder an agent works in (mcp/src/directory.js).
import path from "node:path";
// @ts-ignore: plain JS shared with the MCP (no types); the signatures are pinned just below
import { appForDir as appForDirJs, inboxAddress as inboxAddressJs, resolve as resolveJs } from "../../../mcp/src/directory.js";
import type { directoryFor } from "./projects";

type Directory = Awaited<ReturnType<typeof directoryFor>>["dir"];
type App = Directory["apps"][number];
type Note = { name: string };
const appForDir: (dir: Directory, folder: string) => App | null = appForDirJs;
const inboxAddress: (app: App) => string = inboxAddressJs;
const resolve: (dir: Directory, query: string) => { app?: App | null; note?: Note | null; how?: string } = resolveJs;

// The name a project's facts carry, which is the one the memory server looks
// them up by (memoryKey in mcp/src/server.js): its note's, else the app's own.
const tagOf = (app?: App | null, note?: Note | null) => note ? note.name.toLowerCase() : app ? inboxAddress(app) : undefined;

/**
 * file is the digest's path in .transcripts, "<day>/<folder>__<session>.md",
 * and digest its text (tools/transcripts/harvest.mjs writes both). Undefined
 * when the session ran in no project's folder.
 */
export function sessionProject(dir: Directory, file: string, digest: string): string | undefined {
  const header = digest.split(/^\[(?:user|assistant)\] /m, 1)[0]!;
  const app = appForDir(dir, header.match(/^cwd: (.+)$/m)?.[1]?.trim() ?? "");
  if (app) return tagOf(app, dir.notesFor.get(app)?.[0]);
  // A folder the directory doesn't know can still have a project's name. Part
  // of a name doesn't count: it could be another project's.
  const hit = resolve(dir, path.basename(file).replace(/__[^_]*\.md$/, ""));
  return hit.how === "partial" ? undefined : tagOf(hit.app, hit.note);
}
