// App art for tools: Microsoft's Fluent Emoji 3D (MIT, licence beside the
// files in public/tool-icons), shrunk to 144px WebP; quran.webp is the Quran
// emblem the owner supplied; lapbook.webp is the Lap Book's own waving sun (its
// first card, shrunk); canvas.svg and the like are Twemoji (CC-BY 4.0). Extensions name their own art
// (lib/screens.ts). The
// Tools page shows it on white tiles, the sidebar bare. A tool without art
// keeps its line icon.
import { EXTENSION_ART } from "./screens";

const APP_ICONS = new Set(["quran", "canvas", "goals", "circle", "finance", "notify", "grocery", "learn", "office", "publisher", "been-to", "members", "inbox", "settings", "books", "lapbook"]);

/** Art from Twemoji, kept as SVG. */
const TWEMOJI = new Set(["canvas", "books"]);

/** The art's URL for a tool, or null when it has none. */
export function appIconSrc(tool: string): string | null {
  const ext = EXTENSION_ART[tool];
  if (ext) return `${import.meta.env.BASE_URL}tool-icons/${tool}.${ext}`;
  return APP_ICONS.has(tool) ? `${import.meta.env.BASE_URL}tool-icons/${tool}.${TWEMOJI.has(tool) ? "svg" : "webp"}` : null;
}
