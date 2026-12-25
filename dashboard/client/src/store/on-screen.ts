import { manaStore } from "./mana-store";

const said = new Map<string, string>();

/** Tells Mana what a page has open ("this person", "this project"), for a page that works it out on every render. */
export function sayOnScreen(tool: string, summary: string): void {
  const open = manaStore.getState().viewContext;
  // Said already, and the page in front, if it's this one, still says so.
  if (said.get(tool) === summary && (open?.tool !== tool || open.summary === summary)) return;
  said.set(tool, summary);
  manaStore.getState().setViewContext({ tool, summary });
}

/** A name as it goes into that line: other people choose some of them, so one short line with nothing that reads as markup. */
export const onScreenName = (name: string): string => name.replace(/[\s<>"]+/g, " ").trim().slice(0, 80);
