// The desktop: on a computer every app opens in a window of its own, over the background, with the Dock on the left and a
// bar on top. Phones, tablets, the public website and a tool opened on its own (#/t/…) keep one page at a time.
//
// This file holds what is open (kept on this device, like the chat box: a laptop and a big screen want different places)
// and what the rest of the client may ask: is the desktop on, is this page's window in front, can anybody see it.
// The geometry is lib/window-manager.ts; the drawing is components/desktop.

import { createStore } from "zustand/vanilla";
import { pageAddress, parseToolRoute } from "./tool-routes";
import {
  closeWin, emptyDesk, findWin, frontId, minimizeWin, openWin, parseDesk, placeWin, raise, setHref, setZone, toggleFill,
  type Desk, type Opening, type Rect, type Zone,
} from "./window-manager";

/** "1" or "0"; unset, the desktop is on in the local dev copy and on the public website, and off everywhere else. */
export const DESKTOP_SETTING = "cockpit.desktop";
/** How much the Dock's icons grow under the pointer. */
export const DOCK_GROW_SETTING = "cockpit.dock_grow";
export const DOCK_GROW = [["off", "Off", 1], ["small", "Small", 1.2], ["medium", "Medium", 1.45], ["large", "Large", 1.75]] as const;
export const dockGrow = (settings: Record<string, string> | null) => DOCK_GROW.find(([key]) => key === settings?.[DOCK_GROW_SETTING]) ?? DOCK_GROW[1];
/** Mana's chat is a window like any other, but never a page with an address. */
export const CHAT = "chat";

/** The top bar's height, and the strip on the left the Dock floats in. */
export const BAR_H = 30;
export const DOCK_W = 84;

const WINDOWS_KEY = "mana.desktop.windows";
const ON_KEY = "mana.desktop.on";

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* kept until the page is closed */ } };

// ── Is it on ─────────────────────────────────────────────────────────────────

/** A computer: room for windows and a pointer that can hold a title bar. */
const computer = typeof matchMedia === "function" ? matchMedia("(min-width: 1024px) and (pointer: fine)") : null;
export const canDesktop = (): boolean => !!computer?.matches;
export function onComputerChange(fn: () => void): () => void {
  computer?.addEventListener("change", fn);
  return () => computer?.removeEventListener("change", fn);
}

/** What was chosen. Before the settings and the sign-in are in (a round trip away) it's what this device had last time,
 *  so the page never opens in one layout and jumps to the other. */
export function desktopChosen(settings: Record<string, string> | null, dev: boolean | null): boolean {
  // A visitor's first look is the desktop, not the other layout for a moment and then the desktop.
  if (import.meta.env.VITE_DEMO) return settings?.[DESKTOP_SETTING] !== "0";
  if (!settings || dev === null) return read(ON_KEY) === "1";
  const v = settings[DESKTOP_SETTING];
  const on = v === "1" || (dev && v !== "0");
  if ((read(ON_KEY) === "1") !== on) write(ON_KEY, on ? "1" : "0");
  return on;
}

/** Whether the page is showing the desktop right now. */
export const desktopOn = (): boolean => typeof document !== "undefined" && document.documentElement.hasAttribute("data-desktop");

// ── What is open ─────────────────────────────────────────────────────────────

export const desktopStore = createStore<{
  desk: Desk;
  /** The list of every app is open over the desktop. */
  apps: boolean;
}>(() => ({ desk: typeof localStorage === "undefined" ? emptyDesk() : parseDesk(read(WINDOWS_KEY)), apps: false }));

let saving: ReturnType<typeof setTimeout> | undefined;
const save = (): void => { clearTimeout(saving); saving = undefined; write(WINDOWS_KEY, JSON.stringify(desktopStore.getState().desk)); };
if (typeof window !== "undefined") window.addEventListener("pagehide", () => {
  if (!desktopOn()) return;
  keepAddress(frontPage());
  if (saving) save();
});

export function setDesk(desk: Desk): void {
  if (desk === desktopStore.getState().desk) return;
  desktopStore.setState({ desk });
  clearTimeout(saving);
  saving = setTimeout(save, 300);
}
const edit = (fn: (d: Desk) => Desk): void => setDesk(fn(desktopStore.getState().desk));

/** The Mac app's window buttons lie over the top of the page: the height of the strip it asks for (mac/Mana.swift), else 0. */
let macStrip: number | null = null;
export function topStrip(): number {
  if (macStrip !== null) return macStrip;
  const probe = document.createElement("div");
  probe.className = "mana-sidebar";
  probe.style.cssText = "position:absolute;visibility:hidden";
  document.body.append(probe);
  macStrip = Math.round(parseFloat(getComputedStyle(probe).paddingTop) || 0);
  probe.remove();
  return macStrip;
}

/** Where windows go: right of the Dock, under the top bar. */
export function deskArea(): Rect {
  const top = topStrip() + BAR_H;
  return { x: DOCK_W, y: top, w: Math.max(400, innerWidth - DOCK_W), h: Math.max(300, innerHeight - top) };
}

/** Projects and the agents' inbox are one page, so they share a window. */
export const windowOf = (mode: string): string => (mode === "inbox" ? "office" : mode);

