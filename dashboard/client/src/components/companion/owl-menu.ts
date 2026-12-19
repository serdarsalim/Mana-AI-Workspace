// Right-click on the owl (desktop): a small menu in the same body portal and
// style as the sidebar's tool menu.
import { html, nothing, render } from "lit";

export type OwlMenuItem = { label: string; run: () => void };

export function openOwlMenu(at: { x: number; y: number }, anchor: HTMLElement, items: OwlMenuItem[]): void {
  const panel = document.createElement("div");
  panel.className = "fixed z-[1000] rounded-xl border border-line bg-surface text-ink p-2 shadow-lg overflow-y-auto";
  panel.style.fontFamily = getComputedStyle(anchor).fontFamily;
  panel.style.width = `${Math.min(200, window.innerWidth - 16)}px`;
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", "Owl options");
  document.body.appendChild(panel);
  const close = () => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", close);
    render(nothing, panel); panel.remove();
  };
  const outside = (e: Event) => { if (!e.composedPath().includes(panel)) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); close(); } };
  render(html`${items.map(i => html`<button type="button" role="menuitem" class="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-hover focus-visible:bg-hover outline-none"
    @click=${() => { close(); i.run(); }}>${i.label}</button>`)}`, panel);
  const b = panel.getBoundingClientRect();
  panel.style.left = `${Math.max(8, Math.min(at.x, window.innerWidth - b.width - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(at.y, window.innerHeight - b.height - 8))}px`;
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", close);
  panel.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
}
