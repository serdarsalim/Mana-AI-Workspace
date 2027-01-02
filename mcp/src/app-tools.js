// Mana's chat can drive the whole app, not only the hand-written tools
// (the owner asked to do anything in the app without hand wiring each step).
//
// - app_open moves the screen he's looking at to any tool or note.
// - app_look, app_click, app_type, app_scroll work that screen like he would:
//   see its buttons and fields, press, type, scroll. Nothing per tool.
// - app_api_list reads the cockpit's own routes straight from its source, so
//   every new endpoint shows up here with no wiring. An extension's join them
//   when its file says so (extensionRoutes).
// - app_api_call calls one of them, as the owner, on the cockpit's loopback
//   port, like every other cockpit tool.
//
// Guard rails: owner only (a member's chat never gets these, and a call that
// acts as a member is refused); a short list of paths no agent touches (who
// may sign in, the chat itself, the live feed, voice keys, uploads, the
// LinkedIn connection, Claude's own sign-in, his mail); and deleting, sending or publishing anything needs
// `confirmed: true`, which the description tells the model to set only after
// his yes in chat.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { OWNER } from "./owner.js";
import { manaPaths } from "./paths.js";

const RO = { readOnlyHint: true, openWorldHint: false };

export const appTools = [
  {
    name: "app_open",
    description: "Open a screen in Mana for " + OWNER.firstName + ", in the tab he's looking at: any tool (Quran, Goals, Notes, Finance, Books, Settings, …) by name, or an in-app route like '#/tools/quran' or '#/notes/<slug>'. Use when he asks to open, show or go to something in the app. Unknown names return the list of screens.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["screen"],
      properties: { screen: { type: "string", minLength: 1, description: "A tool name or label ('quran', 'Been to') or a route starting with '#/'." } },
      additionalProperties: false
    }
  },
  {
    name: "app_look",
    description: "See the screen " + OWNER.firstName + " has in front of him in Mana: which screen it is, its headings, an open dialog, the words on it, and every button, link, tab and field with its label, value and state (each with a ref like 'e12'). Use it to do anything on a screen: open a particular book, verse, note, tab or menu, read what he's looking at, find what to press. Then app_click, app_type or app_scroll. Look again after the screen changes; refs last until the next look. `filter` keeps only labels containing those words.",
    annotations: RO,
    inputSchema: { type: "object", properties: { filter: { type: "string", description: "Optional words to narrow the list ('1984', 'play')." } }, additionalProperties: false }
  },
  {
    name: "app_click",
    description: "Press a button, link, tab, card or checkbox on " + OWNER.firstName + "'s screen, by ref from app_look or by its label ('1984', 'Next chapter'). Buttons that delete, send, publish, reply or archive need `confirmed: true`: say what will happen and wait for his yes first.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["target"],
      properties: {
        target: { type: "string", minLength: 1, description: "A ref from app_look ('e12') or the label." },
        confirmed: { type: "boolean", description: "Only after his yes, for a delete, send or publish button." }
      },
      additionalProperties: false
    }
  },
  {
    name: "app_type",
    description: "Type into a field on " + OWNER.firstName + "'s screen (a search box, a title, a note, a dropdown by its option text), by ref from app_look or the field's label. `submit` presses Enter or sends the form. Never a password.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["field", "text"],
      properties: {
        field: { type: "string", minLength: 1, description: "A ref from app_look or the field's label or placeholder." },
        text: { type: "string", description: "What to put in the field (it replaces what's there; in a note editor it's typed at the cursor)." },
        submit: { type: "boolean", description: "Press Enter / send the form afterwards." }
      },
      additionalProperties: false
    }
  },
  {
    name: "app_scroll",
    description: "Scroll " + OWNER.firstName + "'s screen: 'down', 'up', 'top', 'bottom', or to an item by ref or label so it comes into view. Use when what you need isn't in app_look yet.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", required: ["to"], properties: { to: { type: "string", minLength: 1 } }, additionalProperties: false }
  },
  {
    name: "app_api_list",
    description: "Every action Mana's server offers, read from its source: method and path (ANY: the method is in the source), grouped by app (Notes, Quran, Books, Been to, Finance, Circle, Settings, …). Use it when no dedicated tool does what " + OWNER.firstName + " asks, then call the action with app_api_call. Pass `query` to narrow it to an app or path; when 6 or fewer routes match, the answer includes their source code, so you can see which query or body fields they take. 'settings' has the theme and the Tools screen's background (its wallpaper).",
    annotations: RO,
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words to filter by, matched against the app name and the path ('quran', 'notes', 'been-to')." } },
      additionalProperties: false
    }
  },
  {
    name: "app_api_call",
    description: "Call one of Mana's own server actions (from app_api_list) as " + OWNER.firstName + " and return its JSON. Prefer a dedicated tool when one exists. Reads (GET) and ordinary edits run at once. Deleting, sending, replying, publishing or approving anything needs `confirmed: true`: first say in chat exactly what will happen and wait for his yes; never set it on your own.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["method", "path"],
      properties: {
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
        path: { type: "string", pattern: "^/api/", description: "The path with ids filled in and any query string, e.g. '/api/grocery?status=pantry'." },
        body: { type: "object", description: "JSON body for POST, PUT and PATCH." },
        confirmed: { type: "boolean", description: "Only after " + OWNER.firstName + " said yes in chat to this exact delete, send or publish." }
      },
      additionalProperties: false
    }
  }
];

