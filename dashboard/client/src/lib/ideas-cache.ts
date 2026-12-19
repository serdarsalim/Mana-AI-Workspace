// Last known Parked list, so the tab paints instantly instead of flashing empty
// while /api/ideas crosses the ~200ms link. The section revalidates right after.
// Kept in memory and localStorage (it survives a reload; it's a few KB).

export interface CachedIdea {
  id: number;
  text: string;
  hidden: boolean;
}

const KEY = "mana.cockpit.ideasCache";
let memory: CachedIdea[] | null = null;

export function getCachedIdeas(): CachedIdea[] | null {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) memory = JSON.parse(raw) as CachedIdea[];
  } catch {}
  return memory;
}

export function setCachedIdeas(ideas: CachedIdea[]): void {
  if (memory === ideas) return;
  memory = ideas;
  try { localStorage.setItem(KEY, JSON.stringify(ideas)); } catch {}
}
