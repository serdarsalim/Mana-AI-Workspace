// Image node view: proportional sizing, square handles and a portaled toolbar.
import Image, { type ImageOptions } from "@tiptap/extension-image";
import type { Editor, JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";

export type ImageAlign = "left" | "center" | "right";
export type ImageReplacement = {
  replace: (attrs: { src: string; alt: string }, caption?: JSONContent) => boolean;
  release: () => void;
};
const replacementTargets = new WeakMap<Node, () => ImageReplacement>();

/** A node view's getPos follows edits made while the picker/upload is open. */
export function captureImageReplacement(editor: Editor, at = editor.state.selection.from): ImageReplacement | null {
  if (editor.state.doc.nodeAt(at)?.type.name !== "image") return null;
  const dom = editor.view.nodeDOM(at);
  return dom ? replacementTargets.get(dom)?.() ?? null : null;
}

type Direction = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
const directions: Record<Direction, string> = { nw: "top left corner", n: "top edge", ne: "top right corner", e: "right edge", se: "bottom right corner", s: "bottom edge", sw: "bottom left corner", w: "left edge" };
const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\r\n]/g, " ");

export function imageStyle(align: string | null): string {
  if (align === "center") return "display:block;margin-left:auto;margin-right:auto;";
  if (align === "right") return "display:block;margin-left:auto;margin-right:0;";
  if (align === "left") return "display:block;margin-right:auto;margin-left:0;";
  // No alignment set: centred, as the blog shows it.
  return "display:block;margin-left:auto;margin-right:auto;";
}

