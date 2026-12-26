// Screens the owner's extensions add to Mana (docs/mana-core.md, "Extensions").
//
// Each extension may have <extension>/client/index.ts whose default export is a list of screens. Vite finds
// them through the @extensions alias (vite.config.ts: MANA_EXTENSIONS_DIR, else extensions/ under the code
// root), so a build without the folder holds none of their code. Core's own screens stay in mana-app.ts;
// every table there asks this list for a key it doesn't know.
import type { TemplateResult } from "lit";
import type { LearnLook } from "@/components/learn/look";

export type { TemplateResult };

export interface ExtensionScreen {
  /** Its route and pane key: #/tools/<key>. */
  key: string;
  label: string;
  /** A registered lucide icon name. */
  icon: string;
  ownerOnly?: boolean;
  /** Its place in the sidebar: before this screen's key (the end when missing). */
  before?: string;
  /** Sidebar group, which sets its hue rule: personal, studio or workspace. */
  group: "personal" | "studio" | "workspace";
  /** Its sidebar hue (a CSS colour). */
  hue: string;
  /** Its app art in public/tool-icons: svg (Twemoji) or webp. */
  art?: "svg" | "webp";
  /** Its tile colour in Tools when it has no art. */
  tile?: string;
  /** Hidden on the public website. */
  privateOnly?: boolean;
  /** Fills the pane edge to edge, with no card width cap (the office's room). */
  fullWidth?: boolean;
  /** Hides Mana's owl while it's open: a screen that is its own world (the office). */
  hideCompanion?: boolean;
  /** What the owner may call it in chat to open it (companion/fast-lane.ts). */
  spokenNames?: string[];
  /** What the background warm-up pulls down for it (lib/prefetch.ts). */
  warm?: ExtensionWarmer;
  /** The pane: lazily imports its component and renders it. */
  render(): TemplateResult;
}

/** A screen's background warm-up: its lazy code, the reads it makes on mount, and anything heavier for last. */
export interface ExtensionWarmer {
  code?: () => Promise<unknown>;
  reads: () => string[] | Promise<string[]>;
  /** Files to pull into the browser's cache. */
  files?: () => string[];
  /** Runs after every tab has warmed, one at a time; stops early once this screen opens (active() is its key). */
  last?: (host: { active(): string | null }) => Promise<void>;
}

/** Extra app art for tools an extension owns but doesn't show as a screen (link tools). */
export interface ExtensionArt { [tool: string]: "svg" | "webp" }

type Module = { default?: ExtensionScreen[]; art?: ExtensionArt; learnLook?: () => Promise<LearnLook> };
// Vite turns the glob into the extensions' modules at build time. Tests run this file in Node, which has no
// import.meta.glob: there it throws, and no extension adds a screen.
let modules: Record<string, Module> = {};
try { modules = import.meta.glob<Module>("@extensions/*/client/index.ts", { eager: true }); } catch { /* Node */ }

const shown = (s: ExtensionScreen) => !(import.meta.env.VITE_DEMO && s.privateOnly);
export const EXTENSION_SCREENS: readonly ExtensionScreen[] = Object.values(modules).flatMap((m) => m.default ?? []).filter(shown);
export const EXTENSION_ART: Readonly<ExtensionArt> = Object.assign({}, ...Object.values(modules).map((m) => m.art ?? {}), ...EXTENSION_SCREENS.map((s) => (s.art ? { [s.key]: s.art } : {})));

export const extensionScreen = (key: string): ExtensionScreen | undefined => EXTENSION_SCREENS.find((s) => s.key === key);

/** The pictures of Learn's paths, when an extension brings them (components/learn/look.ts). */
export const LEARN_LOOK: (() => Promise<LearnLook>) | undefined = Object.values(modules).find((m) => m.learnLook)?.learnLook;
