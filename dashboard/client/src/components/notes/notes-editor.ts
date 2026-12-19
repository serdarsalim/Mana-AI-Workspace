// Notes editor — TipTap wiring for the WYSIWYG notes pane.
//
// Source of truth is Markdown (Notes/*.md in the vault); tiptap-markdown
// round-trips it. Images are the one exception: when an image carries a
// width or alignment (which plain Markdown can't express) it serializes as
// an inline <img> tag — still valid Markdown, still greppable.

import { Editor, Extension, getHTMLFromFragment } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Fragment, type Node as ProseNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { ResizableImage, captureImageReplacement, type ImageReplacement, type ImageAlign } from "./notes-image";
export type { ImageAlign, ImageReplacement } from "./notes-image";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TextAlign from "@tiptap/extension-text-align";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Underline from "@tiptap/extension-underline";
import { Markdown } from "tiptap-markdown";
import { attachTextToolbar } from "./notes-text-toolbar";

/** A paragraph set entirely in italics reads as the article's lede, as on the
 *  blog. A view-only class, so the Markdown stays plain *italic*. */
const ItalicLede = Extension.create({
  name: "italicLede",
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        decorations(state) {
          const decos: Decoration[] = [];
          state.doc.forEach((node, offset) => {
            if (node.type.name !== "paragraph" || !node.textContent.trim()) return;
            let italic = true;
            node.forEach((child) => {
              if (child.isText && child.text?.trim() && !child.marks.some((m) => m.type.name === "italic")) italic = false;
            });
            if (italic) decos.push(Decoration.node(offset, offset + node.nodeSize, { class: "notes-lede" }));
          });
          return DecorationSet.create(state.doc, decos);
        },
      },
    })];
  },
});

export interface NotesEditorOpts {
  host: HTMLElement;
  /** Uploads an image File to the library, resolves to its served URL and name. */
  uploadImage: (file: File) => Promise<{ url: string; alt: string }>;
  onReplaceImage?: (target: ImageReplacement) => void;
  onUpdate: () => void;
  /** Fires on any transaction (for toolbar active-state refresh). */
  onTransaction: () => void;
  /** Fires when the text selection changes; empty string = collapsed. */
  onSelection: (text: string) => void;
}

