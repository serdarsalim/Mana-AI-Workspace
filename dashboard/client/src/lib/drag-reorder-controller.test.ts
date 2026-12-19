import assert from "node:assert/strict";
import type { ReactiveControllerHost } from "lit";
import { DragReorderController } from "./drag-reorder-controller";

const listeners = new Map<string, Set<(e: any) => void>>();
const priorWindow = globalThis.window;
Object.assign(globalThis, { window: {
  addEventListener: (type: string, fn: (e: any) => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(fn); },
  removeEventListener: (type: string, fn: (e: any) => void) => listeners.get(type)?.delete(fn),
} });
const fire = (type: string, data: Record<string, unknown>) => { for (const fn of [...listeners.get(type) ?? []]) fn({ pointerId: 1, ...data }); };
let captured = false;
const handle = { focus() {}, setPointerCapture() { captured = true; }, hasPointerCapture() { return captured; }, releasePointerCapture() { captured = false; } };
const host = { addController() {}, requestUpdate() {} } as unknown as ReactiveControllerHost;
const moves: number[][] = [];
const grid = new DragReorderController(host, { type: "test-grid", axis: "x", onReorder: (id, index) => { moves.push([id, index]); }, hitTest: x => x >= 100 && x <= 200 ? { id: 1, index: 1, rect: { left: 100, top: 0, width: 100, height: 100 } as DOMRect } : null });
const down = () => grid.onPointerDown({ pointerId: 1, button: 0, clientX: 10, clientY: 10, currentTarget: handle, preventDefault() {} } as unknown as PointerEvent, 0);
try {
  down(); fire("pointermove", { clientX: 12, clientY: 10 }); fire("pointerup", {});
  assert.equal(moves.length, 0, "clicks below the drag threshold do not reorder");
  down(); fire("pointermove", { clientX: 190, clientY: 20 });
  assert.match(grid.dropClass(1), /border-r-accent/);
  fire("pointerup", {});
  assert.deepEqual(moves, [[0, 2]], "the right half inserts after a grid card");
  assert.equal(grid.active, false); assert.equal(captured, false);
  down(); fire("pointermove", { clientX: 110, clientY: 20 }); fire("pointercancel", {});
  assert.equal(moves.length, 1, "cancel never saves a move");
  down(); fire("pointermove", { clientX: 300, clientY: 20 }); fire("pointerup", {});
  assert.equal(moves.length, 1, "dropping outside the grid never saves a move");
  down(); grid.hostDisconnected();
  assert.equal([...listeners.values()].reduce((n, set) => n + set.size, 0), 0, "disconnect cleans up pointer listeners");
  // A held icon starts after pointerdown dispatch, when currentTarget is
  // already null. The explicitly retained anchor must own capture and focus.
  grid.onPointerDown({ pointerId: 1, button: 0, clientX: 10, clientY: 10, currentTarget: null, preventDefault() {} } as unknown as PointerEvent, 0, handle as unknown as HTMLElement);
  fire("pointermove", { clientX: 110, clientY: 20 }); fire("pointerup", {});
  assert.deepEqual(moves.at(-1), [0, 1], "held icons can reorder through their retained anchor");
  assert.equal(captured, false);
  assert.equal([...listeners.values()].reduce((n, set) => n + set.size, 0), 0);
  const list = new DragReorderController(host, { type: "test-list", onReorder: (id, index) => { moves.push([id, index]); } });
  list.arm(7);
  list.onDragStart({ dataTransfer: { setData() {}, effectAllowed: "" }, preventDefault() {} } as unknown as DragEvent, 7);
  list.onDragOver({ dataTransfer: { types: ["test-list"] }, currentTarget: { getBoundingClientRect: () => ({ top: 10, height: 20 }) }, clientY: 28, preventDefault() {} } as unknown as DragEvent, 8, 1);
  assert.match(list.dropClass(8), /border-b-accent/);
  list.onDrop({ dataTransfer: { getData: () => "7" }, preventDefault() {} } as unknown as DragEvent, 8, 1);
  assert.deepEqual(moves.at(-1), [7, 2], "existing vertical list dragging keeps its behavior");
  console.log("Grid pointer dragging, cancel, threshold, cleanup and existing list dragging passed.");
} finally { Object.assign(globalThis, { window: priorWindow }); }
