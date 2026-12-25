// "An agent changed this row" markers. A section owns one FlashSet per row
// kind, feeds it the `changed` refs from an ops-event refresh, and renders
// `class=${flash.cls(id)}` plus `data-flash=${flash.key(id)}` on the row. The
// tint stays until he has seen it: a click on the row clears that row, and
// leaving the tab (the section unmounts) clears them all.
//
// `removed` refs (a task the agent deleted or parked) become ghosts: the row's
// title, struck through, in the same tint. A ghost says what went and asks
// nothing of him: it leaves by itself after GHOST_MS, or at once on a click.

import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { OpsAction, OpsAddedKind } from "@shared/types";

export type FlashGhost = { id: number; title: string };

/** How long a removed row's ghost stays before it leaves by itself. */
export const GHOST_MS = 8000;

export class FlashSet implements ReactiveController {
  // Replaced (never mutated) on every change, so a child row that receives it
  // as a property re-renders when it changes.
  ids: ReadonlySet<number> = new Set();
  ghosts: readonly FlashGhost[] = [];
  private leaving = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(private host: ReactiveControllerHost & HTMLElement, private kind: OpsAddedKind) {
    host.addController(this);
  }

  // Pick this set's ids out of an ops-event detail.
  take(a: OpsAction | null | undefined): void {
    if (!a || a.action !== "refresh") return;
    const ids = (a.changed ?? []).filter((c) => c.kind === this.kind).map((c) => c.id);
    const gone = (a.removed ?? []).filter((r) => r.kind === this.kind);
    if (!ids.length && !gone.length) return;
    if (ids.length) this.ids = new Set([...this.ids, ...ids]);
    if (gone.length) {
      const goneIds = new Set(gone.map((g) => g.id));
      this.ghosts = [...this.ghosts.filter((g) => !goneIds.has(g.id)), ...gone.map(({ id, title }) => ({ id, title }))];
      this.ids = new Set([...this.ids].filter((id) => !goneIds.has(id)));
      for (const id of goneIds) {
        clearTimeout(this.leaving.get(id));
        this.leaving.set(id, setTimeout(() => this.seen(id), GHOST_MS));
      }
    }
    this.host.requestUpdate();
  }

  has(id: number): boolean {
    return this.ids.has(id);
  }

  cls(id: number): string {
    return this.ids.has(id) ? "agent-flash" : "";
  }

  key(id: number): string {
    return `${this.kind}:${id}`;
  }

  seen(id: number): void {
    if (this.ids.has(id)) {
      const next = new Set(this.ids);
      next.delete(id);
      this.ids = next;
      this.host.requestUpdate();
    }
    clearTimeout(this.leaving.get(id));
    this.leaving.delete(id);
    if (this.ghosts.some((g) => g.id === id)) {
      this.ghosts = this.ghosts.filter((g) => g.id !== id);
      this.host.requestUpdate();
    }
  }

  // A press on a tinted row (or a ghost) means he has seen it. Rows of this
  // kind carry data-flash="<kind>:<id>"; the innermost one of this kind wins.
  private onPress = (e: Event): void => {
    if (!this.ids.size && !this.ghosts.length) return;
    const prefix = `${this.kind}:`;
    for (const el of e.composedPath()) {
      const tag = el instanceof HTMLElement ? el.dataset.flash : undefined;
      if (tag?.startsWith(prefix)) {
        this.seen(Number(tag.slice(prefix.length)));
        return;
      }
      if (el === this.host) return;
    }
  };

  hostConnected(): void {
    this.host.addEventListener("pointerdown", this.onPress);
  }

  // The host lives until its tab closes; the tints go with it.
  hostDisconnected(): void {
    this.host.removeEventListener("pointerdown", this.onPress);
    this.ids = new Set();
    this.ghosts = [];
    for (const t of this.leaving.values()) clearTimeout(t);
    this.leaving.clear();
  }
}
