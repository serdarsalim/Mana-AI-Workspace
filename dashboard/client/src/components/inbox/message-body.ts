// Message bodies load on demand. The cockpit's inbox lists ask /api/inbox for
// lean=1 (no bodies, ~700KB lighter across the history) and fetch one body
// here when a message is expanded. Bodies never change after send, so one
// module-level cache serves the Inbox tab and the Office detail view alike.

const cache = new Map<number, string>();
const inflight = new Map<number, Promise<string | null>>();

export function cachedMessageBody(id: number): string | undefined {
  return cache.get(id);
}

export function loadMessageBody(id: number): Promise<string | null> {
  const hit = cache.get(id);
  if (hit != null) return Promise.resolve(hit);
  let p = inflight.get(id);
  if (!p) {
    p = fetch(`/api/inbox/${id}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ message: { body: string } }>) : null))
      .then((j) => {
        const body = j?.message.body ?? null;
        if (body != null) cache.set(id, body);
        return body;
      })
      .catch(() => null)
      .finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}
