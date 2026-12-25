// What a chat message may attach, by who sends it.
//
// The owner's client names a file by its path and his chat opens it. Anybody else's attachment has to be a file the
// cockpit stored itself (POST /api/upload). A path of their choosing would be read for them: a spreadsheet is pasted
// into the message as text, and the circle keeper's set-photo copies the last attached file into a contact. Their
// chat has no tool that opens a picture or a PDF (chat-start.ts), so those go along as a line that says so, never as
// a path. Why: docs/decisions/0077-a-members-chat-has-nothing-of-the-machine.md.
import path from "node:path";
import { isOwnerOperator } from "./chat-start";

/** One attachment of a chat message, as the client sends it. */
export interface ChatAttachment { path: string; url?: string; ephemeral?: boolean }

/** How the cockpit names an upload: a UUID and the extension it stored. */
const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|jpeg|webp|gif|heic|pdf|xlsx|xls|csv)$/;

/** The upload a path names: a file named as the cockpit names uploads, straight in the uploads folder (kept) or its
 *  tmp/ (pasted, deleted after the turn). null for anything else. Its address and whether it is kept come from where
 *  it lies, never from the caller. */
export function storedUpload(candidate: unknown, uploadDir: string): Required<ChatAttachment> | null {
  if (typeof candidate !== "string") return null;
  const name = path.basename(candidate);
  if (!STORED_NAME.test(name)) return null;
  const kept = path.resolve(uploadDir);
  // The whole path has to be the one the cockpit wrote, letter for letter: no "..", no other spelling of it.
  if (candidate === path.join(kept, name)) return { path: candidate, url: `/api/uploads/${name}`, ephemeral: false };
  if (candidate === path.join(kept, "tmp", name)) return { path: candidate, url: `/api/uploads/tmp/${name}`, ephemeral: true };
  return null;
}

/** The attachments a message carries. The owner's: what his client sent. Anybody else's: the uploads their paths
 *  name, or null when one of them names anything else, and the message is refused. */
export function chatAttachments(sent: unknown, operator: unknown, uploadDir: string): ChatAttachment[] | null {
  const named = (Array.isArray(sent) ? sent : [])
    .filter((a): a is ChatAttachment => !!a && typeof a === "object" && typeof (a as { path?: unknown }).path === "string");
  if (isOwnerOperator(operator)) return named;
  const stored = named.map((a) => storedUpload(a.path, uploadDir));
  return stored.every((a): a is Required<ChatAttachment> => a !== null) ? stored : null;
}

/** What stands in the message for its pictures and PDFs: the owner's as @paths his chat opens, anybody else's as one
 *  line that says the chat can't open them. */
export function attachmentLines(files: ChatAttachment[], operator: unknown): string {
  if (isOwnerOperator(operator)) return files.map((a) => `@${a.path}`).join("\n");
  if (!files.length) return "";
  return files.length === 1
    ? "[A picture or PDF is attached. You can't open files in this chat, so say that you can't see it.]"
    : `[${files.length} pictures or PDFs are attached. You can't open files in this chat, so say that you can't see them.]`;
}

/** The file the circle keeper's set-photo may copy into a contact: the owner's last attached file as it is, anybody
 *  else's only when it is an upload the cockpit stored. */
export function photoToSet(lastAttached: string | null, isOwner: boolean, uploadDir: string): string | null {
  if (!lastAttached) return null;
  if (isOwner === true) return lastAttached;
  return storedUpload(lastAttached, uploadDir)?.path ?? null;
}
