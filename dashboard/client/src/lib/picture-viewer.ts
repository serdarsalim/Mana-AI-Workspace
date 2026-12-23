// A picture on its own, over the page: the cockpit chat's, a WhatsApp message's, one in the Notes library. Never open
// a picture as its own page: in the installed app that page has no close and no back button. The X, a click anywhere,
// Escape and the Back button (or a phone's back swipe) all return to where you were. It mounts on <body> as a modal
// <dialog>, so no pane's scrolling clips it and focus goes back to the picture that opened it.

import { html, render } from "lit";
import "@/components/ui/sc-icon";

const isOpenEntry = () => Boolean((history.state as { picture?: boolean } | null)?.picture);

export function openPicture(url: string, alt = ""): void {
  if (!url) return;
  const dialog = document.createElement("dialog");
  dialog.className = "picture-viewer";
  dialog.setAttribute("aria-label", alt || "Picture");
  const settled = (state: "loaded" | "failed") => () => { dialog.dataset.state = state; };
  render(html`
    <img src=${url} alt=${alt} @load=${settled("loaded")} @error=${settled("failed")} />
    <p class="picture-viewer-wait" role="status">Loading…</p>
    <p class="picture-viewer-failed" role="alert">This picture couldn't be loaded.</p>
    <button type="button" class="picture-viewer-close" aria-label="Close"><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>`, dialog);

  const onBack = () => dialog.close();
  // The second click of a double-click that opened the picture must not close it.
  dialog.addEventListener("click", (e) => { if (e.detail < 2) dialog.close(); });
  // Escape closes the picture only, not what is open under it.
  dialog.addEventListener("keydown", (e) => e.stopPropagation());
  dialog.addEventListener("close", () => {
    window.removeEventListener("popstate", onBack);
    dialog.remove();
    if (isOpenEntry()) history.back();
  });

  document.body.appendChild(dialog);
  dialog.showModal();
  history.pushState({ ...(history.state as object | null), picture: true }, "");
  window.addEventListener("popstate", onBack);
}

/** For a link around a picture: a plain click opens the viewer; Cmd-click and the like still open the file itself. */
export function openPictureOnClick(e: MouseEvent, url: string, alt = ""): void {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  openPicture(url, alt);
}
