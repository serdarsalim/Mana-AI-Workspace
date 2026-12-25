import type { ToolInfo } from "@/api/client";
import type { RightPaneMode } from "@/store/mana-store";
import { extensionScreen } from "./screens";

// Pane destinations are explicit: a manifest alone cannot make arbitrary
// code, an external URL, or an owner-only view into a local route.
const PANE_MODES: ReadonlySet<RightPaneMode> = new Set([
  "been-to", "quran", "books", "lapbook", "goals", "canvas", "grocery", "finance", "circle", "learn", "office",
  "members", "publisher", "inbox", "notify", "settings", "whatsapp",
]);
// A Core screen, or one an extension adds (lib/screens.ts).
const isPane = (mode: string): boolean => PANE_MODES.has(mode) || !!extensionScreen(mode);
const ownerOnly = (mode: string): boolean => OWNER_MODES.has(mode) || !!extensionScreen(mode)?.ownerOnly;
const OWNER_MODES: ReadonlySet<RightPaneMode> = new Set([
  "office", "members", "publisher", "inbox", "whatsapp",
]);

export interface ToolRoute {
  mode: RightPaneMode;
  fromTools: boolean;
  standalone: boolean;
}

export function canOpenTool(mode: RightPaneMode, isOwner: boolean): boolean {
  return (mode === "tools" || isPane(mode)) && (!ownerOnly(mode) || isOwner);
}

/** The public website gives articles real paths: /notes (the list) and /notes/<slug> (one article),
 *  rendered for crawlers and link previews by the site's page function (mana-public api/page.js).
 *  Everything else in the app stays on # routes at the root. */
const NOTES_PATH = /^\/notes(?:\/([^/]+))?\/?$/;
/** The page's path, which only means something on the public website (the demo build). */
function sitePath(): string {
  return import.meta.env.VITE_DEMO && typeof location !== "undefined" ? location.pathname : "/";
}
const noHash = (hash: string) => hash === "" || hash === "#";
/** The address a page is on: its # route, or on the public website the path when there's none ("/" is About, an article
 *  is /notes/<slug>). What reads a # route below reads this too. */
export function pageAddress(at: Pick<Location, "hash" | "pathname"> = location): string {
  return import.meta.env.VITE_DEMO && noHash(at.hash) ? at.pathname : at.hash;
}

/** A note's own address: #/notes/<slug>, or on the public website /notes/<slug>. A published article. Returns its file name. */
export function requestedNote(hash: string, path = sitePath()): string | null {
  if (hash.startsWith("/")) return requestedNote("", hash);
  const m = hash.match(/^#\/notes\/([^/]+)$/) ?? (noHash(hash) ? path.match(NOTES_PATH) : null);
  if (!m?.[1]) return null;
  try { const slug = decodeURIComponent(m[1]!); return /^[\w.-]+$/.test(slug) ? `${slug}.md` : null; } catch { return null; }
}

/** The chat a link to the WhatsApp page names, #/app/whatsapp?chat=<name> (a week task's or a note's link back to the
 *  chat it came from, tools/whatsapp/lib/actions.mjs). */
export function requestedChat(hash: string): string | null {
  if (import.meta.env.VITE_DEMO && /^#\/(?:tools|app|t)\/visitor-chat(?:\?.*)?$/.test(hash)) return PUBLIC_OWNER_CHAT;
  const m = hash.match(/^#\/(?:tools|app|t)\/whatsapp\?(.*)$/);
  if (!m) return null;
  try {
    const name = new URLSearchParams(m[1]).get("chat")?.trim() ?? "";
    return name && name.length <= 200 ? name : null;
  } catch { return null; }
}

/** The public website's chat with the owner (the visitor chat), as the WhatsApp page's chat name. */
export const PUBLIC_OWNER_CHAT = "@owner";

/** A link to the WhatsApp page's Dashboard, #/app/whatsapp?view=dashboard: Telegram's Open in Mana when the watcher
 *  needs the owner (it stopped reading, it got logged out), where Restart and the failed sends are. */
export function requestedDashboard(hash: string): boolean {
  const m = hash.match(/^#\/(?:tools|app|t)\/whatsapp\?(.*)$/);
  if (!m) return false;
  try { return new URLSearchParams(m[1]).get("view") === "dashboard"; } catch { return false; }
}

/** Whose WhatsApp a link to the page means: Mana's own account (&account=mana), else null (the owner's). */
export function requestedAccount(hash: string): "mana" | null {
  const m = hash.match(/^#\/(?:tools|app|t)\/whatsapp\?(.*)$/);
  try { return m && new URLSearchParams(m[1]).get("account") === "mana" ? "mana" : null; } catch { return null; }
}

/** What an address opens inside a pane, by its id: a project or a client in Projects (#/app/office?client=<id>),
 *  somebody in Circles (#/app/circle?person=<id>). */
export function requestedId(hash: string, what: "project" | "client" | "person"): number | null {
  const m = hash.match(what === "person" ? /^#\/(?:tools|app|t)\/circle\?(.*)$/ : /^#\/(?:tools|app|t)\/(?:office|inbox)\?(.*)$/);
  const id = m ? new URLSearchParams(m[1]).get(what) ?? "" : "";
  return /^[1-9]\d{0,14}$/.test(id) ? Number(id) : null;
}

export const clientHref = (id: number): string => `#/app/office?client=${id}`;
export const personHref = (id: number): string => `#/app/circle?person=${id}`;

export function parseToolRoute(hash: string, path = sitePath()): ToolRoute | null {
  if (hash.startsWith("/")) return parseToolRoute("", hash);
  if (requestedNote(hash, path) || (noHash(hash) && NOTES_PATH.test(path))) return { mode: "canvas", fromTools: false, standalone: false };
  // The public website is the demo: its bare address is About, so the
  // homepage keeps a clean URL instead of jumping to #/app/about.
  if (import.meta.env.VITE_DEMO && (hash === "" || hash === "#" || hash === "#/")) return { mode: "about", fromTools: false, standalone: false };
  if (hash === "#/tools") return { mode: "tools", fromTools: false, standalone: false };
  // A query after the tool's name is the tool's own (requestedChat, requestedDashboard, requestedId).
  const match = hash.match(/^#\/(tools|app|t)\/([\w-]+)(?:\?[^#]*)?$/);
  if (!match) return null;
  const mode = (import.meta.env.VITE_DEMO && match[2] === "visitor-chat" ? "whatsapp" : match[2]) as RightPaneMode;
  if (!isPane(mode)) return null;
  return { mode, fromTools: match[1] !== "app", standalone: match[1] === "t" };
}

export function internalToolHref(tool: Pick<ToolInfo, "name" | "type" | "panel">): string | null {
  return tool.type === "view" && tool.panel && isPane(tool.name)
    ? `#/tools/${tool.name}`
    : null;
}

export function paneHref(mode: RightPaneMode): string {
  return mode === "tools" ? "#/tools" : `#/app/${mode}`;
}
