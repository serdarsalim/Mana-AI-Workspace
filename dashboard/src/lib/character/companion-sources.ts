import type { CompanionOptions } from "./companion";

/** Read existing app records in the owner's scope. Previews from the browser
 * never substitute for a missing record, and looking doesn't mark mail read. */
export function manaMessageSource(db: {
  getAgentMessage(id: number): { from_agent: string; to_agent: string; subject: string | null; body: string; created_at: number } | null;
  getMessages(thread: number): Array<{ id?: number; role: string; content: string; created_at: number }>;
}, asOwner: <T>(fn: () => T) => T): NonNullable<CompanionOptions["messageSource"]> {
  return touch => asOwner(() => {
    const match = /^(message|chat):([1-9]\d{0,11})$/.exec(touch.key ?? "");
    if (!match) return null;
    const id = Number(match[2]);
    if (match[1] === "message") {
      const m = db.getAgentMessage(id);
      return m ? `Inbox message from ${m.from_agent} to ${m.to_agent}, sent ${new Date(m.created_at * 1000).toISOString()}.\nSubject: ${m.subject || "(no subject)"}\nMessage:\n${m.body}` : null;
    }
    if (!touch.thread || !Number.isSafeInteger(touch.thread) || touch.thread <= 0) return null;
    const messages = db.getMessages(touch.thread);
    const index = messages.findIndex(m => m.id === id);
    const selected = messages[index];
    if (!selected) return null;
    const context = messages.slice(Math.max(0, index - 2), index).map(m => `${m.role}: ${m.content.slice(0, 1800)}`).join("\n");
    // Put the selected content first so the size ceiling never trims it for neighbours.
    return `Selected Workshop message (${selected.role}), sent ${new Date(selected.created_at * 1000).toISOString()}:\n${selected.content}${context ? `\nEarlier in the same thread (context only):\n${context}` : ""}`;
  });
}
