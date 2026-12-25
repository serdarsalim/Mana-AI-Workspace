// Same body portal, viewport clamping and keyboard behavior as Goal actions.
import { html, nothing, render } from "lit";

let dismissCurrent: (() => void) | undefined;
export function openToolContextMenu(options: {
  label: string; anchor: HTMLElement; onClose: () => void;
  /** Pin the app to the sidebar, or take it off. The screen's own menu has no app to pin. */
  pinned?: boolean; onToggle?: () => Promise<void>;
  /** On the desktop the sidebar is a Dock, and the menu says so. */
  dock?: boolean;
  onArrange?: () => void; position?: { x: number; y: number };
  /** "Move to screen 2" or "Move to a new screen" for an app, "Change background" for the screen. */
  actions?: { label: string; run: () => void }[];
}): () => void {
  dismissCurrent?.();
  const { anchor } = options;
  const panel = document.createElement("div");
  panel.className = "fixed z-[1000] rounded-xl border border-line bg-surface text-ink p-2 shadow-lg overflow-y-auto";
  panel.style.fontFamily = getComputedStyle(anchor).fontFamily;
  panel.style.width = `${Math.min(232, window.innerWidth - 16)}px`;
  panel.style.maxHeight = `${window.innerHeight - 16}px`;
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", `Options for ${options.label}`);
  document.body.appendChild(panel);
  let busy = false, closed = false, error = "";
  const close = (focus = false) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
    render(nothing, panel); panel.remove();
    if (dismissCurrent === dismiss) dismissCurrent = undefined;
    options.onClose();
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const dismiss = () => close();
  dismissCurrent = dismiss;
  const outside = (e: Event) => { if (!e.composedPath().includes(panel) && !e.composedPath().includes(anchor)) close(); };
  const onScroll = (e: Event) => { if (!(e.target instanceof Node) || !panel.contains(e.target)) close(); };
  const onResize = () => close();
  const focusItem = () => panel.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "Tab") close(true);
    else if (panel.contains(document.activeElement) && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      const items = [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (index + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    }
  };
  const save = async () => {
    if (busy) return;
    busy = true; error = ""; paint();
    try { await options.onToggle?.(); close(true); }
    catch { if (!closed) { busy = false; error = `Could not update the ${options.dock ? "Dock" : "sidebar"}. Please try again.`; paint(); focusItem(); } }
  };
  const position = () => {
    const r = anchor.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
    if (options.position) {
      panel.style.left = `${Math.max(8, Math.min(options.position.x, window.innerWidth - bounds.width - 8))}px`;
      panel.style.top = `${Math.max(8, Math.min(options.position.y, window.innerHeight - bounds.height - 8))}px`;
      return;
    }
    const y = r.bottom + 6 + bounds.height > window.innerHeight - 8 ? r.top - bounds.height - 6 : r.bottom + 6;
    panel.style.left = `${Math.max(8, Math.min(r.right - bounds.width, window.innerWidth - bounds.width - 8))}px`;
    panel.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
  };
  const paint = () => {
    render(html`
      ${options.onArrange ? html`<button type="button" role="menuitem" class="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-hover focus-visible:bg-hover outline-none"
        @click=${() => { options.onArrange?.(); close(true); }}>Arrange apps</button>` : nothing}
      ${(options.actions ?? []).map(a => html`<button type="button" role="menuitem" class="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-hover focus-visible:bg-hover outline-none"
        @click=${() => { a.run(); close(true); }}>${a.label}</button>`)}
      ${options.onToggle ? html`<button type="button" role="menuitem" class="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-hover focus-visible:bg-hover outline-none"
        ?disabled=${busy} @click=${() => void save()}>${options.dock ? (options.pinned ? "Remove from Dock" : "Keep in Dock") : options.pinned ? "Remove from sidebar" : "Pin to sidebar"}</button>` : nothing}
      ${error ? html`<p role="alert" class="px-3 pt-2 text-sm text-red-600">${error}</p>` : nothing}
    `, panel);
    position();
  };
  paint();
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize);
  focusItem();
  return dismiss;
}
