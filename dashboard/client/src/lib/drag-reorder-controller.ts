// Shared drag-to-reorder for any list host that renders all its rows itself
// (e.g. grocery-section). Mirrors the inline pattern that key-result-row and
// commit-row each grew their own copy of — this is the extracted, reusable
// version. A host wires the handlers onto each row and calls onReorder(id,
// targetIndex) is invoked for it.
//
// Usage in a LitElement host:
//   private drag = new DragReorderController(this, {
//     type: "text/x-grocery-id",
//     onReorder: (id, idx) => this.reorder(id, idx),
//   });
//   ...in render(), per row (index within its group):
//   <li draggable=${this.drag.isDragging(id)}
//       @dragstart=${(e)=>this.drag.onDragStart(e,id)}
//       @dragend=${this.drag.onDragEnd}
//       @dragover=${(e)=>this.drag.onDragOver(e,id,index)}
//       @dragleave=${this.drag.onDragLeave}
//       @drop=${(e)=>this.drag.onDrop(e,id,index)}
//       class=${this.drag.dropClass(id)}>
//     <span @mousedown=${()=>this.drag.arm(id)} @mouseup=${this.drag.disarm}>⠿</span>
//   ...
// Only rows in the same group should share one controller call sequence; the
// host decides grouping by which rows it renders the handle on.

import type { ReactiveController, ReactiveControllerHost } from "lit";

interface Opts {
  type: string;
  axis?: "x" | "y";
  hitTest?: (x: number, y: number) => { id: number; index: number; rect: DOMRect } | null;
  onReorder: (id: number, targetIndex: number) => void | Promise<void>;
  /** Pointer drags only: how far the pointer is from where the drag began, so
   *  the host can carry the item under it; null when the drag ends. */
  onMove?: (id: number, offset: { dx: number; dy: number } | null) => void;
}

export class DragReorderController implements ReactiveController {
  private host: ReactiveControllerHost;
  private type: string;
  private axis: "x" | "y";
  private onReorder: Opts["onReorder"];
  private hitTest: Opts["hitTest"];
  private onMove: Opts["onMove"];
  private stopPointer?: () => void;
  private armedId: number | null = null;
  private draggingId: number | null = null;
  private overId: number | null = null;
  private overPos: "before" | "after" | null = null;

  constructor(host: ReactiveControllerHost, opts: Opts) {
    this.host = host;
    this.type = opts.type;
    this.axis = opts.axis ?? "y";
    this.onReorder = opts.onReorder;
    this.hitTest = opts.hitTest;
    this.onMove = opts.onMove;
    host.addController(this);
  }
  hostDisconnected(): void {
    this.stopPointer?.();
    this.armedId = this.draggingId = this.overId = null;
    this.overPos = null;
  }

  /** True while any row is being dragged — host can pause polling on this. */
  get active(): boolean {
    return this.draggingId !== null;
  }

  // Arm dragging only from the handle (so the whole row isn't grabbable).
  arm = (id: number): void => { this.armedId = id; this.host.requestUpdate(); };
  disarm = (): void => { this.armedId = null; this.host.requestUpdate(); };

  isDragging = (id: number): boolean => this.armedId === id || this.draggingId === id;

  /** Pointer alternative for grids and touch screens. Native list dragging
   * stays unchanged; the host supplies hit testing for its rendered cards. */
  onPointerDown = (e: PointerEvent, id: number, handle = e.currentTarget as HTMLElement): void => {
    if (!this.hitTest || e.button !== 0) return;
    e.preventDefault();
    this.stopPointer?.();
    handle.focus();
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX, startY = e.clientY;
    let target: { index: number; pos: "before" | "after" } | null = null;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== e.pointerId) return;
      if (this.draggingId === null && Math.hypot(event.clientX - startX, event.clientY - startY) < 6) return;
      this.draggingId = id;
      this.onMove?.(id, { dx: event.clientX - startX, dy: event.clientY - startY });
      const hit = this.hitTest!(event.clientX, event.clientY);
      const pos = hit && (this.axis === "x" ? event.clientX < hit.rect.left + hit.rect.width / 2 : event.clientY < hit.rect.top + hit.rect.height / 2) ? "before" : "after";
      target = hit ? { index: hit.index, pos } : null;
      if (this.overId !== (hit?.id ?? null) || this.overPos !== pos) {
        this.overId = hit?.id ?? null; this.overPos = pos;
        this.host.requestUpdate();
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      this.stopPointer = undefined;
      this.onMove?.(id, null);
      this.onDragEnd();
    };
    const end = (event: PointerEvent) => {
      if (event.pointerId !== e.pointerId) return;
      const destination = target;
      const moved = this.draggingId !== null;
      cleanup();
      if (moved && destination) void this.onReorder(id, destination.index + (destination.pos === "after" ? 1 : 0));
    };
    const cancel = () => cleanup();
    this.stopPointer = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
  };

  onDragStart = (e: DragEvent, id: number): void => {
    if (this.armedId !== id) { e.preventDefault(); return; }
    this.draggingId = id;
    if (e.dataTransfer) {
      e.dataTransfer.setData(this.type, String(id));
      e.dataTransfer.effectAllowed = "move";
    }
  };

  onDragEnd = (): void => {
    this.armedId = this.draggingId = this.overId = null;
    this.overPos = null;
    this.host.requestUpdate();
  };

  onDragOver = (e: DragEvent, id: number, _index: number): void => {
    if (!e.dataTransfer?.types.includes(this.type)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const pos: "before" | "after" = (this.axis === "x" ? e.clientX < rect.left + rect.width / 2 : e.clientY < rect.top + rect.height / 2) ? "before" : "after";
    if (this.overId !== id || this.overPos !== pos) {
      this.overId = id;
      this.overPos = pos;
      this.host.requestUpdate();
    }
  };

  onDragLeave = (): void => {
    if (this.overId !== null) { this.overId = null; this.overPos = null; this.host.requestUpdate(); }
  };

  onDrop = (e: DragEvent, _id: number, index: number): void => {
    const raw = e.dataTransfer?.getData(this.type);
    const droppedId = raw ? Number(raw) : NaN;
    const pos = this.overPos;
    this.overId = null;
    this.overPos = null;
    this.draggingId = null;
    this.armedId = null;
    if (!Number.isFinite(droppedId)) return;
    e.preventDefault();
    const target = pos === "after" ? index + 1 : index;
    void this.onReorder(droppedId, target);
  };

  /** Tailwind classes for the drop indicator line on a row. */
  dropClass = (id: number): string => {
    if (this.axis === "x") {
      if (this.overId !== id) return "border-l-2 border-r-2 border-transparent";
      return this.overPos === "before"
        ? "border-l-2 border-l-accent border-r-2 border-r-transparent"
        : "border-r-2 border-r-accent border-l-2 border-l-transparent";
    }
    if (this.overId !== id) return "border-t-2 border-b-2 border-transparent";
    return this.overPos === "before"
      ? "border-t-2 border-t-accent border-b-2 border-b-transparent"
      : "border-b-2 border-b-accent border-t-2 border-t-transparent";
  };
}
