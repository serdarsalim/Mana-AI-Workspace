// General settings pane. Name · Profile picture · Chat (model & effort) · WhatsApp (model & effort, owner only) ·
// Microphone · Shortcuts.

import { html, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { StoreController } from "@/store/lit-binding";
import { api } from "@/api/client";
import { captureMic, type MicCapture } from "@/lib/audio-session";
import { companionEffort, type CompanionEffort } from "@/lib/model-ids";
import { runningChatModel } from "@/lib/ai-providers";
import { DEFAULT_OPEN_SHORTCUT, DEFAULT_SHORTCUT, OPEN_SHORTCUT_SETTING, SHORTCUT_SETTING, parseShortcut, shortcutLabel } from "@/components/companion/dictation";
import { getPreferredMicId, setPreferredMicId } from "@/components/companion/recorder";
import { isOwlHidden, setOwlHidden } from "@/components/companion/owl-visibility";
import "@/components/ui/sc-toggle";
import "./settings-claude-login";
import "./settings-site-assistant";
import "./settings-whatsapp-claude";
import { modelEffortPickers, settingsRow } from "./model-effort";
import { MODE_KEY, type ThemeMode } from "@/theme";
import { CAN_CHOOSE_BACKGROUND, changeBackground } from "@/lib/tools-background";
import { DESKTOP_SETTING, DOCK_GROW, DOCK_GROW_SETTING, canDesktop, desktopOn, dockGrow } from "@/lib/desktop";
import { PICKED_TEXT } from "@/components/ui/picked-text";

// The same three choices as the sidebar's account menu. Here too because the
// phone has no account menu: its bottom bar is Tools and Chat.
const APPEARANCE: Array<[ThemeMode, string, string]> = [["auto", "sunrise", "Auto"], ["light", "sun", "Light"], ["dark", "moon", "Dark"]];

// The "Show the owl" row is off: the owner stopped using the owl (2026-11-30) but
// may want it back. The owl itself, its per-device hidden state and its
// shortcuts are untouched; set this to true to bring the row back.
const SHOW_OWL_ROW = false;

// The key part of a recorded shortcut, in the form the companion's
// parseShortcut reads back: the physical letter or digit (⌥D types ∂ on a
// Mac), an F-key, or another printable character. Null for a modifier on its
// own and for keys it couldn't match.
function shortcutKey(e: KeyboardEvent): string | null {
  if (e.code.startsWith("Key")) return e.code.slice(3);
  if (e.code.startsWith("Digit")) return e.code.slice(5);
  if (/^F\d{1,2}$/.test(e.key)) return e.key;
  return e.key.length === 1 && e.key !== "+" && e.key.trim() ? e.key : null;
}

// Compress a user-picked image down to a max 256x256 square (retina-safe
// for the ~24px avatar) and encode as WebP. Falls back to JPEG if the
// browser refuses WebP (rare in 2026; older WebKit). Always returns a
// data: URL the upload endpoint already accepts.
async function compressProfilePicture(file: File): Promise<string> {
  const MAX_SIDE = 256;
  const QUALITY = 0.85;
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("could not decode image"));
      i.src = objectUrl;
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      // Canvas unavailable — fall through to raw upload.
      return await readFileAsDataUrl(file);
    }
    ctx.drawImage(img, 0, 0, w, h);
    const webp = canvas.toDataURL("image/webp", QUALITY);
    // Some older browsers silently return PNG when WebP is unsupported;
    // detect via prefix and fall back to JPEG which is universally accepted.
    if (webp.startsWith("data:image/webp")) return webp;
    return canvas.toDataURL("image/jpeg", QUALITY);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

@customElement("settings-general")
export class SettingsGeneral extends TailwindElement {
  private settingsCtl = new StoreController(this, manaStore, (s) => s.settings);