const NAMES = new Set(appTools.map((t) => t.name));
export const isAppTool = (name) => NAMES.has(name);

// Paths no agent calls: who may sign in, the chat and its live feed (an agent
// calling its own chat loops), the voice keys, raw uploads, LinkedIn's and Claude's sign-in.
// And his mail: the mail_ tools say it's data, and a chat that isn't given them can't get at it from here.
const BLOCKED = /^\/api\/(members|chat|live|voice|upload|uploads|publisher\/linkedin|claude-login|mail)(\/|\?|$)/;
// Writes that delete or leave the app need his explicit yes.
const NEEDS_YES = /(^|\/)(publish\w*|unpublish|send\w*|reply|replies|post-now|approve\w*|delete|remove|block|import|reset|purge|wipe|restore)(\/|\?|$)/i;

export function needsConfirmation(method, path) {
  if (method === "GET") return false;
  return method === "DELETE" || NEEDS_YES.test(path.split("?")[0]);
}

export function blockedPath(path) {
  // fetch reads an encoded dot as a dot, so %2e%2e is a step up too, and drops what follows a #.
  return BLOCKED.test(path) || /\.\.|\/\/|[\s\\#]/.test(path) || /\/(\.|%2e)+(\/|\?|$)/i.test(path);
}

// ── The route list, read from the cockpit's source ────────────────────────
// server.ts is one `route()` of `if (req.method === "X" && p === "/api/…")`
// and `p.match(/^\/api\/…$/)` checks.

const ROUTE_RE = /p === "(\/api\/[^"]*)"|p\.match\(\/\^(\\\/api.*?)\$\/[a-z]*\)/g;
const METHOD_RE = /req\.method === "([A-Z]+)"/g;

