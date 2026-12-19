// Local types for the chat pane components. Most shapes flow from
// @shared/types; these cover the in-flight UI-only state (tray entries,
// live mentor message bubble, etc.).

import type { Attachment } from "@shared/types";

/**
 * One pending upload in the composer's attachment tray. `uploaded` flips true
 * once /api/upload returns; until then the chip renders with a spinner state.
 * `ephemeral` — when true the server deletes the file after the turn and never
 * persists it to history. Chat attachments are persistent now (false), so they
 * stay in the transcript; the flag is retained for any caller wanting the old
 * throwaway behavior.
 */
export interface TrayAttachment {
  localId: string;
  /** Source File — present for newly-attached items, omitted for queue-replayed
   *  items that were already uploaded on the original turn. */
  file?: File;
  /** Data URL preview — present for newly-attached items, omitted on replay. */
  dataUrl?: string;
  uploaded: boolean;
  ephemeral: boolean;
  path?: string;
  url?: string;
}

/** Send-payload shape we hand to streamChat, derived from a TrayAttachment. */
export interface SendAttachment {
  path: string;
  url: string;
  ephemeral: boolean;
}

/** Attachment as persisted alongside a message (read-back from server). */
export type MessageAttachment = Attachment;