// How each app's window opens the first time. After that it opens where he left it.
const OPENINGS: Record<string, Opening> = {
  goals: { size: { w: 1080, h: 780 }, min: { w: 660, h: 360 } },
  canvas: { size: { w: 1180, h: 780 } },
  office: { size: { w: 1180, h: 800 } },
  publisher: { size: { w: 1200, h: 800 } },
  whatsapp: { size: { w: 1160, h: 800 }, min: { w: 740, h: 400 } },
  quran: { size: { w: 1060, h: 820 } },
  books: { size: { w: 1120, h: 820 } },
  lapbook: { size: { w: 980, h: 760 } },
  newsroom: { size: { w: 1280, h: 840 }, min: { w: 520, h: 360 } },
  "been-to": { size: { w: 1160, h: 760 } },
  finance: { size: { w: 1120, h: 780 } },
  grocery: { size: { w: 760, h: 760 } },
  circle: { size: { w: 1100, h: 760 } },
  learn: { size: { w: 980, h: 760 }, min: { w: 660, h: 360 } },
  members: { size: { w: 860, h: 640 } },
  settings: { size: { w: 960, h: 720 } },
  notify: { size: { w: 480, h: 680 }, corner: "ne" },
  [CHAT]: { size: { w: 440, h: 680 }, corner: "se" },
};
const OPENING: Opening = { size: { w: 1060, h: 760 } };
const aside = new Set(Object.keys(OPENINGS).filter((id) => OPENINGS[id]!.corner));
export const openingOf = (id: string): Opening => ({ aside, ...(OPENINGS[id] ?? OPENING) });

export const openApp = (id: string, href: string | null = null): void => edit((d) => openWin(d, id, deskArea(), openingOf(id), href));
export const focusApp = (id: string): void => edit((d) => raise(d, id));
export const closeApp = (id: string): void => edit((d) => closeWin(d, id));
export const minimizeApp = (id: string): void => edit((d) => minimizeWin(d, id));
export const fillApp = (id: string): void => edit((d) => toggleFill(d, id));
export const snapApp = (id: string, zone: Zone | null): void => edit((d) => setZone(d, id, zone));
export const placeApp = (id: string, rect: Rect): void => edit((d) => placeWin(d, id, rect, deskArea()));
export const setAppHref = (id: string, href: string): void => edit((d) => setHref(d, id, href));
/** Remember the address a page is on, if the address bar is still the page's. Pages change it without a word to anybody
 *  (a project opened, a person), so it's read at the moment the page is left. */
export function keepAddress(id: string | null, address = pageAddress()): void {
  const mode = parseToolRoute(address)?.mode;
  if (id && mode && windowOf(mode) === id) setAppHref(id, address);
}
export const showApps = (apps: boolean): void => { if (desktopStore.getState().apps !== apps) desktopStore.setState({ apps }); };

export const isOpen = (id: string): boolean => !!findWin(desktopStore.getState().desk, id);
export const frontWindow = (): string | null => frontId(desktopStore.getState().desk);
/** The page in front, which the address and the chat go by: the front window, the chat aside. Null on a bare desktop. */
export function frontPage(desk: Desk = desktopStore.getState().desk): string | null {
  for (let i = desk.stack.length - 1; i >= 0; i--) {
    const id = desk.stack[i]!;
    if (id !== CHAT && !findWin(desk, id)?.min) return id;
  }
  return null;
}

// ── What a page asks ─────────────────────────────────────────────────────────

const windowAround = (el: Element): HTMLElement | null => el.closest<HTMLElement>("[data-pane]");

/** May this page act on keys pressed anywhere (turn a page on an arrow key)? On the desktop only the front window may,
 *  and not while the app list is open over it. Without the desktop there is one page, so always. */
export function hearsKeys(el: Element): boolean {
  const around = desktopOn() ? windowAround(el) : null;
  return !around || (around.dataset["pane"] === frontWindow() && !desktopStore.getState().apps);
}

/** Is this the page he's on? The chat in front doesn't change that: it's about the page behind it. */
export function onFrontPage(el: Element): boolean {
  const around = desktopOn() ? windowAround(el) : null;
  return !around || around.dataset["pane"] === frontPage();
}

/** Tells a page when it comes to the front and when it leaves it. Returns what stops it. */
export function watchFront(el: Element, fn: (front: boolean) => void): () => void {
  let was = onFrontPage(el);
  return desktopStore.subscribe(() => {
    const now = onFrontPage(el);
    if (now !== was) { was = now; fn(now); }
  });
}

/** The address this page opens on. A window restored behind another must not read the address bar: that is the front one's. */
export function pageHash(el: Element): string {
  const id = desktopOn() ? windowAround(el)?.dataset["pane"] : undefined;
  if (!id || id === frontPage()) return pageAddress();
  return findWin(desktopStore.getState().desk, id)?.href ?? "";
}

/** Can anybody see this page: not minimized, not wholly behind another window. */
export const isSeen = (el: Element): boolean => !el.closest("[data-resting]");

/** How wide the page is: its window's inside, or the browser window's. */
export const pageWidth = (el: Element): number => windowAround(el)?.clientWidth || innerWidth;
