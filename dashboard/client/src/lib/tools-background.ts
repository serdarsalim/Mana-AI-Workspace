// The Tools screen's background, on this device: what to show now, and choosing another.
//
// The setting is on the server, a round trip away, so the browser keeps its own copy of it: the screen opens with the
// background it had, never with the default first. A choice shows at once and saves behind it.

import { createStore } from "zustand/vanilla";
import { ApiError } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { desktopOn } from "@/lib/desktop";
import { paneHref } from "@/lib/tool-routes";
import {
  BACKGROUND_KEYS, BACKGROUND_PICTURES_KEY, BLUR_KEYS, backgroundOf, type Background, type BackgroundTheme,
} from "@shared/lib/tools-background-model";

/** The public website shows the one it was built with (the owner's own, copied on every ship) and offers no other: it
 *  has no server to save a choice on. */
export const CAN_CHOOSE_BACKGROUND = !import.meta.env.VITE_DEMO;

type Settings = Record<string, string | undefined>;
const COPY_KEY = "mana.tools_background";
const KEYS = [BACKGROUND_KEYS.light, BACKGROUND_KEYS.dark, BLUR_KEYS.light, BLUR_KEYS.dark, BACKGROUND_PICTURES_KEY];

let copy: Settings | null = null;
try { copy = JSON.parse(localStorage.getItem(COPY_KEY) || "null") as Settings | null; } catch { /* no copy: known once the settings are in */ }

const unread = manaStore.getState().settings; // the empty list the store starts with
const settingsRead = (): boolean => manaStore.getState().settings !== unread;

manaStore.subscribe(({ settings }, before) => {
  if (settings === before.settings) return;
  copy = Object.fromEntries(KEYS.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]));
  try { localStorage.setItem(COPY_KEY, JSON.stringify(copy)); } catch { /* the next visit asks the server */ }
});

export const backgroundStore = createStore<{
  /** The theme a background is being chosen for: the picker is open, and the screen shows that theme's. */
  choosing: BackgroundTheme | null;
  /** Chosen and on its way to the server, by the setting's name. */
  pending: Settings;
  error: string;
}>(() => ({ choosing: null, pending: {}, error: "" }));

export const pageTheme = (): BackgroundTheme => (document.documentElement.dataset["theme"] === "dark" ? "dark" : "light");

/** Opens the picker, over the Tools screen: every choice shows behind it. The screen itself puts it up. */
export function changeBackground(): void {
  backgroundStore.setState({ choosing: pageTheme(), error: "" });
  if (!desktopOn()) location.hash = paneHref("tools"); // on the desktop it's already behind the windows
}

/** The background to show for a theme. Null while nobody knows it yet: a first visit, before the settings are in. */
export function toolsBackground(theme: BackgroundTheme): Background | null {
  const settings: Settings | null = settingsRead() ? manaStore.getState().settings : copy;
  const { pending } = backgroundStore.getState();
  if (!settings && !pending[BACKGROUND_KEYS[theme]]) return null;
  return backgroundOf({ ...settings, ...pending }, theme);
}

/** The chat or another device may have changed it. This asks the server itself: the browser's own copy of its answers
 *  (lib/api-cache), which the settings come from on opening, can be from before the change. */
export async function refreshBackground(): Promise<void> {
  if (!CAN_CHOOSE_BACKGROUND) return;
  const asked = choices;
  const fresh = await fetch("/api/settings", { cache: "no-store" }).then((res) => (res.ok ? res.json() as Promise<Settings> : null)).catch(() => null);
  if (!fresh || !settingsRead() || choices !== asked) return; // no answer, or something was chosen here meanwhile
  manaStore.setState((s) => ({ settings: { ...s.settings, ...Object.fromEntries(KEYS.map((key) => [key, fresh[key] ?? ""])) } }));
}

// The library's small pictures of the ones just chosen: already here, so they stand in until the large ones are.
const previews = new Map<string, string>();
export const previewOf = (value: string): string | undefined => previews.get(value);

let choices = 0;
export function chooseBackground(theme: BackgroundTheme, value: string, preview?: string): void {
  if (preview) previews.set(value, preview);
  choose(BACKGROUND_KEYS[theme], value);
}

/** The blur, 0 to 100. While the slider moves it only shows; where it's let go is saved. */
export function chooseBlur(theme: BackgroundTheme, blur: string, moving: boolean): void {
  if (moving) backgroundStore.setState((s) => ({ pending: { ...s.pending, [BLUR_KEYS[theme]]: blur } }));
  else choose(BLUR_KEYS[theme], blur);
}

function choose(key: string, value: string): void {
  choices++;
  backgroundStore.setState((s) => ({ pending: { ...s.pending, [key]: value }, error: "" }));
  void save(key);
}

// One request per setting at a time. A choice made meanwhile goes after it, and only the last of several.
const saving = new Set<string>();
async function save(key: string): Promise<void> {
  if (saving.has(key)) return;
  saving.add(key);
  const chosen = () => backgroundStore.getState().pending[key];
  try {
    for (let value = chosen(); value !== undefined; value = chosen()) {
      let error = "";
      try { await manaStore.getState().setSetting(key, value); }
      // The server says what's wrong with a picture. Anything else is the line or the server itself.
      catch (e) { error = e instanceof ApiError && e.status === 400 ? e.message : "The background couldn't be saved. Try again."; }
      if (chosen() !== value) continue;
      backgroundStore.setState((s) => {
        const { [key]: _saved, ...pending } = s.pending;
        return { pending, error };
      });
    }
  } finally { saving.delete(key); }
}
