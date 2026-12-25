// The names of his WhatsApp chats, for @name in a row (lib/chat-mentions.ts). Asked for once, the first time a row
// with an @ is drawn, so a page without one costs no request; rows hear CHAT_NAMES_EVENT and draw again.
// The public website has no WhatsApp, and a member without it gets no names: an @ stays text there.

export const CHAT_NAMES_EVENT = "mana-chat-names";

let names: readonly string[] = [];
let asked = false;

interface NamedChat { name?: unknown }

function load(): void {
  asked = true;
  if (import.meta.env.VITE_DEMO) return;
  void fetch("/api/whatsapp/groups")
    .then((r) => (r.ok ? (r.json() as Promise<{ groups?: NamedChat[]; sendTo?: NamedChat[] }>) : null))
    .then((f) => {
      const all = [...(f?.groups ?? []), ...(f?.sendTo ?? [])].map((c) => c?.name).filter((n): n is string => typeof n === "string" && !!n.trim());
      names = [...new Set(all)];
      if (names.length) window.dispatchEvent(new Event(CHAT_NAMES_EVENT));
    })
    .catch(() => { /* an @ stays text */ });
}

/** His chats' names as known now: empty until the first answer. */
export function chatNames(): readonly string[] {
  if (!asked) load();
  return names;
}
