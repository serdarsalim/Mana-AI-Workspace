// Shared keyboard-nav primitive for lists in the cockpit.
//
// ↑ / ↓ cycle through DOM elements matching `selector` in document order.
// Space and Enter fire optional callbacks on the focused row.
//
// Usage (any LitElement):
//
//   import { ListNavController } from "@/lib/list-nav-controller";
//
//   private nav = new ListNavController(this, {
//     selector: "[data-row-key]",
//     getKey: () => store.getState().focusedRowKey,
//     setKey: (k) => store.getState().setFocusedRowKey(k),
//     onToggle: (key) => { /* Space pressed on this row */ },
//   });
//
// Rules:
//   - No wrap-around. Clamps at the ends.
//   - Skipped entirely when focus is in an INPUT / TEXTAREA / contenteditable.
//   - Focused row scrolls into view (nearest, smooth).
//   - Visual highlight is YOUR responsibility — the controller only tracks
//     the focused key. Apply bg-hover (or whatever) to the matching row in
//     your render function. NO ring/border/outline by convention.
//   - Each matching element MUST carry a unique value of `keyAttr`
//     (default: data-row-key).

import type { ReactiveController, ReactiveControllerHost } from "lit";

export interface ListNavOptions {
  /** CSS selector queried each keystroke. Default scope = document. */
  selector: string;
  /** Read the currently-focused key. Return null when nothing focused. */
  getKey: () => string | null;
  /** Set the focused key. Trigger any side effects (preview load, etc.) inside. */
  setKey: (key: string | null) => void;
  /** Space pressed on the focused row. PreventDefault is handled here. */
  onToggle?: (key: string) => void;
  /** Enter pressed on the focused row. PreventDefault is handled here. */
  onEnter?: (key: string) => void;
  /** Optional: limit DOM lookup to a subtree. Default = document. */
  scope?: () => ParentNode | null;
  /** Optional: whether the list may act on keys now. Default = always. */
  active?: () => boolean;
  /** Attribute holding the row key. Default = "data-row-key". */
  keyAttr?: string;
}

export class ListNavController implements ReactiveController {
  private host: ReactiveControllerHost;
  private opts: ListNavOptions;

  constructor(host: ReactiveControllerHost, opts: ListNavOptions) {
    this.host = host;
    this.opts = opts;
    host.addController(this);
  }

  hostConnected(): void {
    document.addEventListener("keydown", this.onKeydown);
  }

  hostDisconnected(): void {
    document.removeEventListener("keydown", this.onKeydown);
  }

  private onKeydown = (e: KeyboardEvent): void => {
    const k = e.key;
    if (k !== "ArrowDown" && k !== "ArrowUp" && k !== " " && k !== "Enter") return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;

    if (this.opts.active && !this.opts.active()) return;

    const attr = this.opts.keyAttr ?? "data-row-key";
    const scope = (this.opts.scope?.() ?? document) as ParentNode;
    const rows = Array.from(scope.querySelectorAll<HTMLElement>(`[${attr}]`));
    if (!rows.length) return;

    const current = this.opts.getKey();

    if (k === " " || k === "Enter") {
      if (!current) return;
      const handler = k === " " ? this.opts.onToggle : this.opts.onEnter;
      if (!handler) return;
      e.preventDefault();
      handler(current);
      return;
    }

    const keys = rows.map((r) => r.getAttribute(attr)).filter((x): x is string => !!x);
    const idx = current ? keys.indexOf(current) : -1;
    const next = k === "ArrowDown"
      ? (idx < 0 ? 0 : Math.min(idx + 1, keys.length - 1))
      : (idx <= 0 ? 0 : idx - 1);
    if (keys[next] && keys[next] !== current) {
      e.preventDefault();
      this.opts.setKey(keys[next]);
      // Scroll target into view on the next render tick.
      const targetKey = keys[next];
      queueMicrotask(() => {
        const el = (this.opts.scope?.() ?? document).querySelector<HTMLElement>(`[${attr}="${CSS.escape(targetKey)}"]`);
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    }
  };
}
