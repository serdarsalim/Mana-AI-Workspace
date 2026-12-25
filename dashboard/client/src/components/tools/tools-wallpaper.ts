// A chosen background behind the apps: a colour, the stars, or a photo over its average colour. Mana's own picture isn't
// drawn here, it's in styles/main.css. A photo fades in once it has loaded; until then its colour is there, or, for one
// just picked, the small copy the picker already showed. Never the background from before.

import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { previewOf } from "@/lib/tools-background";
import {
  SHADE_BANDS, SHADE_COLUMNS, SHADE_ROWS, photoUrl, shadeOf, type Background, type GalleryPhoto, type Rgb,
} from "@shared/lib/tools-background-model";
import "./tools-wallpaper.css";

interface Files {
  large: string;
  small: string;
  /** The large one again, for windows with more dots than it has. */
  dense?: string;
  /** Nobody has darkened it for the white app names yet. The server has done that for the pictures in Mana's uploads. */
  bright?: boolean;
  /** Which part stays in view when the window has another shape. */
  at?: string;
}

// The photos on screen last, one for each theme, as elements that outlive the page: coming back to Tools shows the
// photo at once instead of loading it again.
const kept = new Map<string, HTMLElement>();
function photo({ large, small, dense, bright, at }: Files): HTMLElement {
  const have = kept.get(large);
  if (have) return have;
  const box = document.createElement("div"), picture = document.createElement("picture"), phone = document.createElement("source"), img = document.createElement("img");
  box.className = "tools-wallpaper-photo";
  phone.media = "(max-width: 767px)";
  phone.srcset = small;
  img.alt = "";
  img.decoding = "sync";
  if (bright) img.crossOrigin = "anonymous"; // or the page may not look at its colours
  const asked = performance.now();
  img.addEventListener("load", () => {
    // Out of the browser's own store it's there at once, and a fade would only hold it back.
    if (performance.now() - asked < 200) box.style.transition = "none";
    void img.decode().catch(() => undefined).then(() => {
      if (bright) box.style.setProperty("--shade", shade(img));
      box.classList.add("is-loaded");
    });
  });
  // The line dropped: its colour stays, and it's asked for again when the screen is next drawn, not over and over.
  img.addEventListener("error", () => setTimeout(() => { if (kept.get(large) === box) kept.delete(large); }, 10_000));
  picture.append(phone, img);
  box.append(picture);
  if (at) img.style.objectPosition = at;
  if (dense) { img.sizes = "100vw"; img.srcset = `${large} 1920w, ${dense} 2560w`; }
  img.src = large;
  kept.set(large, box);
  if (kept.size > 2) kept.delete(kept.keys().next().value!);
  return box;
}

/** The black over a photo, as a gradient from top to bottom: the same amounts the server puts into an uploaded one. */
function shade(img: HTMLImageElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = SHADE_COLUMNS;
  canvas.height = SHADE_ROWS;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen) return "none";
  pen.imageSmoothingQuality = "high";
  pen.drawImage(img, 0, 0, SHADE_COLUMNS, SHADE_ROWS);
  const { data } = pen.getImageData(0, 0, SHADE_COLUMNS, SHADE_ROWS);
  const cells = Array.from({ length: SHADE_COLUMNS * SHADE_ROWS }, (_, i): Rgb => [data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!]);
  const stops = shadeOf(cells).map((dim, i) => `rgb(0 0 0 / ${dim.toFixed(2)}) ${((i + 0.5) / SHADE_BANDS * 100).toFixed(1)}%`);
  return `linear-gradient(${stops.join(", ")})`;
}

const SIDE = { left: 25, right: 75 };
// Whole on a computer, so it's cut once, by the window, and around what the photo is of.
const filesOf = (p: GalleryPhoto): Files => ({
  large: photoUrl(p, 1920), small: photoUrl(p, 1080, 1800), dense: photoUrl(p, 2560), bright: true, at: `${p.upright ? SIDE[p.upright] : 50}% ${p.y ?? 50}%`,
});

@customElement("tools-wallpaper")
export class ToolsWallpaper extends TailwindElement {
  @property({ attribute: false }) background: Background | null = null;
  /** On the desktop nothing is written on it, so it's as sharp as the photo. The blur is there to read app names over. */
  @property({ type: Boolean }) sharp = false;

  override willUpdate(): void {
    const bg = this.background, blur = !this.sharp && (bg?.kind === "photo" || bg?.kind === "picture") ? bg.blur : 0;
    this.style.backgroundColor = bg?.kind === "color" ? bg.shown : bg?.kind === "photo" ? bg.photo.color : (bg?.kind === "picture" && bg.picture?.color) || "";
    this.style.setProperty("--blur", String(blur));
    this.toggleAttribute("blurred", blur > 0);
  }

  override render() {
    const bg = this.background;
    if (bg?.kind === "stars") return html`<div class="tools-stars is-${bg.theme}"></div>`;
    if (bg?.kind !== "picture" && bg?.kind !== "photo") return nothing;
    const small = previewOf(bg.value);
    const files = bg.kind === "photo" ? filesOf(bg.photo) : bg.picture ?? (small ? null : { large: bg.value, small: bg.value });
    return html`
      ${small ? html`<img class="tools-wallpaper-small" src=${small} alt="" decoding="sync" />` : nothing}
      ${files ? photo(files) : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "tools-wallpaper": ToolsWallpaper;
  }
}
