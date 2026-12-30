// The WhatsApp page's small parts: one control scale with Members (32px, text-sm, rounded-full; fill tells primary
// from secondary), the (i) that holds help text, message text with its links clickable, the right pane's head with
// its way back, a segmented choice, and what Mana knows of a chat in WhatsApp.

import { html, nothing, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { styleMap } from "lit/directives/style-map.js";
import { chatType, cleanJid, phoneOf } from "@shared/lib/whatsapp-model";
import { openPictureOnClick } from "@/lib/picture-viewer";
import { waUrl, type ChatIdentity, type PageAttachment } from "./whatsapp-api";

const attachmentUrl = (key: string) => waUrl(`/api/whatsapp/w/attachment?key=${encodeURIComponent(key)}`);

export function chatAvatar(name: string, key?: string, chat: ChatIdentity = {}) {
  const seed = cleanJid(chat.jid) ?? phoneOf(chat) ?? name.normalize("NFC").trim().toLowerCase();
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  const choice = (hash ^ (hash >>> 16)) >>> 0;

  // The sheet has eight columns, four portrait rows, and one row for groups.
  const group = (chat.type ?? chatType(chat)) === "group";
  const tile = group ? 32 + choice % 8 : choice % 32;
  const backgroundPosition = `${(tile % 8) * 100 / 7}% ${Math.floor(tile / 8) * 25}%`;
  return html`<span class="wa-avatar wa-pixel-avatar" style=${styleMap({ backgroundPosition })} aria-hidden="true">
    ${key ? keyed(key, html`<img src=${attachmentUrl(key)} alt="" loading="lazy" @load=${(event: Event) => {
      (event.currentTarget as HTMLImageElement).setAttribute("data-loaded", "");
    }} />`) : nothing}
  </span>`;
}

/** Who wrote in a group: their WhatsApp photo, and their initials where WhatsApp shows none. Never a made-up face, which
 *  among real people reads as somebody. */
export function senderAvatar(name: string, key?: string) {
  const words = name.replace(/^~\s*/, "").split(/\s+/).filter((w) => /^\p{L}/u.test(w));
  const initials = [words[0], words.length > 1 ? words.at(-1) : ""].map((w) => [...(w ?? "")][0] ?? "").join("").toLocaleUpperCase();
  return html`<span class="wa-avatar wa-sender" aria-hidden="true">${key ? keyed(key, html`<img src=${attachmentUrl(key)} alt="" loading="lazy" @error=${(event: Event) => {
    (event.currentTarget as HTMLImageElement).hidden = true;
  }} />`) : nothing}${initials || html`<sc-icon name="lucide-user"></sc-icon>`}</span>`;
}

/** A colour for each member of a group, as WhatsApp gives them (.wa-name, --who-0 to 7): by their name, moved on when
 *  another member of this chat has it already. */
const COLOURS = 8;
export function senderColours(names: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>();
  const taken = new Set<number>();
  for (const name of [...new Set(names)].sort()) {
    let hash = 0;
    for (const char of name) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
    let c = hash % COLOURS;
    for (let i = 0; i < COLOURS && taken.has(c); i++) c = (c + 1) % COLOURS;
    taken.add(c);
    out.set(name, c);
  }
  return out;
}

export function messageAttachment(file: PageAttachment) {
  if (!file.key) return html`<span class="wa-attachment-label">${file.name || "Attachment unavailable"}</span>`;
  const url = attachmentUrl(file.key);
  const download = html`<a class="wa-attachment-label" href=${url} download=${file.name ?? ""}>
    <sc-icon name="lucide-download" aria-hidden="true"></sc-icon>${file.name || "Download attachment"}</a>`;
  const showFallback = (event: Event) => {
    const player = event.currentTarget as HTMLElement;
    player.hidden = true;
    player.nextElementSibling?.removeAttribute("hidden");
  };
  const player = file.kind === "image" ? html`<a href=${url} target="_blank" rel="noopener noreferrer" @click=${(e: MouseEvent) => openPictureOnClick(e, url, file.name || "")}><img src=${url} alt=${file.name || "Image attachment"} loading="lazy" @error=${(event: Event) => {
    const imageLink = (event.currentTarget as HTMLImageElement).parentElement!;
    imageLink.hidden = true;
    imageLink.nextElementSibling?.removeAttribute("hidden");
  }} /></a>` : file.kind === "audio" ? html`<audio src=${url} controls preload="none" @error=${showFallback}></audio>` :
    file.kind === "video" ? html`<video src=${url} controls playsinline preload="none" @error=${showFallback}></video>` : nothing;
  return html`<span class="wa-attachment">${player}<span ?hidden=${file.kind !== "file"}>${download}</span></span>`;
}

export const BTN = "h-8 px-3.5 inline-flex items-center justify-center gap-1.5 rounded-full text-sm font-medium whitespace-nowrap transition-colors duration-[120ms] disabled:opacity-50 disabled:pointer-events-none";
export const BTN_PRIMARY = `${BTN} bg-ink text-surface hover:opacity-85`;
export const BTN_SECONDARY = `${BTN} bg-surface text-ink ring-1 ring-line shadow-card hover:bg-hover`;
export const BTN_QUIET = `${BTN} text-ink-2 hover:text-ink hover:bg-hover`;
export const BTN_DANGER_QUIET = `${BTN} text-ink-2 hover:text-nsc-red hover:bg-nsc-red/10`;
export const BTN_DANGER = `${BTN} bg-nsc-red text-white hover:opacity-90`;
export const FIELD = "h-9 w-full px-3 rounded-lg bg-surface text-sm text-ink ring-1 ring-line placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-ink/40";
export const AREA = "w-full px-3 py-2 rounded-lg bg-surface text-sm text-ink ring-1 ring-line placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-ink/40";
export const PILL = "inline-flex items-center gap-1.5 h-5 px-2 rounded-full text-xs font-medium shrink-0";
export const ICON_BTN = "shrink-0 w-8 h-8 grid place-items-center rounded-full text-muted hover:text-ink hover:bg-hover";

export { infoTip } from "@/components/ui/info-tip";

/** Text with its https links clickable. Everything stays text, never HTML. */
export function linkify(text: string) {
  const parts: unknown[] = [];
  let last = 0;
  for (const m of text.matchAll(/https:\/\/[^\s<>()]+[^\s<>().,!?;:'"]/g)) {
    parts.push(text.slice(last, m.index));
    parts.push(html`<a class="vc-a" href=${m[0]} target="_blank" rel="noopener noreferrer">${m[0]}</a>`);
    last = m.index! + m[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}

/** Where the right pane's back goes: "chat", the selected chat's messages (Back to chat, wide); "back", a phone's
 *  back at the top of the pane (the list, or the chat the settings were opened from). */
export type PaneNav = "chat" | "back";

/** The head of the right pane in Settings and Add chat: Back to chat (a phone shows its back instead), the pane's
 *  title, and on the right what saving says. */
export function paneHead(title: string, nav: (to: PaneNav) => void, note: unknown = nothing) {
  return html`<div class="wa-pane-head">
    <button type="button" class="wa-icon wa-back" aria-label="Back" @click=${() => nav("back")}><sc-icon name="lucide-chevron-left"></sc-icon></button>
    <button type="button" class="wa-crumb" @click=${() => nav("chat")}><sc-icon name="lucide-chevron-left" aria-hidden="true"></sc-icon>Back to chat</button>
    <h2 class="wa-pane-title" title=${title}>${title}</h2>
    ${note}
  </div>`;
}

/** A choice of two or three, as a segmented control. disabled: it shows the choice, and it can't be changed here. */
export function seg<T extends string>(label: string, options: ReadonlyArray<[T, string]>, value: T, pick: (v: T) => void, disabled = false) {
  return html`<div class="mana-appearance is-inline wa-seg" role="radiogroup" aria-label=${label}>
    ${options.map(([v, text]) => html`<button type="button" role="radio" aria-checked=${value === v} ?disabled=${disabled} @click=${() => pick(v)}><span>${text}</span></button>`)}
  </div>`;
}

/** Facts, one per line: a muted label, the value. A row without a value is left out. */
export function facts(rows: ReadonlyArray<[string, string | TemplateResult | null | undefined | false]>) {
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) return nothing;
  return html`<dl class="wa-facts">${shown.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;
}

export const TYPE_WORD = { group: "Group", contact: "Contact" } as const;

/** What Mana tells the chat apart by when two chats share its name: its WhatsApp id when the page showed one, else
 *  a contact's number, else its name in WhatsApp alone (a group: today's WhatsApp Web shows no group's id). */
export function knownBy(c: { jid?: unknown; phone?: unknown }): string {
  if (cleanJid(c.jid)) return "Its WhatsApp id";
  if (phoneOf(c)) return "Its number";
  return "Its name in WhatsApp";
}
