// Dragging apps between the sidebar and the Tools grid, like the Dock: drop a
// Tools icon in the sidebar to pin it there, drop a sidebar item on the grid
// to unpin it. The two live in different components, so the grid tells the
// shell through window events, and each tests the other's box on screen.

/** A Tools icon is over the sidebar (detail: PinPoint), or left it (null). */
export const PIN_HOVER = "mana-pin-hover";
/** A Tools icon was let go over the sidebar (detail: PinPoint). */
export const PIN_DROP = "mana-pin-drop";

export interface PinPoint { name: string; x: number; y: number }

function over(el: Element | null, x: number, y: number): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

/** The desktop sidebar (hidden on phones, where it has no size), or the Dock. */
export const overSidebar = (x: number, y: number): boolean => over(document.querySelector(".mana-sidebar, .mana-dock"), x, y);

/** Where a sidebar item is let go to unpin it: the open Tools page. An icon only has to leave the Dock, as on a Mac. */
export function overToolsGrid(x: number, y: number): boolean {
  const dock = document.querySelector(".mana-dock");
  return dock ? x > dock.getBoundingClientRect().right + 60 : over(document.querySelector("tools-launcher .mana-launcher-scroll"), x, y);
}

/** Light the Tools page up while a sidebar item is over it. */
export function markToolsDropTarget(on: boolean): void {
  document.querySelector("tools-launcher")?.toggleAttribute("data-drop-target", on);
}

export function sendPin(type: typeof PIN_HOVER | typeof PIN_DROP, detail: PinPoint | null): void {
  window.dispatchEvent(new CustomEvent(type, { detail }));
}
