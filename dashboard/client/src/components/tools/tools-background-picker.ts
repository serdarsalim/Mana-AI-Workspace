// Where the Tools screen's background is chosen: Mana's own picture, the stars, one of its photos or one of yours, or a
// calm colour, one for light and one for dark, and how soft a photo is. A card at the side of the screen, on a phone a sheet from the bottom, with no scrim: each choice is seen as it
// will be, and is saved as it's made. It's open for as long as lib/tools-background says a theme is being chosen for.

import { html, nothing, type TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { StoreController } from "@/store/lit-binding";
import { manaStore } from "@/store/mana-store";
import { deskArea, desktopOn } from "@/lib/desktop";
import { backgroundStore, CAN_USE_OWN_PHOTO, chooseBackground, chooseBlur, pageTheme, previewOf, toolsBackground } from "@/lib/tools-background";
import {
  BACKGROUND_KEYS, GALLERY, photoUrl, photoValue, type Background, type BackgroundTheme, type GalleryPhoto,
} from "@shared/lib/tools-background-model";
import type { MediaItem } from "@/components/notes/notes-media";
import "@/components/ui/sc-icon";
import "./tools-wallpaper.css";
import "./tools-background-picker.css";

const THEMES: ReadonlyArray<readonly [BackgroundTheme, string, string]> = [["light", "sun", "Light"], ["dark", "moon", "Dark"]];

// The same eight for both, each dark enough for the white app names (5 to 1 or more).
const COLORS: Record<BackgroundTheme, ReadonlyArray<readonly [string, string]>> = {
  light: [["Blue", "#45617d"], ["Teal", "#3a6467"], ["Green", "#4f6b55"], ["Sand", "#786c56"], ["Clay", "#87594a"], ["Rose", "#7f5260"], ["Plum", "#645575"], ["Grey", "#525b69"]],
  dark: [["Blue", "#21364b"], ["Teal", "#1b3a3d"], ["Green", "#283b2e"], ["Sand", "#3e382c"], ["Clay", "#482d22"], ["Rose", "#432a33"], ["Plum", "#332a44"], ["Grey", "#272b32"]],
};

const library = () => import("@/components/notes/notes-media");

/** Puts the picker on <body>, where nothing on the screen can clip it. */
export function showBackgroundPicker(): void {
  if (!backgroundStore.getState().choosing || document.querySelector("tools-background-picker")) return;
  document.body.append(document.createElement("tools-background-picker"));
}

@customElement("tools-background-picker")
export class ToolsBackgroundPicker extends TailwindElement {
  @state() private libraryOpen = false;
  @query(".tools-bg") private card!: HTMLDialogElement;
  @query(".tools-bg-library") private libraryEl!: HTMLDialogElement | null;

  constructor() {
    super();
    new StoreController(this, backgroundStore);
    new StoreController(this, manaStore, (s) => s.settings);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("resize", this.place);
    if (CAN_USE_OWN_PHOTO) library().catch(() => undefined); // so "Choose photo" opens at once
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("resize", this.place);
  }

  protected override firstUpdated(): void {
    this.place();
    this.card.showModal();
    this.showChosen();
  }

  private shown: BackgroundTheme | null = null;

  protected override updated(): void {
    const { choosing } = backgroundStore.getState();
    if (!choosing) return this.remove();
    if (this.shown && this.shown !== choosing) this.showChosen();
    this.shown = choosing;
    if (this.libraryOpen && !this.libraryEl?.open) this.libraryEl?.showModal();
  }

  /** The chosen one can be further down the list. */
  private showChosen(): void {
    this.querySelector(".tools-bg-choices [aria-checked='true']")?.scrollIntoView({ block: "nearest" });
  }

  /** In the top right corner of the Tools screen. The phone's sheet has its own place. */
  private place = (): void => {
    const screen = document.querySelector("tools-launcher, .mana-desk")?.getBoundingClientRect();
    if (!screen) return;
    this.card.style.setProperty("--tools-bg-top", `${screen.top + (desktopOn() ? deskArea().y : 0) + 12}px`);
    this.card.style.setProperty("--tools-bg-right", `${window.innerWidth - screen.right + 12}px`);
  };

  private openLibrary = async (): Promise<void> => {
    try { await library(); this.libraryOpen = true; }
    catch { backgroundStore.setState({ error: "The pictures couldn't be loaded. Try again." }); }
  };

  override render() {
    const { choosing, pending, error } = backgroundStore.getState();
    const theme = choosing ?? pageTheme(), now = toolsBackground(theme);
    const blur = now?.kind === "photo" || now?.kind === "picture" ? now.blur : null; // only a photo can be softer
    return html`
      <dialog class="tools-bg" aria-label="Background" @close=${() => backgroundStore.setState({ choosing: null })}
        @click=${(e: Event) => { if (e.target === this.card) this.card.close(); }}>
        <div class="tools-bg-body" tabindex="-1" autofocus>
          <div class="tools-bg-head">
            <h2>Background</h2>
            <button type="button" class="tools-bg-close" aria-label="Close" @click=${() => this.card.close()}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>
          </div>
          <div class="mana-appearance is-inline" role="radiogroup" aria-label="For light or dark">
            ${THEMES.map(([value, icon, label]) => html`
              <button type="button" role="radio" aria-checked=${theme === value} @click=${() => backgroundStore.setState({ choosing: value, error: "" })}>
                <sc-icon name="lucide-${icon}" aria-hidden="true"></sc-icon><span>${label}</span>
              </button>`)}
          </div>
          <div class="tools-bg-choices" role="radiogroup" aria-label="Background">
            ${this.tile(theme, now, "default", "Default", html`<span class="tools-bg-frame is-${theme}"></span>`)}
            ${this.tile(theme, now, "stars", "Stars", html`<span class="tools-bg-frame"><span class="tools-stars is-${theme}"></span></span>`)}
            ${CAN_USE_OWN_PHOTO ? this.ownTile(now, pending[BACKGROUND_KEYS[theme]]) : nothing}
            ${GALLERY.map((group) => html`<h3>${group.name}</h3>${group.photos.map((p) => this.photoTile(theme, now, p))}`)}
            <h3>Colours</h3>
            <div class="tools-bg-colors">
              ${COLORS[theme].map(([name, value]) => html`
                <button type="button" role="radio" class="tools-bg-color" style="background-color:${value}" title=${name} aria-label=${name}
                  aria-checked=${now?.value === value} @click=${() => chooseBackground(theme, value)}><sc-icon name="lucide-check" aria-hidden="true"></sc-icon></button>`)}
            </div>
          </div>
          ${desktopOn() ? nothing /* always sharp there */ : html`<label class="tools-bg-blur">
            <span>Blur</span>
            <input type="range" min="0" max="100" step="5" .value=${String(blur ?? 0)} ?disabled=${blur === null}
              @input=${(e: Event) => chooseBlur(theme, (e.target as HTMLInputElement).value, true)}
              @change=${(e: Event) => chooseBlur(theme, (e.target as HTMLInputElement).value, false)} />
          </label>`}
        </div>
        ${error ? html`<p role="alert" class="tools-bg-error">${error}</p>` : nothing}
      </dialog>
      ${CAN_USE_OWN_PHOTO && this.libraryOpen ? html`
        <dialog class="tools-bg-library" aria-label="Images" @close=${() => { this.libraryOpen = false; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") e.preventDefault(); /* the library has its own steps back */ }}>
          <notes-media-library large .pickLabel=${"Use"} @close=${() => this.libraryEl?.close()}
            @insert=${(e: CustomEvent<MediaItem>) => { chooseBackground(theme, e.detail.url, e.detail.thumb); this.libraryEl?.close(); }}></notes-media-library>
        </dialog>` : nothing}`;
  }

  private tile(theme: BackgroundTheme, now: Background | null, value: string, name: string, frame: TemplateResult, preview?: string) {
    return html`
      <button type="button" role="radio" class="tools-bg-tile" aria-checked=${now?.value === value} @click=${() => chooseBackground(theme, value, preview)}>
        ${frame}<span>${name}</span>
      </button>`;
  }

  private photoTile(theme: BackgroundTheme, now: Background | null, p: GalleryPhoto) {
    const small = photoUrl(p, 240, 160);
    return this.tile(theme, now, photoValue(p), p.name,
      html`<span class="tools-bg-frame" style="background-color:${p.color}"><img src=${small} alt="" loading="lazy" decoding="async" /></span>`, small);
  }

  private ownTile(now: Background | null, pending?: string) {
    const chosen = now?.kind === "picture" ? now : null, preview = chosen && previewOf(chosen.value);
    const saving = !!chosen && pending === chosen.value;
    return html`
      <button type="button" role="radio" class="tools-bg-tile" aria-checked=${!!chosen} aria-haspopup="dialog" @click=${this.openLibrary}>
        <span class="tools-bg-frame">
          ${!chosen ? html`<sc-icon name="lucide-image-plus" aria-hidden="true"></sc-icon>`
          // The file the screen behind has already loaded.
          : chosen.picture && !preview ? html`<picture><source media="(max-width: 767px)" srcset=${chosen.picture.small} /><img src=${chosen.picture.large} alt="" /></picture>`
          : html`<img src=${preview || chosen.value} alt="" />`}
          ${saving ? html`<span class="tools-bg-saving" role="status" aria-label="Saving"><span class="w-5 h-5 rounded-full border-2 border-white border-t-transparent animate-spin"></span></span>` : nothing}
        </span>
        <span>${chosen ? "Change photo" : "Choose photo"}</span>
      </button>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "tools-background-picker": ToolsBackgroundPicker;
  }
}
