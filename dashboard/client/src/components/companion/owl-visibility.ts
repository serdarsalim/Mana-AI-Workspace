// The owl can be hidden on one device (right-click it on a desktop). It's a
// per-device choice, so it lives in localStorage, not in synced settings:
// hiding it on the laptop leaves it on the phone. It starts hidden on a device
// until someone explicitly turns it on; Settings and the shortcuts can still
// show it.
const KEY = "mana.owl.hidden";
export const OWL_VISIBILITY_EVENT = "mana-owl-visibility";

export function isOwlHidden(): boolean {
  const fallback = true;
  try { const saved = localStorage.getItem(KEY); return saved === null ? fallback : saved === "1"; } catch { return fallback; }
}

export function setOwlHidden(hidden: boolean): void {
  try { localStorage.setItem(KEY, hidden ? "1" : "0"); } catch { /* private mode: it lasts this visit */ }
  window.dispatchEvent(new CustomEvent(OWL_VISIBILITY_EVENT, { detail: { hidden } }));
}
