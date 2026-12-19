// Right-click a link in a weekly task or parked item (2026-12-09): a
// small panel with the link's label on top and its URL below. Enter saves,
// Escape cancels. Clearing the label keeps the bare URL; clearing the URL
// turns the link back into plain text.

import { html, nothing, render } from "lit";
import { findLinks, replaceLink } from "@/rich-text";

/** True when the page's highlighted text sits inside `el`: the mouseup after a
 *  drag-select also fires click, which must not open the row for editing. */
export function selectionIn(el: HTMLElement): boolean {
  const sel = document.getSelection();
  return !!sel && !sel.isCollapsed && !!sel.toString().trim() && !!sel.anchorNode && el.contains(sel.anchorNode);
}

let dismissCurrent: (() => void) | undefined;

/** Opens the editor when the right-click landed on a link in `text`.
 *  Returns false (and does nothing) when it didn't, so the caller's own menu runs. */
export function openLinkEditorFor(e: MouseEvent, text: string, save: (next: string) => void): boolean {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-link-index]");
  if (!a) return false;
  const index = Number(a.dataset.linkIndex);
  const link = findLinks(text)[index];
  if (!link) return false;
  e.preventDefault();
  e.stopPropagation();
  openLinkEditor({
    point: { x: e.clientX, y: e.clientY },
    font: getComputedStyle(a).fontFamily,
    label: link.label,
    url: link.url,
    onSave: (label, url) => {
      const next = replaceLink(text, index, label, url);
      if (next !== text) save(next);
    },
  });
  return true;
}

export function openLinkEditor(options: {
  point: { x: number; y: number };
  font: string;
  label: string;
  url: string;
  onSave: (label: string, url: string) => void;
}): void {
  dismissCurrent?.();
  const panel = document.createElement("div");
  panel.className = "link-editor fixed z-[1000] rounded-xl border border-line bg-surface text-ink p-3 shadow-lg";
  panel.style.fontFamily = options.font;
  panel.style.width = "320px";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Edit link");
  document.body.appendChild(panel);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("resize", close);
    render(nothing, panel);
    panel.remove();
    if (dismissCurrent === close) dismissCurrent = undefined;
  };
  dismissCurrent = close;
  const outside = (e: Event) => { if (!e.composedPath().includes(panel)) close(); };
  const field = (name: string) => panel.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
  const save = () => {
    const label = field("label").value;
    const url = field("url").value;
    close();
    options.onSave(label, url);
  };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); save(); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  const input = "w-full rounded-md border border-line bg-transparent px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent";
  const caption = "mb-1 block text-[11px] font-medium uppercase tracking-wide text-muted";
  render(html`
    <label class="block">
      <span class=${caption}>Label</span>
      <input name="label" class=${input} .value=${options.label} placeholder="Text to show" @keydown=${onKey} />
    </label>
    <label class="mt-2 block">
      <span class=${caption}>URL</span>
      <input name="url" type="url" class=${input} .value=${options.url} placeholder="https://" @keydown=${onKey} />
    </label>
    <div class="mt-3 flex items-center justify-end gap-2">
      <button type="button" class="rounded-md px-3 py-1.5 text-sm text-muted hover:bg-hover hover:text-ink" @click=${close}>Cancel</button>
      <button type="button" class="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90" @click=${save}>Save</button>
    </div>
  `, panel);
  const b = panel.getBoundingClientRect();
  panel.style.left = `${Math.max(8, Math.min(options.point.x, window.innerWidth - b.width - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(options.point.y, window.innerHeight - b.height - 8))}px`;
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("resize", close);
  const first = field("label");
  first.focus({ preventScroll: true });
  first.select();
}
