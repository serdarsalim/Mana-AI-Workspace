// While one of Mana's lists is open (a <select>, drawn by styles/main.css), its keys are its own: Escape closes the list
// and not the sheet behind it, and a letter jumps to an option and doesn't start a search. The Mac's own list kept them to
// itself; one the page draws lets every key through. Stopped on the way down, on the window: the browser still does what
// the key does in the list, and no handler of the page hears it.

/** Whether a key pressed here belongs to an open list. */
const inOpenList = (at: EventTarget | null): boolean => at instanceof Element && at.closest("select:open") !== null;

export function installOpenListKeys(): void {
  if (!CSS.supports("selector(select:open)")) return; // an older browser shows its own list, which keeps its keys
  for (const type of ["keydown", "keyup", "keypress"]) {
    window.addEventListener(type, (e) => { if (inOpenList(e.target)) e.stopImmediatePropagation(); }, true);
  }
}
