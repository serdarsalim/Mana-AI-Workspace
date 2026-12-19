// Selection formatting follows the existing Notes toolbar's controls and portal
// treatment. It never participates in the document's layout.
import { getMarkRange, type Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

export function attachTextToolbar(editor: Editor): void {
  const toolbar = document.createElement("div");
  toolbar.className = "notes-text-controls fixed z-[100] flex flex-wrap items-center gap-0.5 rounded-xl border border-line bg-surface text-ink p-1 shadow-lg";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Quick text formatting");
  toolbar.style.width = "max-content";
  toolbar.style.maxWidth = "calc(100vw - 16px)";
  let frame = 0;
  let selecting = false;
  let dismissed: string | null = null;
  let destroyed = false;
  const selectionKey = () => `${editor.state.selection.from}:${editor.state.selection.to}`;
  const hide = () => { toolbar.remove(); if (editingLink) closeLink(); };
  const dismiss = () => { dismissed = selectionKey(); hide(); };
  const buttons: Array<{ element: HTMLButtonElement; active: () => boolean }> = [];
  const addButton = (label: string, glyph: string, active: () => boolean, run: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "flex items-center justify-center w-8 h-8 shrink-0 rounded-md text-sm text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent";
    button.setAttribute("aria-label", label);
    const icon = glyph.startsWith("align-") || glyph === "link";
    const symbol = document.createElement(icon ? "sc-icon" : glyph);
    if (icon) {
      symbol.setAttribute("name", `lucide-${glyph}`);
      symbol.className = "w-4 h-4";
      symbol.setAttribute("aria-hidden", "true");
    } else symbol.textContent = { b: "B", i: "I", u: "U" }[glyph] ?? "";
    button.appendChild(symbol);
    // Keep the exact text range selected while the pointer uses a command.
    button.addEventListener("pointerdown", event => event.preventDefault());
    button.addEventListener("click", () => { run(); schedule(); });
    toolbar.appendChild(button);
    buttons.push({ element: button, active });
  };
  addButton("Bold", "b", () => editor.isActive("bold"), () => { editor.chain().focus().toggleBold().run(); });
  addButton("Italic", "i", () => editor.isActive("italic"), () => { editor.chain().focus().toggleItalic().run(); });
  addButton("Underline", "u", () => editor.isActive("underline"), () => { editor.chain().focus().toggleUnderline().run(); });
  // Lean on purpose (2026-12-06): no strikethrough, right or justified text.
  for (const align of ["left", "center"]) {
    addButton(`Align ${align}`, `align-${align}`,
      () => editor.isActive({ textAlign: align }) || (align === "left" && !editor.getAttributes("paragraph").textAlign && !editor.getAttributes("heading").textAlign),
      () => { editor.chain().focus().setTextAlign(align).run(); });
  }
  addButton("Link", "link", () => editor.isActive("link"), () => openLink());

  // The link editor replaces the buttons: two rows, the link's text and its address.
  // Enter saves, an empty address removes the link, Escape goes back.
  const linkForm = document.createElement("form");
  linkForm.className = "flex flex-col gap-1 p-1";
  const field = (label: string, placeholder: string) => {
    const row = document.createElement("label");
    row.className = "flex items-center gap-2";
    const name = document.createElement("span");
    name.textContent = label;
    name.className = "w-9 shrink-0 text-xs text-muted";
    const input = document.createElement("input");
    input.type = "text";
    input.spellcheck = false;
    input.placeholder = placeholder;
    input.className = "w-72 h-8 px-2 rounded-md border border-line bg-transparent text-sm text-ink outline-none focus:border-accent placeholder:text-muted";
    row.append(name, input);
    linkForm.appendChild(row);
    return input;
  };
  const textInput = field("Text", "What the link says");
  const linkInput = field("Link", "Paste a link, or #/tools/quran");
  linkInput.inputMode = "url";
  const actions = document.createElement("div");
  actions.className = "flex justify-end gap-1";
  const linkRemove = document.createElement("button");
  linkRemove.type = "button";
  linkRemove.textContent = "Remove link";
  linkRemove.className = "h-7 px-2 rounded-md text-xs text-muted hover:bg-hover hover:text-ink";
  const linkSave = document.createElement("button");
  linkSave.type = "submit";
  linkSave.textContent = "Save";
  linkSave.className = "h-7 px-3 rounded-md text-xs font-medium bg-accent text-white hover:opacity-90";
  actions.append(linkRemove, linkSave);
  linkForm.appendChild(actions);
  // A submit button must not take the editor's selection away before it runs.
  for (const b of [linkRemove, linkSave]) b.addEventListener("pointerdown", event => event.preventDefault());

  let editingLink = false;
  let range = { from: 0, to: 0 };
  const closeLink = () => {
    editingLink = false;
    linkForm.remove();
    for (const { element } of buttons) element.hidden = false;
  };
  const openLink = () => {
    const { state } = editor;
    const { from, to } = state.selection;
    range = (editor.isActive("link") && getMarkRange(state.doc.resolve(from), state.schema.marks.link!)) || { from, to };
    editingLink = true;
    for (const { element } of buttons) element.hidden = true;
    textInput.value = state.doc.textBetween(range.from, range.to, " ");
    linkInput.value = editor.getAttributes("link").href ?? "";
    linkRemove.hidden = !editor.isActive("link");
    toolbar.appendChild(linkForm);
    schedule();
    requestAnimationFrame(() => { linkInput.focus(); linkInput.select(); });
  };
  const saveLink = (raw: string) => {
    const typed = raw.trim();
    // A link into Mana itself (#/tools/quran) stays as typed, so it works on the public site too.
    const href = !typed ? "" : /^([a-z][a-z0-9+.-]*:|[#/])/i.test(typed) ? typed : `https://${typed}`;
    const before = editor.state.doc.textBetween(range.from, range.to, " ");
    const text = textInput.value.trim() || before || href;
    let chain = editor.chain().focus();
    // New words replace the old ones; unchanged words keep their bold or italics.
    if (text !== before) {
      chain = chain.insertContentAt(range, { type: "text", text });
      range = { from: range.from, to: range.from + text.length };
    }
    chain = chain.setTextSelection(range);
    (href ? chain.setLink({ href }) : chain.unsetLink()).run();
    closeLink();
  };
  linkForm.addEventListener("submit", (event) => { event.preventDefault(); saveLink(linkInput.value); });
  linkRemove.addEventListener("click", () => saveLink(""));

  const paint = () => {
    frame = 0;
    if (destroyed || editor.isDestroyed) return;
    const { selection, doc } = editor.state;
    const inToolbar = toolbar.contains(document.activeElement);
    if (selecting || !editor.isEditable || !(selection instanceof TextSelection) || selection.empty
      || !doc.textBetween(selection.from, selection.to, " ").trim()
      || (!editor.isFocused && !inToolbar) || dismissed === selectionKey()) { hide(); return; }
    const range = document.getSelection();
    let rect: DOMRect | null = null;
    if (range?.rangeCount && editor.view.dom.contains(range.anchorNode) && editor.view.dom.contains(range.focusNode)) {
      rect = Array.from(range.getRangeAt(0).getClientRects()).find(r => r.width > 0 && r.height > 0) ?? null;
    }
    if (!rect) {
      const coords = editor.view.coordsAtPos(selection.from);
      rect = new DOMRect(coords.left, coords.top, coords.right - coords.left, coords.bottom - coords.top);
    }
    if (rect.bottom <= 0 || rect.top >= innerHeight) { hide(); return; }
    for (const { element, active } of buttons) {
      const pressed = active();
      element.setAttribute("aria-pressed", String(pressed));
      element.classList.toggle("bg-accent-soft", pressed);
      element.classList.toggle("text-accent", pressed);
      element.classList.toggle("text-ink", !pressed);
    }
    toolbar.style.fontFamily = getComputedStyle(editor.view.dom).fontFamily;
    if (!toolbar.isConnected) document.body.appendChild(toolbar);
    const bounds = toolbar.getBoundingClientRect();
    toolbar.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - bounds.width / 2, innerWidth - bounds.width - 8))}px`;
    const top = rect.top - bounds.height - 8;
    toolbar.style.top = `${Math.max(8, Math.min(top >= 8 ? top : rect.bottom + 8, innerHeight - bounds.height - 8))}px`;
  };
  function schedule() {
    if (!destroyed && !frame) frame = requestAnimationFrame(paint);
  }
  const onSelection = () => { if (dismissed !== selectionKey()) dismissed = null; schedule(); };
  const onTransaction = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
    if (transaction.getMeta("preventUpdate")) dismiss();
    else schedule();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!(event.target instanceof Node) || toolbar.contains(event.target)) return;
    if (editor.view.dom.contains(event.target)) { selecting = true; dismissed = null; hide(); }
    else dismiss();
  };
  const onPointerUp = () => { if (selecting) { selecting = false; schedule(); } };
  const onScroll = (event: Event) => { if (!(event.target instanceof Node) || !toolbar.contains(event.target)) dismiss(); };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && toolbar.isConnected) {
      const hadFocus = toolbar.contains(document.activeElement);
      event.preventDefault(); dismiss();
      if (hadFocus) editor.commands.focus(undefined, { scrollIntoView: false });
    } else if (event.altKey && event.key === "F10" && editor.isFocused) {
      event.preventDefault(); dismissed = null; paint(); buttons[0]?.element.focus();
    } else if (toolbar.contains(document.activeElement) && !linkForm.contains(document.activeElement) && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const index = buttons.findIndex(({ element }) => element === document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.element.focus();
    }
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", onPointerUp, true);
  document.addEventListener("scroll", onScroll, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", dismiss);
  editor.on("selectionUpdate", onSelection);
  editor.on("transaction", onTransaction);
  editor.on("focus", schedule);
  editor.on("blur", schedule);
  editor.on("destroy", () => {
    destroyed = true;
    if (frame) cancelAnimationFrame(frame);
    hide();
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("pointercancel", onPointerUp, true);
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", dismiss);
  });
}
