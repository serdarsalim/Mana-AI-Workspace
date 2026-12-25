// An app's icon as a Mac shows it: its art on a white rounded tile, or its line icon on a coloured one.

import { html } from "lit";
import { appIconSrc } from "@/lib/app-icons";
import { tileColour } from "@/lib/app-list";

export function appTile(name: string, icon: string) {
  const art = appIconSrc(name);
  return art
    ? html`<span class="mana-tile is-art"><img src=${art} alt="" draggable="false" /></span>`
    : html`<span class="mana-tile" data-colour=${tileColour(name)}><sc-icon name="lucide-${icon}"></sc-icon></span>`;
}