function readable(re) {
  return re
    .replace(/\((?:[^()]|\([^()]*\))*\)\??/g, (g) => (/\\d|0-9|1-9/.test(g) ? "{id}" : "{name}"))
    .replace(/\\\//g, "/")
    .replace(/\\/g, "");
}

// Grouped by the path's first part (/api/quran/… → quran): the section
// comments in server.ts don't cover every route.
const sectionOf = (path) => path.split("/")[2]?.split("?")[0] || "api";

// Later lines (within 400) that use the variable a regex route was matched into.
function varUses(lines, i) {
  const name = lines[i].match(/const (\w+) = [^;]*p\.match\(/)?.[1];
  if (!name) return [];
  const re = new RegExp(`\\b${name}\\b`);
  const out = [];
  for (let k = i + 1; k < Math.min(lines.length, i + 400); k++) if (re.test(lines[k])) out.push(k);
  return out;
}

export function apiCatalogue(src) {
  const lines = src.split("\n");
  const start = Math.max(0, lines.findIndex((l) => l.startsWith("// ── routes")));
  const routes = [];
  const seen = new Set();
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("p.startsWith(")) continue; // a group's gate, not a route
    const paths = [...line.matchAll(ROUTE_RE)].map((m) => (m[1] ?? readable(m[2])));
    if (!paths.length) continue;
    let methods = [...line.matchAll(METHOD_RE)].map((m) => m[1]);
    // A regex route names a variable (`const fileMatch = p.match(…)`) and checks
    // the method wherever that variable is used later. A hint: the source settles it.
    const uses = varUses(lines, i);
    if (!methods.length) for (const k of uses) methods.push(...[...lines[k].matchAll(METHOD_RE)].map((m) => m[1]));
    for (const path of paths) {
      if (BLOCKED.test(path)) continue;
      for (const method of methods.length ? [...new Set(methods)] : ["ANY"]) {
        const key = `${method} ${path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push({ section: sectionOf(path), method, path, line: i, uses });
      }
    }
  }
  return { routes, lines };
}

// Each route with the lines of its own file, and the name its app goes by.
function routesIn(src, app = "") {
  const { routes, lines } = apiCatalogue(src);
  return routes.map((r) => ({ ...r, lines, app }));
}

/** The routes an extension (extensions/<name>/server/*.ts) opens to the owner's chat: those below a line "// ── routes" in its
 *  file, as in server.ts. A file without that line stays out, since many of theirs are for a machine with a key of its own. */
export function extensionRoutes(dir) {
  const names = (d) => { try { return readdirSync(d).sort(); } catch { return []; } };
  return names(dir).flatMap((ext) => {
    const files = names(join(dir, ext, "server")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    const open = files.map((f) => readFileSync(join(dir, ext, "server", f), "utf8")).filter((src) => /^\/\/ ── routes/m.test(src));
    if (!open.length) return [];
    let app = ext; // or what he calls it, so his own word for it finds it
    try { app = JSON.parse(readFileSync(join(dir, ext, "tool", "tool.json"), "utf8")).label || ext; } catch { /* no manifest */ }
    return open.flatMap((src) => routesIn(src, app));
  });
}

const PATHS = manaPaths();
const SERVER_TS = join(PATHS.dashboard, "src/server.ts");
let cached = null;
function catalogue() {
  cached ??= [...routesIn(readFileSync(process.env.MANA_COCKPIT_SOURCE || SERVER_TS, "utf8")), ...extensionRoutes(PATHS.extensions)];
  return cached;
}

function listRoutes(query) {
  const routes = catalogue();
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? routes.filter((r) => words.every((w) => `${r.section} ${r.path} ${r.app}`.toLowerCase().includes(w))) : routes;
  const bySection = {};
  for (const r of hits) (bySection[r.section] ??= []).push(`${r.method} ${r.path}`);
  const out = { count: hits.length, routes: bySection };
  if (hits.length && hits.length <= 6) {
    const seenLines = new Set();
    out.source = [];
    for (const r of hits) {
      const { lines } = r;
      if (seenLines.has(lines[r.line])) continue;
      seenLines.add(lines[r.line]);
      if (r.uses.length) {
        // The match line, then each place the route's variable is used.
        out.source.push([lines[r.line], ...r.uses.map((k) => lines.slice(k, k + 6).join("\n"))].join("\n…\n").slice(0, 6000));
        continue;
      }
      let end = r.line + 30;
      for (let k = r.line + 1; k < Math.min(lines.length, r.line + 40); k++) {
        const isRoute = ROUTE_RE.test(lines[k]); ROUTE_RE.lastIndex = 0;
        if (isRoute) { end = k; break; }
      }
      out.source.push(lines.slice(r.line, end).join("\n"));
    }
  }
  if (!hits.length) out.hint = "Nothing matched. Call app_api_list with no query for every route.";
  return out;
}

const MAX_RESULT = 20_000;

/** deps: { cockpitFetch(method, path, body) } */
export async function callAppTool(name, args, { cockpitFetch }) {
  if (process.env.MANA_ACT_AS_LOGIN) return { error: "Only " + OWNER.firstName + "'s own chat can drive the app." };

  if (name === "app_open") {
    const want = String(args.screen || "").trim();
    let href = want.startsWith("#/") ? want : null;
    if (!href) {
      const { tools = [] } = await cockpitFetch("GET", "/api/tools");
      const key = want.toLowerCase().replace(/^#?\/?(tools\/)?/, "");
      const tool = tools.find((t) => t.name?.toLowerCase() === key || t.label?.toLowerCase() === key)
        ?? tools.find((t) => t.label?.toLowerCase().includes(key) || t.name?.toLowerCase().includes(key));
      // Screens of the app itself, not tools with a manifest.
      const builtIn = { settings: "#/tools/settings", tools: "#/tools", home: "#/tools", apps: "#/tools" }[key];
      if (!tool && builtIn) {
        await cockpitFetch("POST", "/api/live/open", { href: builtIn });
        return { opened: builtIn };
      }
      if (!tool) return { error: `No screen called "${want}".`, screens: tools.filter((t) => String(t.target || "").startsWith("#/")).map((t) => t.label || t.name) };
      if (!String(tool.target || "").startsWith("#/")) return { error: `${tool.label || tool.name} is a link outside Mana: ${tool.target}` };
      href = tool.target;
    }
    await cockpitFetch("POST", "/api/live/open", { href });
    return { opened: href, note: "Shown in the tab he has in front; a tab in the background stays put." };
  }

  // The screen: the cockpit sends the move to the tab he has in front and
  // waits for its answer (lib/ui-driver.ts in the client).
  const ui = { app_look: "look", app_click: "click", app_type: "type", app_scroll: "scroll" }[name];
  if (ui) {
    const { result } = await cockpitFetch("POST", "/api/live/ui", { action: ui, ...args });
    return result;
  }

  if (name === "app_api_list") return listRoutes(args.query);

  if (name === "app_api_call") {
    const method = String(args.method || "GET").toUpperCase();
    const path = String(args.path || "");
    if (!path.startsWith("/api/") || blockedPath(path)) return { error: `Agents don't call ${path}.` };
    if (needsConfirmation(method, path) && args.confirmed !== true) {
      return { needs_confirmation: true, message: `Tell ${OWNER.firstName} exactly what ${method} ${path} will do and wait for his yes in chat; then call again with confirmed: true.` };
    }
    const result = await cockpitFetch(method, path, method === "GET" || method === "DELETE" ? undefined : (args.body ?? {}));
    const text = typeof result === "string" ? result : JSON.stringify(result);
    if (text.length <= MAX_RESULT) return { ok: true, result };
    return { ok: true, truncated: true, result: text.slice(0, MAX_RESULT), note: "Cut at 20,000 characters; narrow the request (a query string, one id)." };
  }

  return { error: `unknown app tool ${name}` };
}
