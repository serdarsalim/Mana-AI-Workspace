// Phone gestures for Goals rows (2026-11-26: "must feel like Todoist").
// One place for: telling a phone from a desktop, swipe to complete or delete,
// and the undo pop-up that makes both safe. Deletes wait for the pop-up to
// close before they reach the server, so Undo never has to rebuild a row.

const PHONE_QUERY = "(max-width: 639px)";

export function isPhone(): boolean {
  return typeof matchMedia === "function" && matchMedia(PHONE_QUERY).matches;
}

// ── deletes that wait for Undo ─────────────────────────────────────────────

const pending = new Set<string>();
export const PENDING_DELETE_EVENT = "mana-pending-delete";

/** True while a row's delete is waiting out its undo window: rows hide themselves. */
export function isPendingDelete(rowKey: string): boolean {
  return pending.has(rowKey);
}

function announce(): void {
  window.dispatchEvent(new Event(PENDING_DELETE_EVENT));
}

/** Hide the row now, delete it when the undo window closes unless Undo is pressed. */
export function deleteWithUndo(rowKey: string, label: string, run: () => Promise<void>): void {
  pending.add(rowKey);
  announce();
  showUndo(label, {
    onUndo: () => {
      pending.delete(rowKey);
      announce();
    },
    onExpire: async () => {
      try {
        await run();
      } catch (err) {
        console.warn("[goals] delete failed", err);
      } finally {
        pending.delete(rowKey);
        announce();
      }
    },
  });
}

// ── undo pop-up ────────────────────────────────────────────────────────────

const UNDO_MS = 4000;
let current: { el: HTMLElement; timer: number; expire: () => void } | null = null;

/** One pop-up at a time. A new one settles the previous (its action goes through). */
export function showUndo(label: string, opts: { onUndo: () => void; onExpire?: () => void }): void {
  if (current) {
    clearTimeout(current.timer);
    current.expire();
  }
  const el = document.createElement("div");
  el.className = "mana-undo-toast";
  el.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = label;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "Undo";
  el.append(text, btn);
  document.body.append(el);

  let settled = false;
  const close = () => {
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 180);
    if (current?.el === el) current = null;
  };
  const expire = () => {
    if (settled) return;
    settled = true;
    close();
    opts.onExpire?.();
  };
  btn.addEventListener("click", () => {
    if (settled) return;
    settled = true;
    clearTimeout(current?.timer);
    close();
    opts.onUndo();
  });
  current = { el, timer: window.setTimeout(expire, UNDO_MS), expire };
}

// ── swipe ──────────────────────────────────────────────────────────────────

const TRIGGER_PX = 84;

/**
 * Swipe a row sideways with a finger: right past the line runs onRight
 * (complete), left runs onLeft (delete). Mouse and pen are ignored, and so
 * is anything that starts on a text field. Vertical drags stay scrolls.
 */
export function attachSwipe(row: HTMLElement, opts: { onRight?: () => void; onLeft?: () => void }): () => void {
  let id: number | null = null;
  let x0 = 0;
  let y0 = 0;
  let dx = 0;
  let swiping = false;

  const reset = () => {
    row.style.transition = "transform .18s ease, background-color .18s ease";
    row.style.transform = "";
    row.style.backgroundColor = "";
    row.classList.remove("is-swiping", "swipe-right", "swipe-left", "swipe-armed");
    setTimeout(() => (row.style.transition = ""), 200);
  };

  const down = (e: PointerEvent) => {
    if (e.pointerType !== "touch" || !isPhone()) return;
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    id = e.pointerId;
    x0 = e.clientX;
    y0 = e.clientY;
    dx = 0;
    swiping = false;
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const mx = e.clientX - x0;
    const my = e.clientY - y0;
    if (!swiping) {
      if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { id = null; return; }
      if (Math.abs(mx) < 12) return;
      if ((mx > 0 && !opts.onRight) || (mx < 0 && !opts.onLeft)) { id = null; return; }
      swiping = true;
      row.setPointerCapture(e.pointerId);
      row.classList.add("is-swiping");
    }
    dx = mx > 0 ? (opts.onRight ? mx : 0) : (opts.onLeft ? mx : 0);
    row.style.transform = `translateX(${dx}px)`;
    row.classList.toggle("swipe-right", dx > 0);
    row.classList.toggle("swipe-left", dx < 0);
    row.classList.toggle("swipe-armed", Math.abs(dx) >= TRIGGER_PX);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!swiping) return;
    const fired = dx >= TRIGGER_PX ? opts.onRight : dx <= -TRIGGER_PX ? opts.onLeft : undefined;
    // The finger lifting would also count as a tap on the row: swallow that one click.
    const eat = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
    row.addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => row.removeEventListener("click", eat, { capture: true }), 350);
    reset();
    fired?.();
  };
  const cancel = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = null;
    if (swiping) reset();
  };

  row.addEventListener("pointerdown", down);
  row.addEventListener("pointermove", move);
  row.addEventListener("pointerup", up);
  row.addEventListener("pointercancel", cancel);
  return () => {
    row.removeEventListener("pointerdown", down);
    row.removeEventListener("pointermove", move);
    row.removeEventListener("pointerup", up);
    row.removeEventListener("pointercancel", cancel);
  };
}
