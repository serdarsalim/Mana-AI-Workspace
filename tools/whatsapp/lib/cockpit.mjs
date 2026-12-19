// The cockpit's loopback API, for what Claude may do for a chat besides its sheet (lib/actions.mjs): a task in
// The owner's week, a note with a plan; and for what went wrong, as cards in his Notifications (lib/notices.mjs).
// dashboard/src/lib/whatsapp-actions.ts answers. WA_COCKPIT_SECRET goes as
// x-mana-secret, so only an address on this machine is used: WA_COCKPIT_API, else http://127.0.0.1:7317, the
// cockpit's port on the Pro.

export const COCKPIT_API = "http://127.0.0.1:7317";
export const CALL_MS = 8000;

/** A loopback http address with no path, else the default: the secret goes with every call. */
export function cockpitApi(v) {
  const s = String(v ?? "").trim().replace(/\/+$/, "");
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(s) ? s : COCKPIT_API;
}

/**
 * → { task(body), note(body), notify(body), clear(body) }, each the cockpit's answer, or a throw whose message says
 * why for the log and the ping. retry: true on the error when trying again may help (no answer in time, nothing
 * listening, a 5xx while the cockpit restarts); a 4xx won't get better.
 */
export function cockpitClient({ api = COCKPIT_API, secret, fetch: get = globalThis.fetch, timeoutMs = CALL_MS }) {
  const post = async (path, body) => {
    let r;
    try {
      r = await get(`${api}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-mana-secret": secret },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const why = e?.name === "TimeoutError" ? `no answer in ${timeoutMs / 1000}s` : e?.cause?.code || e?.message || String(e);
      throw Object.assign(new Error(`the cockpit didn't answer (${why})`), { retry: true });
    }
    let data = null;
    try { data = await r.json(); } catch { /* not JSON */ }
    if (!r.ok || data?.ok !== true) {
      throw Object.assign(new Error(`the cockpit said ${r.status}${data?.error ? `: ${String(data.error).slice(0, 200)}` : ""}`), { retry: r.status >= 500 });
    }
    return data;
  };
  return {
    task: (body) => post("/api/whatsapp/actions/task", body),
    note: (body) => post("/api/whatsapp/actions/note", body),
    notify: (body) => post("/api/whatsapp/actions/notify", body),
    clear: (body) => post("/api/whatsapp/actions/clear", body),
  };
}
