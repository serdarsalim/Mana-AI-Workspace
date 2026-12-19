// Whether the user is working in the chat pane: their last click or focus
// landed inside it. Keyboard events don't say this on their own, because a
// click on a chat message leaves focus on the page body, so shortcuts that
// other panes share (Cmd+N) check here before taking the key.

let inChat = false;
let listening = false;

function track(e: Event): void {
  inChat = e.composedPath().some((n) => n instanceof Element && n.classList.contains("mana-chat-card"));
}

export function chatPaneActive(): boolean {
  if (!listening && typeof document !== "undefined") {
    listening = true;
    document.addEventListener("pointerdown", track, true);
    document.addEventListener("focusin", track, true);
  }
  return inChat;
}
