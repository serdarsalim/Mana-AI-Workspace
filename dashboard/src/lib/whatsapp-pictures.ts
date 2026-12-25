// The photos people send on WhatsApp, shown to the Claude that answers: in the owner's own chat with Mana
// (whatsapp-assistant.ts) and in a room (whatsapp-room.ts). A message says which file it carries (picture, whatsapp-actions.ts).
// The file is fetched from the watcher that read the chat and made small, and it goes along inside the message to Claude
// (mentor.ts, images). Claude gets no tool to open one with, so a room stays as closed as it is without them.
//
// One turn shows PICTURES at most: first those in the messages it answers, then the others Claude reads, each time the
// newest. Every photo has a name, "Photo 1" and on in the order of the messages, and the message that carries it says so.
// One that's left out for the limit says that, and one that can't be had reads as one Mana can't see. None of it fails the
// turn.
import { imageForClaude } from "./image-storage";
import type { TurnImage } from "./mentor";
import type { Picture } from "./whatsapp-actions";

/** Photos in one turn. At 1568 px one costs about 2,400 tokens, a square one 3,100. */
export const PICTURES = 4;

// How the watcher marks a photo it sends along, and one Mana can't see (tools/whatsapp/lib/attachments.mjs standIn).
const SENT = "[a photo]";
const UNSEEN = "[a photo, which Mana can't see yet]";
const LEFT_OUT = `[a photo, not shown to you: ${PICTURES} at a time is the most]`;

interface Message { id: string; text: string; picture?: Picture }
export interface WithPhotos<M> { messages: M[]; images: TurnImage[] }

/** The keys of the photos to show, those the turn can't do without first. asked: the message is one it answers. */
export function photosToShow<M extends Message>(messages: M[], asked: (m: M) => boolean): string[] {
  const newest = messages.filter((m) => m.picture).reverse();
  return [...new Set([...newest.filter(asked), ...newest.filter((m) => !asked(m))].map((m) => m.picture!.key))].slice(0, PICTURES);
}

/** The messages as Claude reads them, and the photos that go along in the order their texts name them. Never throws.
 *  among: the messages Claude reads, when that isn't all of them. fetch: a photo's file by its key. */
export async function withPhotos<M extends Message>(messages: M[], o: { asked: (m: M) => boolean; among?: M[]; fetch: (key: string) => Promise<Buffer> }): Promise<WithPhotos<M>> {
  const among = o.among ?? messages;
  const picked = photosToShow(among, o.asked);
  const seen = new Map<string, Omit<TurnImage, "name">>();
  await Promise.all(picked.map(async (key) => {
    try {
      const { buf, type } = await imageForClaude(await o.fetch(key));
      seen.set(key, { type, data: buf.toString("base64") });
    } catch (e) { console.error(`[whatsapp:pictures] a photo can't be shown: ${e instanceof Error ? e.message : String(e)}`); }
  }));
  const shown = [...new Set(among.map((m) => m.picture?.key ?? ""))].filter((key) => seen.has(key));
  const name = (key: string): string => `Photo ${shown.indexOf(key) + 1}`;
  const line = (key: string): string => (seen.has(key) ? `[a photo, shown to you as ${name(key)}]` : picked.includes(key) ? UNSEEN : LEFT_OUT);
  return {
    messages: messages.map((m) => (m.picture ? { ...m, text: [line(m.picture.key), m.text.startsWith(SENT) ? m.text.slice(SENT.length).trimStart() : m.text].filter(Boolean).join("\n") } : m)),
    images: shown.map((key) => ({ name: name(key), ...seen.get(key)! })),
  };
}
