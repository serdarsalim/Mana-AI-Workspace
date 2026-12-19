// Chat actions shared by the sidebar's right-click menu and the title bar's ▾
// menu: the Pin / Rename / Delete menu items, and the delete confirmation,
// which mounts on <body> so it works whichever of the two asked for it.

import { html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import type { ThreadRow } from "@shared/types";
import { ownerTimeZone } from "@/lib/owner-time";

/** A chat's title, or its start time when it has none yet. */
export function threadLabel(t: Pick<ThreadRow, "title" | "started_at">): string {
  if (t.title) return t.title;
  return new Date(t.started_at * 1000).toLocaleString("en-CA", {
    hour12: false, timeZone: ownerTimeZone(), month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export type ChatAction = "pin" | "rename" | "delete";

export function chatMenuItems(t: ThreadRow, run: (action: ChatAction) => void) {
  const pinned = t.pinned_at != null;
  return html`
    <button type="button" role="menuitem" @click=${() => run("pin")}>
      <sc-icon name=${pinned ? "lucide-pin-off" : "lucide-pin"}></sc-icon>${pinned ? "Unpin" : "Pin"}
    </button>
    <button type="button" role="menuitem" @click=${() => run("rename")}>
      <sc-icon name="lucide-pencil"></sc-icon>Rename
    </button>
    <hr />
    <button type="button" role="menuitem" class="is-danger" @click=${() => run("delete")}>
      <sc-icon name="lucide-trash-2"></sc-icon>Delete
    </button>`;
}

export function togglePin(t: ThreadRow): Promise<void> {
  return manaStore.getState().pinThread(t.id, t.pinned_at == null).catch((err) => {
    // eslint-disable-next-line no-console
    console.warn("[chat] pin failed", err);
  });
}

export async function renameChat(t: ThreadRow, value: string): Promise<void> {
  const title = value.replace(/\s+/g, " ").trim();
  if (!title || title === t.title) return;
  await manaStore.getState().renameThread(t.id, title).catch((err) => {
    // eslint-disable-next-line no-console
    console.warn("[chat] rename failed", err);
  });
}

/** Asks before deleting; the chat goes only on "Delete". */
export function confirmDeleteChat(t: ThreadRow): void {
  const el = document.createElement("chat-delete-dialog");
  el.thread = t;
  document.body.append(el);
}

@customElement("chat-delete-dialog")
export class ChatDeleteDialog extends TailwindElement {
  @property({ attribute: false }) thread: ThreadRow | null = null;
  @state() private deleting = false;

  private close(): void {
    if (!this.deleting) this.remove();
  }

  private async doDelete(): Promise<void> {
    if (!this.thread || this.deleting) return;
    this.deleting = true;
    try {
      await manaStore.getState().deleteThread(this.thread.id);
      this.remove();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn("[chat] delete failed", err);
      this.deleting = false;
    }
  }

  override render() {
    const t = this.thread;
    return html`<sc-dialog label="Delete this chat?" open @sc-hide=${this.close}>
      <p class="text-muted leading-relaxed">“${t ? threadLabel(t) : ""}” and all its messages will be deleted. This can't be undone.</p>
      <div slot="footer" class="flex justify-end gap-2">
        <button type="button" class="px-3 py-1.5 rounded-md text-sm border border-line hover:bg-hover" @click=${this.close}>Cancel</button>
        <button type="button" class="px-3 py-1.5 rounded-md text-sm text-white bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-60" ?disabled=${this.deleting} @click=${() => void this.doDelete()}>
          ${this.deleting ? "Deleting…" : "Delete"}
        </button>
      </div>
    </sc-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-delete-dialog": ChatDeleteDialog;
  }
}
