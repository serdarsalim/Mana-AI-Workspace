// The public website: the client built in demo mode (`vite --mode demo`, VITE_DEMO), with no server. An
// extension supplies it in <extension>/client/site.ts (docs/mana-core.md, "Extensions"); Core only calls
// these slots, so a build without it holds none of the website. In the real build VITE_DEMO is unset and
// SITE stays undefined, so none of it ships there either.
import type { TemplateResult } from "lit";
import type { StreamChatArgs, StreamEvent } from "@/api/sse";

export interface Site {
  /** Starts the website (its mock API and data) and mounts the app (main.ts). */
  boot(): Promise<void>;
  /** The tab title when an article closes. */
  title: string;
  /** Mana's first words in the website's empty chat. */
  greeting: string;
  /** Follow the open note in the address bar (an article's own address). */
  showNoteAddress(name: string | null, title?: string): void;
  /** Mana's answer in the website's chat, with no server or model (api/sse.ts). */
  chat(args: StreamChatArgs): AsyncGenerator<StreamEvent>;
  /** A Core screen the website shows differently (Finance and Circles open empty there), or null. */
  screen(mode: string): TemplateResult | null;
  /** The owner's own chat in WhatsApp's list on the website: a visitor writes to the owner there. */
  publicChat?: { name: string; fullName: string; preview: string; avatar: string; render(): TemplateResult };
}

type Module = { default?: Site };
let modules: Record<string, Module> = {};
// Node (tests) has no import.meta.glob; the website never runs there.
try { if (import.meta.env.VITE_DEMO) modules = import.meta.glob<Module>("@extensions/*/client/site.ts", { eager: true }); } catch { /* Node */ }

export const SITE: Site | undefined = Object.values(modules).map((m) => m.default).find(Boolean);
