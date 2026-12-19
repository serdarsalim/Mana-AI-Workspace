// Same body portal and dismissal rules as the app options menu.
import { html, nothing, render } from "lit";

export interface ToolSwitchEntry { label: string; icon: string; href: string; current?: boolean; external?: boolean }
export function openToolSwitcher(options: { anchor: HTMLElement; entries: ToolSwitchEntry[]; onClose: () => void; onSelect: (entry: ToolSwitchEntry) => void }): () => void {
  const { anchor } = options;
  const panel = document.createElement("div");
  panel.className = "fixed z-[1000] rounded-2xl border border-line bg-surface text-ink p-2 shadow-lg overflow-y-auto";
  panel.style.fontFamily = getComputedStyle(anchor).fontFamily;
  panel.style.width = `${Math.min(320, window.innerWidth - 16)}px`;
  panel.setAttribute("role", "menu"); panel.setAttribute("aria-label", "Switch app");
  document.body.appendChild(panel);
  let closed = false;
  const close = (focus = false) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
    render(nothing, panel); panel.remove(); options.onClose();
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const outside = (e: Event) => { if (!e.composedPath().includes(panel) && !e.composedPath().includes(anchor)) close(); };
  const onScroll = (e: Event) => { if (!(e.target instanceof Node) || !panel.contains(e.target)) close(); };
  const onResize = () => close();
  const items = () => [...panel.querySelectorAll<HTMLAnchorElement>("a")];
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "Tab") close(true);
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) && panel.contains(document.activeElement)) {
      e.preventDefault(); const links = items(), index = links.indexOf(document.activeElement as HTMLAnchorElement);
      links[e.key === "Home" ? 0 : e.key === "End" ? links.length - 1 : (index + (e.key === "ArrowUp" ? -1 : 1) + links.length) % links.length]?.focus();
    }
  };
  render(html`${options.entries.map(e => html`
    <a role="menuitem" href=${e.href} target=${e.external ? "_blank" : nothing} rel=${e.external ? "noopener" : nothing}
      aria-current=${e.current ? "page" : nothing}
      class="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-sm hover:bg-hover focus-visible:bg-hover outline-none ${e.current ? "text-ink font-semibold bg-active" : ""}"
      @click=${() => { options.onSelect(e); close(); }}>
      <sc-icon name="lucide-${e.icon}" class="w-5 h-5 shrink-0"></sc-icon>
      <span class="flex-1">${e.label}</span>
      ${e.current ? html`<sc-icon name="lucide-check" class="w-4 h-4"></sc-icon>` : nothing}
    </a>`)} `, panel);
  const r = anchor.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
  panel.style.maxHeight = `${Math.max(48, window.innerHeight - r.bottom - 16)}px`;
  panel.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - bounds.width - 8))}px`;
  panel.style.top = `${Math.min(r.bottom + 6, window.innerHeight - 56)}px`;
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize);
  const focused = panel.querySelector<HTMLAnchorElement>('[aria-current="page"]') || items()[0];
  if (focused) { panel.scrollTop = Math.max(0, focused.offsetTop - (panel.clientHeight - focused.offsetHeight) / 2); focused.focus({ preventScroll: true }); }
  return () => close();
}
