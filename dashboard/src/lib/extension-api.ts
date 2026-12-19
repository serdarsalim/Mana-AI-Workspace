// What an extension's server side builds on (docs/mana-core.md, "Extensions"). Extensions import this file,
// never lib/extensions.ts: that one loads the extensions, so importing it back from one would be a loop.
import type http from "node:http";
import type Database from "better-sqlite3";
import type { NotifyArgs } from "./db";
import type { KindSpec } from "./notification-kinds";

export interface ExtensionUser { login: string; role: string }

export interface RouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  /** The request's path, as server.ts matches it. */
  path: string;
  user: ExtensionUser;
  sendJson(res: http.ServerResponse, code: number, obj: unknown): void;
  readBody(req: http.IncomingMessage, max?: number): Promise<Record<string, unknown>>;
}

/** A request that hasn't signed in, so it names no user. */
export type PublicRouteContext = Omit<RouteContext, "user">;

/** What Core lends an extension once, at load, in dev too. */
export interface CoreContext {
  db: Database.Database;
  dev: boolean;
  vaultRoot: string;
  ownerLogin: string;
  /** Saves a new note in the owner's Notes under a free name made from the title; returns the file name. */
  saveOwnerNote(title: string, markdown: string): Promise<string>;
  /** Starts the picture for one of the owner's Publisher drafts. */
  startDraftImage(draftId: number): void;
}

export interface StartContext {
  ownerLogin: string;
  /** Posts a card to the owner's Notifications. */
  notify(args: NotifyArgs): number;
  /** The owner's notes folder. */
  notesDir: string;
}

export interface ManaExtension {
  name: string;
  /** Sets itself up with Core's database and helpers, once at load, in dev mode too. */
  init?(core: CoreContext): void;
  /** Answers a request it owns and returns true; anything else returns false. Runs after sign-in, before
   * Core's own routes. */
  route?(ctx: RouteContext): boolean | Promise<boolean>;
  /** For machine callers that bring their own credential (a token in a header): answers a request it owns and
   * returns true, anything else false. Runs before sign-in, on either door, for paths under /api/ only, so it must
   * authenticate the caller itself. */
  publicRoute?(ctx: PublicRouteContext): boolean | Promise<boolean>;
  /** Starts its loops and timers. Dev mode never calls it: it lists devSkips instead. */
  start?(ctx: StartContext): void;
  /** What start() runs, one line each, for dev mode's banner. */
  devSkips?: string[];
  /** A note the owner or an agent saved in Notes. */
  onNoteSaved?(file: string, content: string, user: ExtensionUser): void;
  /** Notification kinds it posts: who they're from and their default action. */
  notificationKinds?: Record<string, KindSpec>;
  /** Kinds the owner can mute in Settings, one row each. */
  notificationGroups?: Array<{ id: string; label: string; description: string; kinds: string[] }>;
}

export const defineExtension = (e: ManaExtension): ManaExtension => e;
