import { html, nothing, render } from "lit";
import type { QuranBookmarkState } from "@shared/types";

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

export function openBookmarkHistory(
  anchor: HTMLButtonElement,
  { pinnedPage, bookmarkHistory }: QuranBookmarkState,
  onSelect: (page: number) => void,
  onClose: () => void,
): () => void {
  const panel = document.createElement("div");
  panel.className = "fixed z-[1000] w-max rounded-xl border border-line bg-surface text-ink p-2 shadow-lg overflow-y-auto";
  panel.style.maxWidth = `${window.innerWidth - 16}px`;
  panel.style.maxHeight = `${window.innerHeight - 16}px`;
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", "Bookmark history");
  panel.tabIndex = -1;
  document.body.appendChild(panel);
  anchor.setAttribute("aria-expanded", "true");

  const listeners = new AbortController();
  const listen = { capture: true, signal: listeners.signal };
  const close = (focus = false) => {
    listeners.abort();
    render(nothing, panel);
    panel.remove();
    anchor.setAttribute("aria-expanded", "false");
    onClose();
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  render(html`
    <div class="px-3 pb-1 pt-1 text-sm font-medium" role="presentation">Bookmark history</div>
    ${bookmarkHistory.length ? bookmarkHistory.map(({ page, savedAt }) => {
      const current = page === pinnedPage;
      const date = savedAt === null ? null : new Date(savedAt * 1000);
      return html`<button type="button" role="menuitem" tabindex="-1" aria-current=${current ? "true" : nothing}
        class="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm whitespace-nowrap hover:bg-hover focus-visible:bg-hover outline-none"
        @click=${() => { close(true); onSelect(page); }}>
        <span class="flex-1">Page ${page}</span>
        ${date ? html`<time class="text-xs text-muted" datetime=${date.toISOString()}>${dateFormat.format(date)}</time>`
          : html`<span class="text-xs text-muted">Date unavailable</span>`}
      </button>`;
    }) : html`<div class="px-3 py-2 text-sm text-muted" role="presentation">No bookmarks yet.</div>`}
  `, panel);

  const rect = anchor.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
  const top = rect.bottom + 6 + bounds.height <= window.innerHeight - 8 ? rect.bottom + 6 : rect.top - bounds.height - 6;
  panel.style.left = `${Math.max(8, Math.min(rect.right - bounds.width, window.innerWidth - bounds.width - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(top, window.innerHeight - bounds.height - 8))}px`;

  const items = [...panel.querySelectorAll<HTMLButtonElement>("button")];
  (items[0] ?? panel).focus({ preventScroll: true });
  document.addEventListener("pointerdown", event => {
    if (!event.composedPath().includes(panel) && !event.composedPath().includes(anchor)) close();
  }, listen);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "Tab") {
      close(true);
    } else if (items.length && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    }
  }, listen);
  window.addEventListener("scroll", event => {
    if (!(event.target instanceof Node) || !panel.contains(event.target)) close();
  }, listen);
  window.addEventListener("resize", () => close(), listen);
  return () => close();
}
