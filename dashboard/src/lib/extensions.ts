// The seam between Mana's Core and the owner's extensions (docs/mana-core.md, "Extensions").
//
// An extension is a folder under the extensions folder (lib/paths.ts `extensions`, MANA_EXTENSIONS_DIR):
//
//   <name>/server/index.ts   default export: defineExtension({...}) from lib/extension-api.ts (optional)
//   <name>/client/index.ts   default export: the screens it adds (client/src/lib/screens.ts) (optional)
//   <name>/tool/tool.json    its tool manifest and schema.sql, loaded like tools/<name> (optional)
//
// The server finds the server entries through src/extensions.gen.ts, which scripts/extensions.mjs writes
// before every typecheck, test and build. Core never imports an extension anywhere else, so a build from a
// checkout without the folder holds none of their code (scripts/extensions.mjs check proves it).
import { EXTENSIONS } from "../extensions.gen";
import type { CoreContext, ExtensionUser, ManaExtension, PublicRouteContext, RouteContext, StartContext } from "./extension-api";
import { NOTIFICATION_KINDS } from "./notification-kinds";
import { NOTIFICATION_GROUPS } from "./notifications";


const loaded: ManaExtension[] = [...EXTENSIONS];

// Notification kinds and mute groups join Core's tables as soon as the extensions load.
for (const e of loaded) {
  Object.assign(NOTIFICATION_KINDS, e.notificationKinds ?? {});
  for (const g of e.notificationGroups ?? []) if (!NOTIFICATION_GROUPS.some((x) => x.id === g.id)) NOTIFICATION_GROUPS.push(g);
}

export const extensionNames = (): string[] => loaded.map((e) => e.name);

/** Hands each extension Core's database and helpers. server.ts calls it once, before any request. */
export function initExtensions(core: CoreContext): void {
  for (const e of loaded) {
    try { e.init?.(core); } catch (err) { console.error(`[extensions] ${e.name} failed to set up:`, err); }
  }
}

/** True when an extension answered the request. */
export async function routeExtensions(ctx: RouteContext): Promise<boolean> {
  for (const e of loaded) if (e.route && (await e.route(ctx))) return true;
  return false;
}

/** True when an extension answered a machine caller before sign-in (its publicRoute). */
export async function routePublicExtensions(ctx: PublicRouteContext): Promise<boolean> {
  for (const e of loaded) if (e.publicRoute && (await e.publicRoute(ctx))) return true;
  return false;
}

export function startExtensions(ctx: StartContext): void {
  for (const e of loaded) {
    try { e.start?.(ctx); } catch (err) { console.error(`[extensions] ${e.name} failed to start:`, err); }
  }
}

export const extensionDevSkips = (): string[] => loaded.flatMap((e) => (e.devSkips ?? []).map((s) => `${s} (${e.name})`));

export function noteSaved(file: string, content: string, user: ExtensionUser): void {
  for (const e of loaded) {
    try { e.onNoteSaved?.(file, content, user); } catch (err) { console.error(`[extensions] ${e.name} on note saved:`, err); }
  }
}
