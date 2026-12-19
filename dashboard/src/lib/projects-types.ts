// What the Projects page (cockpit pane "office") gets from /api/projects and
// /api/projects/detail. Types only, so the client can import them too.

import type { OfficeStatus } from "../types";

/** One State block item. status null: written by hand without a verified/intended mark. */
export interface StateItem {
  text: string;
  why?: string;
  impact?: string;
  details?: string;
  date?: string; // YYYY-MM-DD when the decision was made
  proof?: string;
  status: "verified" | "intended" | null;
}

/** A whole State block, as mcp/src/project-state.js reads it. */
export interface ProjectState {
  updated: string | null; // YYYY-MM-DD, the owner's date
  by: string | null; // the agent that wrote it, e.g. "claude-code"
  where: string | null; // the app it was written from
  goal: string | null;
  notes: string[]; // text someone wrote in the block by hand
  decided: StateItem[];
  ruled_out: StateItem[];
  blockers: StateItem[];
  in_progress: StateItem[];
  next: StateItem[];
}

/** What the list shows of a block: freshness, goal, blockers, next steps. */
export interface ProjectStateSummary {
  updated: string | null;
  by: string | null;
  goal: string | null;
  blockers: StateItem[];
  next: StateItem[];
}

export interface ProjectSummary {
  key: string; // "app:<id>", or "note:<name>" for a project note with no app
  id: number | null; // office app id
  name: string;
  status: OfficeStatus | null; // null: a project note with no app
  purpose: string | null;
  icon: string | null;
  note: string | null; // its project note, e.g. "20_Projects/Mana.md"
  state: ProjectStateSummary | null;
  unread: number; // unread handoffs addressed to it, under any of its names
}

export interface ProjectsResponse {
  projects: ProjectSummary[];
  staleDays: number; // older than this, a block needs checking (the MCP's rule)
  // The inbox dispatcher on the Air: paused (since when), or when it last logged. null: it never ran.
  dispatcher: { paused: boolean; since: number | null } | null;
}

export interface ProjectMessage {
  id: number;
  from_agent: string;
  to_agent: string;
  subject: string | null;
  created_at: number; // seconds
  read_at: number | null; // seconds
  inbound: boolean; // addressed to this project
}

export interface ProjectDetail {
  key: string;
  note: string | null;
  state: ProjectState | null;
  messages: ProjectMessage[]; // newest first, to or from this project
  more: number; // older ones not sent
  backups: BackupHealth[]; // empty: nothing of this project is backed up
}

/** How a backup's last success is proven (lib/backups.ts explains each). */
export type BackupCheck =
  | { kind: "folder"; path: string; match: string | null }
  | { kind: "log"; path: string; ok: string; fail: string | null }
  | { kind: "job"; job: string }
  | { kind: "none"; reason: string }; // deliberately not backed up: shown as decided, never red

/** One backup of an app, as stored in office_apps.backups. */
export interface BackupEntry {
  what: string; // what is copied, in plain words
  schedule: string; // when, in the owner's time: "Weekly, Sundays 23:00"
  cadence: "daily" | "weekly"; // how often it must succeed
  where: string[]; // where the copies are: "the Pro", "GitHub, encrypted"
  keep: string | null; // how long copies are kept: "Last 8"
  runsOn: string | null; // the machine and job that make it, for the details
  check: BackupCheck;
}

export interface BackupHealth extends BackupEntry {
  lastSuccessAt: string | null; // ISO
  status: "ok" | "late" | "failing" | "missing" | "skipped"; // missing: no success found; skipped: not backed up by choice
  problem: string | null;
}