export const ResizableImage = Image.extend<ImageOptions & { onReplace: ((target: ImageReplacement) => void) | null }>({
  addOptions() {
    return { ...this.parent?.(), onReplace: null as ((target: ImageReplacement) => void) | null };
  },
  inline: false,
  group: "block",
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const value = el.getAttribute("width") || el.style.width.replace("px", "");
          const n = Number(value);
          return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
        },
        renderHTML: (attrs: Record<string, unknown>) => attrs.width ? { width: String(attrs.width) } : {},
      },
      align: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-align"),
        renderHTML: (attrs: Record<string, unknown>) => attrs.align ? { "data-align": String(attrs.align) } : {},
      },
      displaySize: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-size"),
        renderHTML: (attrs: Record<string, unknown>) => attrs.displaySize ? { "data-size": String(attrs.displaySize) } : {},
      },
    };
  },
  renderHTML({ HTMLAttributes }) {
    return ["img", { ...HTMLAttributes, style: imageStyle((HTMLAttributes["data-align"] as string) ?? null) }];
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: { write: (s: string) => void; closeBlock: (n: unknown) => void }, node: { attrs: Record<string, unknown> }) {
          const { src, alt, title, width, align, displaySize } = node.attrs as { src: string; alt?: string; title?: string; width?: number; align?: string; displaySize?: string };
          if (width || align || displaySize || title) {
            const parts = [`src="${escapeAttr(src)}"`];
            if (alt) parts.push(`alt="${escapeAttr(alt)}"`);
            if (title) parts.push(`title="${escapeAttr(title)}"`);
            if (width) parts.push(`width="${width}"`);
            if (align) parts.push(`data-align="${escapeAttr(align)}"`);
            if (displaySize) parts.push(`data-size="${escapeAttr(displaySize)}"`);
            state.write(`<img ${parts.join(" ")}>`);
          } else {
            const label = (alt ?? "").replace(/\\/g, "\\\\").replace(/[\[\]]/g, "\\$&").replace(/[\r\n]/g, " ");
            state.write(`![${label}](${src.replace(/[ ()]/g, c => encodeURIComponent(c))})`);
          }
          state.closeBlock(node);
        },
        parse: {},
      },
    };
  },
  addNodeView() {
    const onReplace = this.options.onReplace;
    return ({ node, editor, getPos }) => {
      const wrap = document.createElement("div");
      wrap.className = "notes-img";
      wrap.contentEditable = "false";
      const frame = document.createElement("div");
      frame.className = "notes-img-frame";
      const img = document.createElement("img");
      img.draggable = false;
      frame.appendChild(img);
      wrap.appendChild(frame);
      const controls = document.createElement("div");
      controls.className = "notes-img-controls";
      controls.setAttribute("role", "toolbar");
      controls.setAttribute("aria-label", "Image controls");
      let selected = false;
      let editingAlt = false;
      let destroyed = false;
      let resizeCleanup: (() => void) | null = null;
      let resizing = false;
      let raf = 0;
      const position = () => {
        if (destroyed || !controls.isConnected) return;
        const rect = frame.getBoundingClientRect();
        const visible = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
        controls.style.visibility = visible ? "visible" : "hidden";
        const bounds = controls.getBoundingClientRect();
        controls.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - bounds.width - 8))}px`;
        controls.style.top = `${Math.max(8, Math.min(rect.bottom + 7, innerHeight - bounds.height - 8))}px`;
      };
      const schedulePosition = () => {
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => { raf = 0; position(); });
      };
      const hide = () => { editingAlt = false; controls.remove(); };
      const pos = () => {
        const p = typeof getPos === "function" ? getPos() : undefined;
        if (p == null || editor.isDestroyed || editor.state.doc.nodeAt(p)?.type !== node.type) return null;
        return p;
      };
      const patch = (attrs: Record<string, unknown>) => {
        const p = pos();
        if (p == null) return;
        const current = editor.state.doc.nodeAt(p)!;
        const tr = editor.state.tr.setNodeMarkup(p, undefined, { ...current.attrs, ...attrs });
        editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, p)));
      };
      replacementTargets.set(wrap, () => {
        const originalSrc = node.attrs.src;
        let valid = true;
        // setContent is used when switching/reloading notes. Never let an old
        // upload or picker modify the newly opened document.
        const onTransaction = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
          if (transaction.getMeta("preventUpdate")) release();
        };
        const release = () => { valid = false; editor.off("transaction", onTransaction); };
        editor.on("transaction", onTransaction);
        return {
          release,
          replace(attrs, caption) {
            const p = pos();
            const usable = valid && !destroyed && p != null && node.attrs.src === originalSrc;
            release();
            if (!usable || p == null) return false;
            const current = editor.state.doc.nodeAt(p)!;
            const after = p + current.nodeSize;
            const next = editor.state.doc.nodeAt(after);
            // Remove only the credit line the library creates, never prose.
            const oldCredit = next?.type.name === "paragraph" && /^Photo: .+ on Pexels$/.test(next.textContent)
              && Array.from(next.content.content).some(n => n.marks.some(m => m.type.name === "link" && /^https:\/\/(www\.)?pexels\.com\//.test(String(m.attrs.href))));
            const tr = editor.state.tr.setNodeMarkup(p, undefined, { ...current.attrs, ...attrs, title: null });
            if (oldCredit) tr.delete(after, after + next!.nodeSize);
            if (caption) tr.insert(after, editor.schema.nodeFromJSON(caption));
            editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, p)));
            editor.commands.focus(undefined, { scrollIntoView: false });
            return true;
          },
        };
      });
      const availableWidth = () => {
        const prose = wrap.closest<HTMLElement>(".ProseMirror");
        if (!prose) return 600;
        const style = getComputedStyle(prose);
        return Math.max(1, prose.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0"));
      };
      const sizeWidth = (value: number) => Math.round(Math.min(availableWidth(), Math.max(Math.min(60, availableWidth()), value)));
      const renderControls = () => {
        controls.replaceChildren();
        if (editingAlt) {
          const input = document.createElement("input");
          input.type = "text";
          input.className = "notes-img-alt";
          input.setAttribute("aria-label", "Image alt text");
          input.placeholder = "Describe this image";
          input.value = String(node.attrs.alt || "");
          controls.appendChild(input);
          const commit = () => { editingAlt = false; patch({ alt: input.value }); renderControls(); schedulePosition(); };
          input.addEventListener("keydown", e => {
            if (e.key === "Enter") { e.preventDefault(); commit(); }
            if (e.key === "Escape") { e.preventDefault(); editingAlt = false; renderControls(); schedulePosition(); }
          });
          button("Done", commit);
          button("Cancel", () => { editingAlt = false; renderControls(); schedulePosition(); });
          schedulePosition();
          requestAnimationFrame(() => { if (controls.isConnected) input.focus(); });
          return;
        }
        const mode = node.attrs.displaySize || (node.attrs.width ? "custom" : "best-fit");
        button("Small", () => patch({ width: Math.min(200, img.naturalWidth || 200), displaySize: "small" }), mode === "small");
        separator();
        button("Best fit", () => patch({ width: null, displaySize: "best-fit" }), mode === "best-fit");
        separator();
        const original = button("Original size", () => { if (img.naturalWidth) patch({ width: img.naturalWidth, displaySize: "original" }); }, mode === "original");
        original.disabled = !img.naturalWidth;
        original.title = "Original image size, limited to the note width";
        separator();
        button("Edit alt text", () => { editingAlt = true; renderControls(); });
        separator();
        button("Remove", () => {
          const p = pos(); if (p != null) editor.view.dispatch(editor.state.tr.delete(p, p + node.nodeSize));
          editor.commands.focus(undefined, { scrollIntoView: false });
        });
        schedulePosition();
      };
      function button(label: string, action: () => void, active?: boolean): HTMLButtonElement {
        const el = document.createElement("button");
        el.type = "button";
        el.textContent = label;
        if (active !== undefined) el.setAttribute("aria-pressed", String(active));
        el.addEventListener("pointerdown", e => e.preventDefault());
        el.addEventListener("click", action);
        controls.appendChild(el);
        return el;
      }
      function separator() {
        const el = document.createElement("span");
        el.textContent = "|";
        el.setAttribute("aria-hidden", "true");
        controls.appendChild(el);
      }
      const show = () => {
        if (destroyed || !editor.isEditable) return;
        renderControls();
        if (!controls.isConnected) document.body.appendChild(controls);
        controls.style.fontFamily = getComputedStyle(wrap).fontFamily;
        position();
      };
      const select = () => {
        const p = pos(); if (p == null) return;
        editor.commands.setNodeSelection(p);
        editor.commands.focus(undefined, { scrollIntoView: false });
        show();
      };
      const apply = () => {
        const src = String(node.attrs.src || "");
        if (img.getAttribute("src") !== src) img.src = src;
        img.alt = String(node.attrs.alt || "");
        img.title = String(node.attrs.title || "");
        wrap.style.cssText = imageStyle(node.attrs.align as string | null) + `position:relative;max-width:100%;width:${node.attrs.width || Math.min(600, img.naturalWidth || 600)}px;`;
        if (selected && controls.isConnected) renderControls();
        schedulePosition();
      };
      img.addEventListener("load", apply);
      img.addEventListener("click", select);
      img.addEventListener("dblclick", event => {
        if (!onReplace || !editor.isEditable) return;
        event.preventDefault();
        event.stopPropagation();
        select();
        hide();
        const p = pos();
        if (p == null) return;
        const target = captureImageReplacement(editor, p);
        if (target) onReplace(target);
      });
      img.addEventListener("dragstart", e => e.preventDefault());
      for (const [direction, label] of Object.entries(directions) as [Direction, string][]) {
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = `notes-img-handle notes-img-handle-${direction}`;
        handle.setAttribute("aria-label", `Resize image from ${label}`);
        handle.title = `Drag to resize from ${label}. Arrow keys adjust size.`;
        handle.addEventListener("keydown", e => {
          if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
          e.preventDefault(); e.stopPropagation();
          const delta = (e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 1) * (e.shiftKey ? 50 : 10);
          patch({ width: sizeWidth(img.getBoundingClientRect().width + delta), displaySize: "custom" });
        });
        handle.addEventListener("pointerdown", (e: PointerEvent) => {
          if (e.button !== 0) return;
          e.preventDefault(); e.stopPropagation();
          select(); resizeCleanup?.();
          const start = img.getBoundingClientRect();
          const ratio = start.height > 0 ? start.width / start.height : 1;
          const startX = e.clientX, startY = e.clientY;
          let width = start.width;
          resizing = true;
          handle.setPointerCapture(e.pointerId);
          const measure = (ev: PointerEvent) => {
            const horizontal = direction.includes("e") ? ev.clientX - startX : direction.includes("w") ? startX - ev.clientX : 0;
            const vertical = (direction.includes("s") ? ev.clientY - startY : direction.includes("n") ? startY - ev.clientY : 0) * ratio;
            return sizeWidth(start.width + (Math.abs(horizontal) > Math.abs(vertical) ? horizontal : vertical));
          };
          const move = (ev: PointerEvent) => { width = measure(ev); wrap.style.width = `${width}px`; schedulePosition(); };
          const cleanup = () => {
            resizing = false;
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", up);
            handle.removeEventListener("pointercancel", cancel);
            handle.removeEventListener("lostpointercapture", cancel);
            if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
            resizeCleanup = null;
          };
          const up = (ev: PointerEvent) => { width = measure(ev); cleanup(); patch({ width, displaySize: "custom" }); };
          const cancel = () => { cleanup(); apply(); };
          resizeCleanup = cancel;
          handle.addEventListener("pointermove", move);
          handle.addEventListener("pointerup", up);
          handle.addEventListener("pointercancel", cancel);
          handle.addEventListener("lostpointercapture", cancel);
        });
        frame.appendChild(handle);
      }
      const outside = (e: PointerEvent) => { if (e.target instanceof Node && !wrap.contains(e.target) && !controls.contains(e.target)) hide(); };
      const observer = new ResizeObserver(schedulePosition);
      observer.observe(frame);
      document.addEventListener("pointerdown", outside, true);
      window.addEventListener("scroll", schedulePosition, true);
      window.addEventListener("resize", schedulePosition);
      apply();
      return {
        dom: wrap,
        selectNode() { selected = true; wrap.classList.add("ProseMirror-selectednode"); show(); },
        deselectNode() { selected = false; wrap.classList.remove("ProseMirror-selectednode"); hide(); },
        stopEvent(event) { return event.target instanceof HTMLElement && (event.target.closest(".notes-img-handle") !== null); },
        ignoreMutation() { return true; },
        update(next) {
          if (next.type !== node.type) return false;
          node = next;
          if (!resizing) apply();
          return true;
        },
        destroy() {
          destroyed = true;
          replacementTargets.delete(wrap);
          resizeCleanup?.();
          observer.disconnect();
          if (raf) cancelAnimationFrame(raf);
          controls.remove();
          document.removeEventListener("pointerdown", outside, true);
          window.removeEventListener("scroll", schedulePosition, true);
          window.removeEventListener("resize", schedulePosition);
        },
      };
    };
  },
});
