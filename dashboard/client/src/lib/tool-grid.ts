// The Tools grid as screens of spots, like a phone's home screen: an app can
// sit in any spot on any screen and empty spots stay empty. Saved as one list
// of spots, screen after screen, row by row, each a tool name or null, so the
// layout follows you to every device. Spot i is on screen floor(i / PAGE_SIZE).

export const GRID_COLUMNS = 4;
export const PAGE_ROWS = 5;
export const PAGE_SIZE = GRID_COLUMNS * PAGE_ROWS;

export type Spots = (string | null)[];

/** Lay the tools out: saved spots first, then any tool the save doesn't know
 *  (a new one) in the first free spot. Whole screens, at least one; `spare`
 *  adds an empty screen at the end, room to move an app to a new screen. */
export function layoutSpots(names: readonly string[], saved: Spots | null, spare = false): Spots {
  const known = new Set(names);
  const spots: Spots = (saved ?? []).map((n) => (n && known.has(n) ? n : null));
  const placed = new Set(spots.filter(Boolean));
  for (const name of names) {
    if (placed.has(name)) continue;
    const free = spots.indexOf(null);
    if (free >= 0) spots[free] = name; else spots.push(name);
    placed.add(name);
  }
  // Without a save the tools fill the screens in their registry order.
  const last = spots.reduce((at, n, i) => (n ? i : at), -1);
  const pages = Math.max(1, Math.ceil((last + 1) / PAGE_SIZE)) + (spare ? 1 : 0);
  return Array.from({ length: pages * PAGE_SIZE }, (_, i) => spots[i] ?? null);
}

export const pageCount = (spots: Spots): number => Math.max(1, Math.ceil(spots.length / PAGE_SIZE));

/** Screens with no app left on them close up, as on a phone. */
export function dropEmptyPages(spots: Spots): Spots {
  const out: Spots = [];
  for (let p = 0; p * PAGE_SIZE < spots.length; p++) {
    const page = spots.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
    if (page.some(Boolean)) out.push(...page, ...Array(PAGE_SIZE - page.length).fill(null));
  }
  return out;
}

/** Move an app to the first free spot on screen `page` (a new screen past the last). */
export function moveToPage(spots: Spots, name: string, page: number): Spots {
  const next = [...spots];
  while (next.length < (page + 1) * PAGE_SIZE) next.push(null);
  const from = next.indexOf(name);
  let to = -1;
  for (let i = page * PAGE_SIZE; i < (page + 1) * PAGE_SIZE; i++) if (next[i] === null) { to = i; break; }
  if (from < 0 || to < 0) return spots;
  next[from] = null; next[to] = name;
  return next;
}

/** The spots worth saving: empty screens and trailing empty spots dropped. */
export function trimSpots(all: Spots): Spots {
  const spots = dropEmptyPages(all);
  const last = spots.reduce((at, n, i) => (n ? i : at), -1);
  return spots.slice(0, last + 1);
}

export function parseSpots(raw: string | undefined): Spots | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map((n) => (typeof n === "string" ? n : null)) : null;
  } catch { return null; }
}

/** Swap two spots (a move into an empty spot is a swap with nothing). */
export function swapSpots(spots: Spots, a: number, b: number): Spots {
  const next = [...spots];
  [next[a], next[b]] = [next[b] ?? null, next[a] ?? null];
  return next;
}
