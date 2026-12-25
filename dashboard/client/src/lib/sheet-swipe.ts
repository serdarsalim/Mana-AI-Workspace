// Swipe a phone sheet down to close it, as on an iPhone: from its header at any time, and from what's inside it once that
// is scrolled to its top. Bind the three handlers to the sheet itself. They're passive, so the scrolling inside never
// waits for them; the header says `touch-action: none`, and what scrolls inside says `overscroll-behavior: none`.

const SLOP = 8;          // px before it's a swipe and not a tap
const FAR = 0.25;        // of the sheet's height: let go past this and it closes
const FAST = 0.5;        // px per ms: a flick closes it from anywhere
const SETTLE_MS = 200;

interface Swipe { sheet: HTMLElement; x: number; y: number; dy: number; at: number; speed: number; on: boolean }

/** Whether letting go here closes it. `speed` is the last bit of the way, in px per ms, downwards. */
export const closes = (dy: number, height: number, speed: number): boolean => dy > SLOP && speed > -0.1 && (dy > height * FAR || speed > FAST);

/** At the top of everything that scrolls between the finger and the sheet. */
function atTop(from: Element | null, sheet: HTMLElement): boolean {
  for (let el = from; el && el !== sheet; el = el.parentElement) if (el.scrollTop > 0) return false;
  return true;
}

const calm = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function sheetSwipe(close: () => void) {
  let swipe: Swipe | null = null;
  const settle = (sheet: HTMLElement, to: string, done: () => void): void => {
    const end = (): void => { sheet.style.transform = ""; done(); };
    if (calm()) { end(); return; }
    const from = sheet.style.transform || "none";
    const run = sheet.animate([{ transform: from }, { transform: to }], { duration: SETTLE_MS, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "forwards" });
    // Closed first, then let go of: the other way round it shows for a frame where it was.
    void run.finished.then(() => { end(); requestAnimationFrame(() => run.cancel()); }, end);
  };
  const end = (): void => {
    const s = swipe;
    swipe = null;
    if (!s?.on) return;
    if (closes(s.dy, s.sheet.offsetHeight, s.speed)) settle(s.sheet, "translateY(100%)", close);
    else settle(s.sheet, "none", () => {});
  };
  return {
    end,
    start(e: TouchEvent): void {
      const sheet = e.currentTarget as HTMLElement, touch = e.touches[0], from = e.target as Element;
      swipe = null;
      if (e.touches.length !== 1 || !touch || !matchMedia("(max-width: 1023px)").matches) return;
      // Where he types, a finger moves the cursor.
      if (from.closest("textarea, input, [contenteditable]") || !atTop(from, sheet)) return;
      swipe = { sheet, x: touch.clientX, y: touch.clientY, dy: 0, at: e.timeStamp, speed: 0, on: false };
    },
    move(e: TouchEvent): void {
      const touch = e.touches[0];
      if (!swipe || !touch) return;
      if (e.touches.length > 1) { end(); return; }
      const dx = touch.clientX - swipe.x, dy = touch.clientY - swipe.y;
      if (!swipe.on) {
        if (Math.hypot(dx, dy) < SLOP) return;
        // Sideways, upwards, or a selection being drawn: not ours.
        if (dy < Math.abs(dx) || !getSelection()?.isCollapsed) { swipe = null; return; }
        swipe.on = true;
      }
      swipe.speed = (dy - swipe.dy) / Math.max(1, e.timeStamp - swipe.at);
      swipe.at = e.timeStamp;
      swipe.dy = dy;
      swipe.sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
    },
  };
}