  @state() private myLogin = "";
  @state() private myRole: "owner" | "member" | "" = "";
  @state() private myName = ""; // server's current displayName, used as placeholder
  /** The shortcut setting being recorded, if any. */
  @state() private recordingShortcut: string | null = null;
  @state() private shortcutPrompt = "Press keys";
  @state() private mics: MediaDeviceInfo[] = [];
  @state() private selectedMicId = getPreferredMicId();
  @state() private micNote = "";
  @state() private micLoading = false;
  @query('select[aria-label="Microphone"]') private micSelect?: HTMLSelectElement;
  private micLoad = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    if (Object.keys(manaStore.getState().settings).length === 0) {
      void manaStore.getState().loadSettings();
    }
    void this.loadMics();
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((me: { login: string; role: "owner" | "member"; displayName?: string } | null) => {
        if (me?.login) {
          this.myLogin = me.login;
          this.myRole = me.role;
          this.myName = me.displayName || "";
        }
      })
      .catch(() => undefined);
  }

  protected override updated(): void {
    if (this.micSelect) {
      this.micSelect.value = this.mics.some(m => m.deviceId === this.selectedMicId) ? this.selectedMicId : "";
    }
  }

  // Per-user namespaced key — so uploading a profile pic on your account
  // doesn't show on your spouse's account. Same pattern as memory toggles.
  private profilePicKey(): string {
    return this.myLogin ? `user:${this.myLogin}:profile_pic_url` : "cockpit.profile_pic_url";
  }
  private displayNameKey(): string {
    return this.myLogin ? `user:${this.myLogin}:display_name` : "cockpit.display_name";
  }
  private get currentDisplayName(): string {
    return this.settings[this.displayNameKey()] || "";
  }
  private async setDisplayName(next: string): Promise<void> {
    await manaStore.getState().setSetting(this.displayNameKey(), next.trim());
  }

  private get settings(): Record<string, string> {
    return this.settingsCtl.state.settings;
  }
  // The model a chat turn runs on: the saved one, or the server's pick when that one's provider is off.
  private get currentMentorModel(): string {
    return runningChatModel(this.settings["cockpit.mentor_model"]);
  }
  private async setMentorModel(next: string): Promise<void> {
    await manaStore.getState().setSetting("cockpit.mentor_model", next);
  }
  private get currentMentorEffort(): CompanionEffort {
    return companionEffort(this.settings["cockpit.mentor_effort"]);
  }
  private async setMentorEffort(next: string): Promise<void> {
    await manaStore.getState().setSetting("cockpit.mentor_effort", next);
  }
  private async loadMics(fromClick = false): Promise<void> {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices || !md.getUserMedia) {
      this.micNote = "Microphone access is unavailable in this browser window.";
      return;
    }
    if (this.micLoading) return;
    const load = ++this.micLoad;
    this.micLoading = fromClick;
    let mic: MicCapture | undefined;
    try {
      if (fromClick) {
        this.micNote = "";
        if (!this.mics.length) mic = await captureMic(() => md.getUserMedia({ audio: true }));
      }
      // Some browsers only reveal device details while a capture is live.
      const devices = await md.enumerateDevices();
      if (load === this.micLoad) {
        this.mics = devices.filter(d => d.kind === "audioinput" && d.deviceId);
        if (mic && !this.mics.length) this.micNote = "This browser only exposes its default microphone.";
      }
    } catch (error) {
      if (!fromClick) return;
      console.warn("[settings] Couldn't list microphones", error);
      switch ((error as Error).name) {
        case "NotAllowedError":
        case "SecurityError":
          this.micNote = "Allow microphone access for Mana in your browser settings.";
          break;
        case "NotFoundError":
          this.micNote = "No microphone found. Connect one and try again.";
          break;
        case "InvalidStateError":
          this.micNote = "Open Mana in an active browser tab and try again.";
          break;
        default:
          this.micNote = "Couldn't open the microphone. Try again.";
      }
    } finally {
      mic?.close();
      if (fromClick) this.micLoading = false;
    }
  }
  private setMic(id: string): void {
    this.selectedMicId = id;
    setPreferredMicId(id);
  }
  // A shortcut the companion runs: the stored one if it parses, else the default.
  private shortcutValue(setting: string, fallback: string): string {
    const stored = this.settings[setting];
    return stored && parseShortcut(stored) ? stored : fallback;
  }
  // Recording: the next key pressed with ⌘, ⌃ or ⌥ becomes the shortcut. The
  // event stops here, so the companion doesn't act on it while he sets it.
  private onShortcutKey(e: KeyboardEvent, setting: string): void {
    if (e.key === "Tab") return;
    e.preventDefault();
    e.stopPropagation();
    const field = e.currentTarget as HTMLInputElement;
    if (e.key === "Escape") return field.blur();
    const key = shortcutKey(e);
    if (!key) return;
    if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      this.shortcutPrompt = "Add ⌘, ⌃ or ⌥";
      return;
    }
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta"].filter(Boolean);
    void manaStore.getState().setSetting(setting, [...mods, key].join("+"));
    field.blur();
  }
  // The field shows the shortcut; focus it and press the new keys. Reset goes back to the default.
  private renderShortcut(label: string, setting: string, fallback: string) {
    const current = this.shortcutValue(setting, fallback);
    const isDefault = shortcutLabel(current) === shortcutLabel(fallback);
    return html`
      <div class="flex items-center gap-3">
        <button
          type="button"
          class="text-sm text-muted hover:text-ink ${isDefault ? "invisible" : ""}"
          ?disabled=${isDefault}
          @click=${() => void manaStore.getState().setSetting(setting, fallback)}
        >Reset</button>
        <input
          type="text"
          readonly
          aria-label=${label}
          class="bg-surface border border-line rounded px-3 py-1.5 text-sm text-ink caret-transparent cursor-pointer focus:outline-none focus:border-accent min-w-[200px]"
          .value=${this.recordingShortcut === setting ? "" : shortcutLabel(current)}
          placeholder=${this.shortcutPrompt}
          @focus=${() => {
            this.recordingShortcut = setting;
            this.shortcutPrompt = "Press keys";
          }}
          @blur=${() => {
            this.recordingShortcut = null;
          }}
          @keydown=${(e: KeyboardEvent) => this.onShortcutKey(e, setting)}
        />
      </div>
    `;
  }

  // ── Demo-only controls (VITE_DEMO builds) ─────────────────────────────────
  private get chatHidden(): boolean {
    return this.settings["cockpit.chat_hidden"] === "1";
  }
  private async setChatHidden(hidden: boolean): Promise<void> {
    await manaStore.getState().setSetting("cockpit.chat_hidden", hidden ? "1" : "0");
  }
  // Wipe the demo's localStorage namespace and reload. The seed re-runs on boot
  // (its version flag lived under mana.demo.*), so the sample cockpit comes back
  // clean — goals, letters, finances, lists, and settings all restored.
  private resetDemo(): void {
    if (!window.confirm("Reset the demo? This clears your changes and restores the sample data.")) return;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith("mana.demo.")) localStorage.removeItem(k);
    }
    location.reload();
  }

  private get currentProfilePic(): string {
    // Per-user key first; legacy global key only as fallback for owner
    // (so existing owner uploads survive the migration without leaking
    // to members).
    const perUser = this.settings[this.profilePicKey()];
    const legacy = this.myRole === "owner" ? this.settings["cockpit.profile_pic_url"] : "";
    return perUser || legacy || "";
  }
  private async onProfilePicFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) return;
    // Compress in-browser before upload. A phone photo is 3-5MB raw; the
    // badge displays at 24px. Resize to 256x256 (retina-safe for 2x DPR)
    // and re-encode WebP @0.85 — typical result is 8-15KB instead of 3MB.
    const dataUrl = await compressProfilePicture(file);
    const { url } = await api.uploads.upload(dataUrl, false);
    await manaStore.getState().setSetting(this.profilePicKey(), url);
    input.value = "";
  }
  private async clearProfilePic(): Promise<void> {
    await manaStore.getState().setSetting(this.profilePicKey(), "");
    // Also clear the legacy global key so it doesn't reappear via fallback.
    if (this.settings["cockpit.profile_pic_url"]) {
      await manaStore.getState().setSetting("cockpit.profile_pic_url", "");
    }
  }

  private renderRow(
    title: string,
    desc: string,
    control: ReturnType<typeof html>,
  ) {
    return settingsRow(title, desc, control);
  }

  private themeMode(): ThemeMode {
    const v = this.settingsCtl.state.settings[MODE_KEY] ?? localStorage.getItem(MODE_KEY);
    return v === "light" || v === "dark" ? v : "auto";
  }

  // The shell (mana-app) re-applies the theme whenever settings change.
  private setThemeMode(mode: ThemeMode): void {
    try { localStorage.setItem(MODE_KEY, mode); } catch { /* private mode */ }
    void manaStore.getState().setSetting(MODE_KEY, mode);
  }

  private renderAppearance() {
    const current = this.themeMode();
    return html`<div class="mana-appearance is-inline" role="radiogroup" aria-label="Appearance">
      ${APPEARANCE.map(([mode, icon, label]) => html`
        <button type="button" role="radio" aria-checked=${current === mode} aria-label=${label} @click=${() => this.setThemeMode(mode)}>
          <sc-icon name="lucide-${icon}"></sc-icon><span>${label}</span>
        </button>`)}
    </div>`;
  }

  override render() {
    return html`
      <div class="max-w-3xl">
        ${this.renderRow(
          "Appearance",
          "Auto switches between light and dark through the day.",
          this.renderAppearance(),
        )}
        ${canDesktop() ? this.renderRow(
          "Desktop",
          "On a computer, each app opens in its own window, with a Dock on the left.",
          html`<sc-toggle label="Desktop" .checked=${desktopOn()}
            @sc-change=${(e: CustomEvent<{ checked: boolean }>) => void manaStore.getState().setSetting(DESKTOP_SETTING, e.detail.checked ? "1" : "0")}></sc-toggle>`,
        ) : nothing}
        ${desktopOn() ? this.renderRow(
          "Dock magnification",
          "How much an icon grows under the pointer.",
          html`<div class="mana-appearance is-inline is-words" role="radiogroup" aria-label="Dock magnification">
            ${DOCK_GROW.map(([key, label]) => html`<button type="button" role="radio" aria-checked=${dockGrow(manaStore.getState().settings)[0] === key}
              @click=${() => void manaStore.getState().setSetting(DOCK_GROW_SETTING, key)}>${label}</button>`)}</div>`
        ) : nothing}
        ${CAN_CHOOSE_BACKGROUND ? this.renderRow(
          "Background",
          "The picture or colour behind your apps, one for light and one for dark.",
          html`<button type="button" class="inline-flex items-center px-3 py-1.5 rounded border border-line text-sm text-ink cursor-pointer hover:bg-hover" @click=${changeBackground}>Change</button>`,
        ) : nothing}
        ${this.renderRow(
          "Name",
          "What Mana calls you. Shows in the sidebar.",
          html`
            <input
              type="text"
              class="bg-surface border border-line rounded px-3 py-1.5 text-sm text-ink focus:outline-none focus:border-accent min-w-[200px]"
              .value=${this.currentDisplayName}
              placeholder=${this.myName || "Your name"}
              @change=${(e: Event) =>
                void this.setDisplayName((e.target as HTMLInputElement).value)}
            />
          `,
        )}
        ${this.renderRow(
          "Profile picture",
          "Shows next to your name in the sidebar. Upload a photo to replace the default.",
          html`
            <div class="flex items-center gap-3">
              ${this.currentProfilePic
                ? html`<img
                    src=${this.currentProfilePic}
                    alt="Profile"
                    class="w-10 h-10 rounded-full object-cover border border-line"
                  />`
                : html`<span class="w-10 h-10 rounded-full bg-hover grid place-items-center text-muted text-xs">none</span>`}
              <label
                class="inline-flex items-center px-3 py-1.5 rounded border border-line text-sm text-ink cursor-pointer hover:bg-hover"
              >
                Upload
                <input
                  type="file"
                  accept="image/*"
                  class="hidden"
                  @change=${(e: Event) => void this.onProfilePicFile(e)}
                />
              </label>
              ${this.currentProfilePic
                ? html`<button
                    type="button"
                    class="text-sm text-muted hover:text-ink"
                    @click=${() => void this.clearProfilePic()}
                  >Clear</button>`
                : nothing}
            </div>
          `,
        )}
        ${this.renderRow(
          "Chat",
          "Model and reasoning effort for the bottom-right chat panel.",
          modelEffortPickers({
            modelLabel: "Chat model",
            effortLabel: "Reasoning effort",
            model: this.currentMentorModel,
            effort: this.currentMentorEffort,
            onModel: (id) => void this.setMentorModel(id),
            onEffort: (effort) => void this.setMentorEffort(effort),
          }),
        )}
        ${!import.meta.env.VITE_DEMO && this.myRole !== "member"
          ? html`<settings-whatsapp-claude .owner=${this.myRole === "owner"}></settings-whatsapp-claude>`
          : nothing}
        ${this.renderRow(
          "Microphone",
          "Input device on this browser for dictation and Quran recite-to-find.",
          html`
            <div class="flex flex-col items-end gap-1.5">
              <div class="flex flex-wrap items-center justify-end gap-2">
                <select
                  aria-label="Microphone"
                  class="bg-surface border border-line rounded px-3 py-1.5 text-sm text-ink focus:outline-none focus:border-accent min-w-[200px] max-w-[260px]"
                  ?disabled=${!this.mics.length}
                  @change=${(e: Event) => this.setMic((e.target as HTMLSelectElement).value)}
                >
                  ${PICKED_TEXT}
                  <option value="">Browser default</option>
                  ${this.mics.map((m, i) =>
                    html`<option value=${m.deviceId}>${m.label || `Microphone ${i + 1}`}</option>`,
                  )}
                </select>
                <button
                  type="button"
                  class="px-2.5 py-1.5 rounded border border-line text-xs text-muted hover:text-ink hover:bg-hover disabled:opacity-50"
                  ?disabled=${this.micLoading}
                  @click=${() => void this.loadMics(true)}
                >${this.mics.length ? "Refresh" : "Allow mic"}</button>
              </div>
              <div class="text-xs text-warn ${this.micNote ? "" : "sr-only"}" role="status">${this.micNote}</div>
            </div>
          `,
        )}
        ${this.renderRow(
          "Dictation shortcut",
          "Talk to Mana instead of typing: press it once to start, again to stop.",
          this.renderShortcut("Dictation shortcut", SHORTCUT_SETTING, DEFAULT_SHORTCUT),
        )}
        ${this.renderRow(
          "Open Mana",
          "Opens Mana from anywhere, ready to type. Press it again to close.",
          this.renderShortcut("Open Mana shortcut", OPEN_SHORTCUT_SETTING, DEFAULT_OPEN_SHORTCUT),
        )}
        ${this.myLogin ? this.renderRow(
          "Fix typos in new tasks",
          "When you add a task, Mana fixes its spelling and capitals a moment later. Your words stay; Undo puts it back.",
          html`
            <sc-toggle
              .checked=${this.settings[`user:${this.myLogin}:tasks.auto_fix_wording`] === "1"}
              @sc-change=${(e: CustomEvent<{ checked: boolean }>) => void manaStore.getState().setSetting(`user:${this.myLogin}:tasks.auto_fix_wording`, e.detail.checked ? "1" : "0")}
            ></sc-toggle>
          `,
        ) : nothing}
        ${SHOW_OWL_ROW ? this.renderRow(
          "Show the owl",
          "On this device only. Hidden, the dictation shortcut brings it back.",
          html`
            <sc-toggle
              .checked=${!isOwlHidden()}
              @sc-change=${(e: CustomEvent<{ checked: boolean }>) => { setOwlHidden(!e.detail.checked); this.requestUpdate(); }}
            ></sc-toggle>
          `,
        ) : nothing}
        ${!import.meta.env.VITE_DEMO && this.myRole === "owner" ? html`<settings-claude-login></settings-claude-login><settings-site-assistant></settings-site-assistant>` : nothing}
        ${import.meta.env.VITE_DEMO
          ? html`
              ${this.renderRow(
                "Chat panel",
                "Turn this off to explore the tools on their own. This is a live demo with no model connected, so the chat is only a preview.",
                html`
                  <sc-toggle
                    .checked=${!this.chatHidden}
                    @sc-change=${(e: CustomEvent<{ checked: boolean }>) => void this.setChatHidden(!e.detail.checked)}
                  ></sc-toggle>
                `,
              )}
              ${this.renderRow(
                "Reset demo",
                "Wipe your changes and bring back the sample goals, letters, finances and lists.",
                html`
                  <button
                    type="button"
                    class="inline-flex items-center px-3 py-1.5 rounded border border-line text-sm text-ink cursor-pointer hover:bg-hover"
                    @click=${() => this.resetDemo()}
                  >Reset</button>
                `,
              )}
            `
          : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-general": SettingsGeneral;
  }
}
