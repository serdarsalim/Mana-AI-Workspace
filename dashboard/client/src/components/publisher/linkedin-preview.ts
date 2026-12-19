// A LinkedIn feed card for the post being edited, drawn the way LinkedIn
// draws it: the phone app (a 390pt-wide iPhone feed, edge to edge) or the
// desktop feed column (555px). Name and photo come from his LinkedIn
// connection when there is one, the headline from Publisher's settings. It opens expanded; "show less" folds it to where LinkedIn's feed cuts
// it (CSS line clamping, so blank lines cost a whole line and the cut lands
// where the browser's font puts it). A posted post also shows its age and its
// numbers in the card, the way LinkedIn shows them to the author.
// Always light, the way most readers see LinkedIn.

import { html, nothing, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { FOLD_LINES } from "@shared/lib/publisher-lint";

interface Me { displayName: string; login: string; role: string; profilePic: string | null }
let mePromise: Promise<Me | null> | null = null;
function loadMe(): Promise<Me | null> {
  mePromise ??= fetch("/api/me").then((r) => (r.ok ? (r.json() as Promise<Me>) : null)).catch(() => null);
  return mePromise;
}

export const HEADLINE_KEY = "publisher.li_headline";
const FONT = `-apple-system, system-ui, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Fira Sans", Ubuntu, Oxygen, Cantarell, "Droid Sans", "Apple Color Emoji", "Segoe UI Emoji", Helvetica, Arial, sans-serif`;
const INK = "rgba(0,0,0,.9)";
const MUTED = "rgba(0,0,0,.6)";

// Plain outline icons in LinkedIn's spirit (not its artwork).
const icon = {
  like: svg`<path d="M7 10v11H3V10h4Zm2 10.5V10.2l4.6-7.2c.3-.4.8-.6 1.3-.4 1 .3 1.6 1.3 1.4 2.3L15.5 9H20a2 2 0 0 1 2 2.3l-1.3 7.6A2.5 2.5 0 0 1 18.2 21H10a1 1 0 0 1-1-.5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>`,
  comment: svg`<path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M7 9.5h10M7 12.5h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  repost: svg`<path d="M17 3l3 3-3 3M20 6H8a4 4 0 0 0-4 4v1M7 21l-3-3 3-3M4 18h12a4 4 0 0 0 4-4v-1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  send: svg`<path d="M21 3 3 10.5l7 2.5 2.5 7L21 3Zm-11 10 4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`,
  chart: svg`<rect x="3.5" y="3.5" width="17" height="17" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 16v-4M12 16V8M16 16v-6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  more: svg`<circle cx="5" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="19" cy="12" r="1.8" fill="currentColor"/>`,
  globe: svg`<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M1.8 8h12.4M8 1.8c1.8 1.7 2.7 3.8 2.7 6.2S9.8 12.5 8 14.2C6.2 12.5 5.3 10.4 5.3 8S6.2 3.5 8 1.8Z" fill="none" stroke="currentColor" stroke-width="1.2"/>`,
};

export interface PostStats { impressions: number | null; reactions: number | null; comments: number | null }

const LINE_PX = 20;

/** LinkedIn's own age label: 5m, 3h, 2d, 1w, 4mo, 1yr. */
function liAge(sec: number): string {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  if (s < 30 * 86400) return `${Math.floor(s / (7 * 86400))}w`;
  if (s < 365 * 86400) return `${Math.floor(s / (30 * 86400))}mo`;
  return `${Math.floor(s / (365 * 86400))}yr`;
}

@customElement("linkedin-preview")
export class LinkedInPreview extends TailwindElement {
  @property() text = "";
  @property() mode: "mobile" | "desktop" = "mobile";
  @property() imageUrl: string | null = null;
  @property() authorName: string | null = null; // his name on LinkedIn, from the connection
  @property({ attribute: false }) stats: PostStats | null = null; // a posted post: its numbers in the card
  @property({ attribute: false }) postedAt: number | null = null;
  @property() analyticsUrl: string | null = null;
  /** The post's text is typed right here, in the card (2026-12-06: one card, not an editor plus a copy). */
  @property({ type: Boolean }) editable = false;
  @property({ type: Boolean }) readonly = false;
  @property() placeholder = "";
  @property({ type: Number }) maxLength = 0;
  @state() private expanded = true;
  @state() private truncated = false; // the text runs past the fold
  @state() private me: Me | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    void loadMe().then((m) => { this.me = m; });
  }

  override willUpdate(changed: Map<string, unknown>): void {
    // Another mode is another card: open it expanded again.
    if (changed.has("mode")) this.expanded = true;
  }

  override updated(): void {
    const field = this.querySelector<HTMLTextAreaElement>("textarea[data-li-text]");
    if (field) this.grow(field);
    // scrollHeight is the whole text's height, clamped or not.
    const body = this.querySelector<HTMLElement>("[data-li-text]");
    const over = !!body && body.scrollHeight > FOLD_LINES * LINE_PX + 1;
    if (over !== this.truncated) this.truncated = over;
  }

  private grow(el: HTMLTextAreaElement): void {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }

  /** The text you type into: LinkedIn's font and size, no box. "show less" folds it to the feed's cut, "…more" brings the editor back. */
  private renderEditableText() {
    return html`
      <div class="relative" style="margin:8px 16px 0 16px;">
        <textarea data-li-text data-grow data-draft-body rows="4"
          class="block w-full resize-none overflow-hidden bg-transparent outline-none border-0 p-0 placeholder:text-[rgba(0,0,0,.4)]"
          style="font:inherit;font-size:14px;line-height:${LINE_PX}px;color:${INK};min-height:${FOLD_LINES * LINE_PX}px"
          placeholder=${this.placeholder} maxlength=${this.maxLength || nothing} ?readonly=${this.readonly}
          aria-label="Post text"
          .value=${this.text}
          @input=${(e: Event) => this.grow(e.target as HTMLTextAreaElement)}></textarea>
      </div>`;
  }

  /** His headline, set once in Publisher's settings (2026-12-06: not typed into every post). */
  private renderHeadline(size: string) {
    const headline = (manaStore.getState().settings[HEADLINE_KEY] ?? "").trim();
    return headline ? html`<span class="block truncate" style="font-size:${size};line-height:16px;color:${MUTED}">${headline}</span>` : nothing;
  }

  override render() {
    const settings = manaStore.getState().settings;
    const me = this.me;
    const avatar = (me ? settings[`user:${me.login}:profile_pic_url`] : "") || (me?.role === "owner" ? settings["cockpit.profile_pic_url"] : "") || me?.profilePic || "";
    const name = this.authorName || me?.displayName || "You";
    const phone = this.mode === "mobile";
    const clamp = this.expanded ? "" : `display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${FOLD_LINES};overflow:hidden;`;
    const moreLabel = phone ? "...more" : "…more";
    const actions = [["like", "Like"], ["comment", "Comment"], ["repost", "Repost"], ["send", "Send"]] as const;
    const card = html`
      <div style="background:#fff;color:${INK};font-family:${FONT};border-radius:8px;box-shadow:0 0 0 1px rgba(140,140,140,.2);overflow:hidden;">
        <div class="flex gap-2" style="padding:12px 16px 0 16px;">
          <span class="shrink-0 rounded-full overflow-hidden grid place-items-center font-semibold" style="width:48px;height:48px;background:#e9e5df;color:${MUTED};font-size:18px">
            ${avatar ? html`<img src=${avatar} alt="" referrerpolicy="no-referrer" class="w-full h-full object-cover" />` : name.slice(0, 1)}
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate" style="font-size:14px;line-height:20px;font-weight:600">${name}<span style="font-weight:400;color:${MUTED}"> • You</span></span>
            ${this.renderHeadline("12px")}
            <span class="flex items-center gap-1" style="font-size:12px;line-height:16px;color:${MUTED}">${this.postedAt ? liAge(this.postedAt) : "now"} •
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${icon.globe}</svg></span>
          </span>
          <svg viewBox="0 0 24 24" width="24" height="24" class="shrink-0" style="color:${MUTED}" aria-hidden="true">${icon.more}</svg>
        </div>
        ${this.editable && this.expanded ? this.renderEditableText() : html`
        <div class="relative" style="margin:8px 16px 0 16px;">
          <div data-li-text class="whitespace-pre-wrap break-words" style="font-size:14px;line-height:${LINE_PX}px;${clamp}">${this.text}</div>
          ${this.truncated && !this.expanded
            ? html`<button type="button" class="absolute right-0 bottom-0 hover:underline" style="font-size:14px;line-height:20px;color:${MUTED};background:#fff;padding-left:6px;box-shadow:-12px 0 8px #fff"
                @click=${() => { this.expanded = true; }}>${moreLabel}</button>`
            : nothing}
        </div>`}
        ${this.expanded && this.truncated
          ? html`<button type="button" class="hover:underline" style="margin:2px 16px 0 16px;font-size:12px;color:${MUTED}" @click=${() => { this.expanded = false; }}>show less</button>`
          : nothing}
        ${this.imageUrl ? html`<img src=${this.imageUrl} alt="" class="w-full block" style="margin-top:8px" />` : html`<div style="height:8px"></div>`}
        ${this.stats ? this.renderPostedBar(phone) : html`
        <div style="margin:0 ${phone ? 16 : 12}px;border-top:1px solid rgba(0,0,0,.08)"></div>
        <div class="flex ${phone ? "justify-between" : "justify-around"}" style="padding:${phone ? "6px 20px 10px" : "4px 8px"};color:${MUTED}">
          ${actions.map(([k, label]) => phone
            ? html`<span class="flex flex-col items-center gap-0.5" style="font-size:12px;line-height:16px;font-weight:600">
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">${icon[k]}</svg>${label}</span>`
            : html`<span class="flex items-center gap-1.5 rounded" style="padding:10px 8px;font-size:14px;line-height:20px;font-weight:600">
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">${icon[k]}</svg>${label}</span>`)}
        </div>`}
      </div>`;
    // A phone's 390pt feed width, or the desktop feed's 555px column.
    return html`<div class="mx-auto" style="width:${phone ? 390 : 555}px;max-width:100%">${card}</div>`;
  }

  private renderPostedBar(phone: boolean) {
    const st = this.stats!;
    const metric = (key: "like" | "comment" | "chart", label: string, value: number | null) => html`
      <span class="flex items-center gap-1.5" title=${label}>
        <svg viewBox="0 0 24 24" width=${phone ? 18 : 21} height=${phone ? 18 : 21} aria-hidden="true">${icon[key]}</svg>
        <span class="sr-only">${label} </span>${value?.toLocaleString() ?? "—"}
      </span>`;
    return html`
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2" style="padding:10px 16px 12px;color:${MUTED};font-size:${phone ? 13 : 14}px;line-height:20px;font-weight:600">
        <div class="flex items-center ${phone ? "gap-3" : "gap-5"} tabular-nums">
          ${metric("like", "Reactions", st.reactions)}
          ${metric("comment", "Comments", st.comments)}
          ${metric("chart", "Impressions", st.impressions)}
        </div>
        ${this.analyticsUrl ? html`<a href=${this.analyticsUrl} target="_blank" rel="noopener" class="ml-auto hover:underline" style="color:#0a66c2">View analytics</a>` : nothing}
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "linkedin-preview": LinkedInPreview;
  }
}
