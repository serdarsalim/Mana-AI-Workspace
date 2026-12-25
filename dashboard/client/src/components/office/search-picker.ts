// Finding one thing by typing, or adding what isn't there yet: a client for a project, a person or projects for a client,
// the project or sheet an issue from WhatsApp belongs in (whatsapp/whatsapp-place.ts).
// It looks and sits like the week's goal picker (week/category-picker.ts): on <body>, so no card clips it, under its
// button or above when there's more room there. Enter picks the marked row and the arrows move the mark; Escape, Tab and
// a press outside close it and add nothing.

import { html, nothing, render } from "lit";
import "@/components/ui/sc-icon";
import { matching } from "./client-model";

export interface PickOption {
  id: number;
  label: string;
  /** The line under it: what tells two of the same name apart. */
  sub?: string | null;
  /** It's in already: ticked, and picking it takes it out. */
  on?: boolean;
  /** The heading it's listed under. One without, in a list with headings, goes last while he types, under a line. */
  group?: string;
}

export interface Picker {
  /** Draws it again, when what it lists has changed. */
  draw: () => void;
  close: () => void;
}

const EDGE = 8;
const GAP = 6;
const TALLEST = 320;

let showing: { anchor: HTMLElement; close: () => void } | null = null;

/** Opens it at a button, or closes it when it's open there. */
export function openPicker(o: {
  anchor: HTMLElement;
  /** What it's for, for a screen reader. */
  label: string;
  placeholder: string;
  /** What there is to pick, asked each time it draws: null while that's being read, a sentence when it couldn't be. */
  options: () => PickOption[] | string | null;
  pick: (option: PickOption) => void;
  /** Adds the name he typed. `free` says whether that name can be new; without it, any can. */
  add?: { row: (name: string) => string; free?: (name: string) => boolean; run: (name: string) => void };
  /** Stays open after a pick, for several in a row. */
  several?: boolean;
}): Picker | null {
  const again = showing?.anchor === o.anchor;
  showing?.close();
  if (again) return null;

  const { anchor } = o;
  const panel = document.createElement("div");
  panel.className = "fixed z-[1000] flex flex-col w-80 max-w-[calc(100vw-1rem)] bg-popover text-ink rounded-xl overflow-hidden";
  panel.style.boxShadow = "var(--popover-shadow)";
  panel.style.fontFamily = getComputedStyle(anchor).fontFamily;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", o.label);
  document.body.append(panel);

  let typed = "";
  let mark = -1; // the row Enter picks; none until he types
  let above: boolean | null = null; // the side it opened on: typing never moves it to the other one
  let tallest = 0;
  let waiting = false;
  let closed = false;

  const close = (focus = false): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("scroll", moved, true);
    window.removeEventListener("resize", resized);
    window.visualViewport?.removeEventListener("resize", resized);
    render(nothing, panel);
    panel.remove();
    if (showing?.close === dismiss) showing = null;
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const dismiss = (): void => close();
  const outside = (e: Event): void => { const path = e.composedPath(); if (!path.includes(panel) && !path.includes(anchor)) close(); };
  const moved = (e: Event): void => { if (!(e.target instanceof Node) || !panel.contains(e.target)) place(); };
  const resized = (): void => { above = null; tallest = 0; place(); }; // a phone's keyboard takes the lower half of the screen

  // It follows its button when the page moves under it, and stays inside what a phone's keyboard leaves of the screen.
  const place = (): void => {
    if (closed) return;
    if (!anchor.isConnected) { close(); return; }
    const at = anchor.getBoundingClientRect();
    const view = window.visualViewport;
    const top = (view?.offsetTop ?? 0) + EDGE;
    const bottom = (view ? view.offsetTop + view.height : window.innerHeight) - EDGE;
    const under = bottom - at.bottom - GAP, over = at.top - GAP - top;
    panel.style.minHeight = "";
    panel.style.maxHeight = `${TALLEST}px`;
    above ??= over > under && under < (waiting ? TALLEST : panel.offsetHeight);
    panel.style.maxHeight = `${Math.min(TALLEST, Math.max(120, above ? over : under))}px`;
    // Above, the field is at the far end: the height stays, so the field doesn't move while the list gets shorter.
    if (above) { tallest = Math.max(tallest, panel.offsetHeight); panel.style.minHeight = `${tallest}px`; }
    panel.style.top = above ? "" : `${at.bottom + GAP}px`;
    panel.style.bottom = above ? `${window.innerHeight - at.top + GAP}px` : "";
    panel.style.left = `${Math.max(EDGE, Math.min(at.left, window.innerWidth - panel.offsetWidth - EDGE))}px`;
  };

  interface Row { label: string; sub?: string | null; on?: boolean; group?: string; isNew?: boolean; run: () => void }
  const rows = (all: PickOption[]): Row[] => {
    const name = typed.trim();
    // The best match first, inside its own heading: the headings keep their order while he types.
    const groups = [...new Set(all.map((x) => x.group))];
    const at = (x: PickOption): number => (name && !x.group ? groups.length : groups.indexOf(x.group));
    const found: Row[] = matching(all, name).sort((a, b) => at(a) - at(b)).map((x) => ({ ...x, run: () => { if (!o.several) close(true); o.pick(x); } }));
    const { add } = o;
    if (add && name && (add.free?.(name) ?? true)) found.push({ label: add.row(name), isNew: true, run: () => { close(true); add.run(name); } });
    return found;
  };

  const draw = (): void => {
    if (closed) return;
    const all = o.options();
    const list = Array.isArray(all) ? rows(all) : [];
    waiting = all == null;
    mark = Math.min(mark, list.length - 1);
    const none = all == null ? "Loading…" : typeof all === "string" ? all
      : typed.trim() ? `Nothing matches "${typed.trim()}".` : o.add ? "Type a name to add it." : "Nothing here yet.";
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!list.length) return;
        mark = e.key === "ArrowDown" ? (mark + 1) % list.length : (mark <= 0 ? list.length : mark) - 1;
        draw();
        panel.querySelector(`#search-picker-${mark}`)?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        e.preventDefault();
        list[mark]?.run();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      } else if (e.key === "Tab") close(true);
    };
    render(html`
      <div class="flex items-center gap-2 h-9 px-3 border-b border-line text-muted shrink-0">
        <sc-icon name="lucide-search" class="text-sm shrink-0" aria-hidden="true"></sc-icon>
        <input type="text" class="flex-1 min-w-0 h-full bg-transparent text-sm text-ink placeholder:text-muted border-0 outline-none focus:outline-none focus:ring-0"
          role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="search-picker-list"
          aria-activedescendant=${mark < 0 ? nothing : `search-picker-${mark}`} aria-label=${o.label}
          placeholder=${o.placeholder} autocomplete="off" spellcheck="false" maxlength="120"
          @input=${(e: Event) => { typed = (e.target as HTMLInputElement).value; mark = typed.trim() ? 0 : -1; draw(); }} @keydown=${onKey} />
      </div>
      <ul id="search-picker-list" class="flex-1 min-h-0 overflow-y-auto p-1" role="listbox" aria-label=${o.label}
        @mousedown=${(e: Event) => e.preventDefault()}>
        ${list.map((r, i) => html`
          ${r.group === list[i - 1]?.group ? nothing : r.group
            ? html`<li role="presentation" class="px-2 pt-2 pb-1 text-xs text-muted select-none">${r.group}</li>`
            : html`<li role="presentation" class="my-1 border-t border-line"></li>`}
          <li id="search-picker-${i}" role="option" aria-selected=${!!r.on} title=${r.label}
            class="flex items-center gap-2 min-h-8 [@media(pointer:coarse)]:min-h-10 px-2 py-1.5 rounded-md cursor-pointer text-sm text-ink select-none ${i === mark ? "bg-hover" : "hover:bg-hover"}"
            @click=${r.run}>
            ${r.isNew ? html`<sc-icon name="lucide-plus" class="shrink-0 text-muted" aria-hidden="true"></sc-icon>` : nothing}
            <span class="flex-1 min-w-0">
              <span class="block truncate">${r.label}</span>
              ${r.sub ? html`<span class="block truncate text-xs text-muted">${r.sub}</span>` : nothing}
            </span>
            ${r.on ? html`<sc-icon name="lucide-check" class="shrink-0 text-accent" aria-hidden="true"></sc-icon>` : nothing}
          </li>`)}
        ${list.length ? nothing : html`<li class="px-3 py-6 text-sm text-muted text-center">${none}</li>`}
      </ul>`, panel);
    place();
  };

  draw();
  if (closed) return null;
  if (!o.several) panel.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "center" }); // what he picked before
  panel.querySelector("input")?.focus({ preventScroll: true });
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("scroll", moved, true);
  window.addEventListener("resize", resized);
  window.visualViewport?.addEventListener("resize", resized);
  showing = { anchor, close: dismiss };
  return { draw, close: dismiss };
}