export function createNotesEditor(opts: NotesEditorOpts): Editor {
  // at: document position for a drop (where the pointer let go); a paste goes
  // to the cursor. Clamped, since the doc may have changed during the upload.
  const handleFiles = (files: File[], editor: Editor, at?: number): boolean => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return false;
    const target = at == null && editor.isActive("image") ? captureImageReplacement(editor) : null;
    if (target) {
      void opts.uploadImage(images[0]!).then(({ url, alt }) => target.replace({ src: url, alt })).catch(() => target.release());
      return true;
    }
    // A pending upload belongs to the document in which it started.
    let active = true;
    const onReset = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
      if (transaction.getMeta("preventUpdate")) active = false;
    };
    editor.on("transaction", onReset);
    let remaining = images.length;
    for (const f of images) {
      void opts.uploadImage(f).then(({ url, alt }) => {
        if (!active || editor.isDestroyed) return;
        const node = { type: "image", attrs: { src: url, alt } };
        if (at == null) editor.chain().focus().insertContent(node).run();
        else editor.chain().focus().insertContentAt(Math.min(at, editor.state.doc.content.size), node).run();
      }).catch(() => { /* the notes pane shows upload errors */ }).finally(() => {
        if (--remaining === 0) editor.off("transaction", onReset);
      });
    }
    return true;
  };

  let linkTimer = 0;
  const editor: Editor = new Editor({
    element: opts.host,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      Underline,
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Link.configure({ openOnClick: false, autolink: true }),
      ResizableImage.configure({ onReplace: opts.onReplaceImage ?? null }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableCell,
      TableHeader,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Placeholder.configure({ placeholder: "Write, paste an image, or ask Mana to draft something…" }),
      Markdown.configure({ html: true, linkify: true, transformPastedText: true }),
      ItalicLede,
    ],
    editorProps: {
      attributes: { class: "notes-prose" },
      // A click on a link opens it in a new tab, as in Apple Notes (2026-12-06);
      // a link into Mana itself (#/tools/quran) opens in place. A double-click selects
      // the link instead, so the selection bar's Link button can change it.
      handleClick: (_view, _pos, event): boolean => {
        if (event.button !== 0 || event.shiftKey || event.detail > 1) return false;
        const a = (event.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
        const raw = a?.getAttribute("href") ?? "";
        if (!a || !/^(https?:|mailto:|#)/i.test(raw)) return false;
        clearTimeout(linkTimer);
        linkTimer = window.setTimeout(() => {
          if (raw.startsWith("#")) location.hash = raw;
          else window.open(a.href, "_blank", "noopener,noreferrer");
        }, 250);
        return true;
      },
      handleDoubleClick: (): boolean => { clearTimeout(linkTimer); return false; },
      handlePaste: (_view, event): boolean => {
        const data = event.clipboardData;
        if (!data) return false;
        // Copying Word or spreadsheet text also puts a picture of it on the
        // clipboard; the person meant the text, so text wins.
        if (!editor.isActive("image") && (data.getData("text/plain") ?? "").trim()) return false;
        const files: File[] = [];
        for (const it of data.items) {
          if (it.type.startsWith("image/")) {
            const f = it.getAsFile();
            if (f) files.push(f);
          }
        }
        return files.length ? handleFiles(files, editor) : false;
      },
      handleDrop: (view, event) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length) return false;
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        return handleFiles(files, editor, at);
      },
    },
    onUpdate: () => opts.onUpdate(),
    onTransaction: () => opts.onTransaction(),
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to } = ed.state.selection;
      opts.onSelection(from === to ? "" : ed.state.doc.textBetween(from, to, "\n"));
    },
  });
  // Markdown has no block alignment. Keep aligned blocks as HTML, including
  // their inline marks, so autosave, reload and publishing use the same source.
  for (const name of ["paragraph", "heading"]) {
    const extension = editor.extensionManager.extensions.find(e => e.name === name)!;
    extension.storage ??= {};
    extension.storage.markdown = {
      serialize(state: { write: (text: string) => void; renderInline: (node: ProseNode) => void; closeBlock: (node: ProseNode) => void }, node: ProseNode) {
        if (node.attrs.textAlign) {
          state.write(getHTMLFromFragment(Fragment.from(node), editor.schema));
        } else {
          if (name === "heading") state.write("#".repeat(node.attrs.level) + " ");
          state.renderInline(node);
        }
        state.closeBlock(node);
      },
    };
  }
  attachTextToolbar(editor);
  return editor;
}

export function getMarkdown(editor: Editor): string {
  return (editor.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
}

/** Replace content without recording an undo step or firing onUpdate-as-dirty. */
export function setMarkdown(editor: Editor, md: string): void {
  editor.commands.setContent(md, false);
}

/** Blank note whose first line is an H1: the title the list and filename come from. */
export function startTitledNote(editor: Editor): void {
  editor.commands.setContent({ type: "doc", content: [{ type: "heading", attrs: { level: 1 } }] }, false);
}

/** No text and no images: what "empty" means when creating or dropping a note. */
export function isBlankNote(editor: Editor): boolean {
  if (editor.state.doc.textContent.trim()) return false;
  let image = false;
  editor.state.doc.descendants((n) => {
    if (n.type.name === "image") image = true;
    return !image;
  });
  return !image;
}

/** Set alignment on the selected image (no-op when no image is selected). */
export function alignSelectedImage(editor: Editor, align: ImageAlign): boolean {
  if (!editor.isActive("image")) return false;
  return editor.chain().focus().updateAttributes("image", { align }).run();
}
