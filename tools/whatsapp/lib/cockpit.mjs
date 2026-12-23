// The cockpit's loopback API: a task in the owner's week and a note with a plan (lib/actions.mjs), his projects and a look
// into one's code or a brief to it (lib/looks.mjs), cards in his Notifications for what went wrong (lib/notices.mjs), and
// the turns that answer a chat: his own assistant's (lib/assistant.mjs), and a room's for everybody else (lib/replies.mjs).
// dashboard/src/lib/whatsapp-actions.ts answers. WA_COCKPIT_SECRET goes as
// x-mana-secret, so only an address on this machine is used: WA_COCKPIT_API, else http://127.0.0.1:7317, the
// cockpit's port on the Pro.

import { createHash } from "node:crypto";

export const COCKPIT_API = "http://127.0.0.1:7317";
export const CALL_MS = 8000;
export const TOLD_MS = 95_000; // it reads the instructions with Claude before it answers
export const ASSISTANT_MS = 5 * 60_000; // a turn that answers: the cockpit itself gives up at 4 minutes
// A look: the cockpit gives up at 10. fetch waits 5 for an answer's first byte, which then counts as no answer: asked again
// with the same key, the cockpit goes on waiting for the same look.
export const LOOK_MS = 12 * 60_000;

/** What a turn is known by at the cockpit, which runs no key twice: its chat and the last message it answers. */
export function turnKey(chat, id) {
  const key = `${chat}#${id}`;
  return key.length <= 200 && !/[\u0000-\u001f\u007f]/.test(key) ? key : `chat#${createHash("sha256").update(key).digest("hex")}`;
}

/** A loopback http address with no path, else the default: the secret goes with every call. */
export function cockpitApi(v) {
  const s = String(v ?? "").trim().replace(/\/+$/, "");
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(s) ? s : COCKPIT_API;
}

/**
 * → { apps(), task(body), note(body), brief(body), notify(body), clear(body), told(body), assistant(body), room(body), look(body) }, each
 * the cockpit's answer, or a throw whose message says why for the log and the ping. retry: true on the error when trying
 * again may help (no answer in time, nothing listening, a 5xx while the cockpit restarts); a 4xx won't get better. The last
 * three have their own rule, below.
 */
export function cockpitClient({ api = COCKPIT_API, secret, fetch: get = globalThis.fetch, timeoutMs = CALL_MS }) {
  const post = async (path, body, { method = body ? "POST" : "GET", ms = timeoutMs } = {}) => {
    let r;
    try {
      r = await get(`${api}${path}`, {
        method,
        headers: { ...(body ? { "content-type": "application/json" } : {}), "x-mana-secret": secret },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(ms),
      });
    } catch (e) {
      const why = e?.name === "TimeoutError" ? `no answer in ${ms / 1000}s` : e?.cause?.code || e?.message || String(e);
      throw Object.assign(new Error(`the cockpit didn't answer (${why})`), { retry: true });
    }
    let data = null;
    try { data = await r.json(); } catch { /* not JSON */ }
    if (!r.ok || (body ? data?.ok !== true : !data)) {
      throw Object.assign(new Error(`the cockpit said ${r.status}${data?.error ? `: ${String(data.error).slice(0, 200)}` : ""}`), { retry: r.status >= 500 });
    }
    return data;
  };
  // A turn of Claude in the cockpit: { key, … } → { answer (a look: text), costUsd?, … }. A turn may change things as it
  // runs, so its errors say more. retry: asking again with the same key is sure not to run it twice: the cockpit says it
  // started nothing, or the connection failed (it answers a key it knows with what it has, or waits for it). started: false
  // when the cockpit says it started nothing, true when it may have, null when the request got no further than its door.
  // why: in plain words, the cockpit's own where it has some. did: what a room got done all the same. waits: no answer in time is as good as a lost connection.
  const turn = (path, says, ms, waits = false) => async (body) => {
    const fail = (message, o) => { throw Object.assign(new Error(message), { retry: false, started: null, why: "", ...o }); };
    let r;
    let data = null;
    try {
      r = await get(`${api}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-mana-secret": secret },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ms),
      });
      data = await r.json().catch((e) => { if (e instanceof SyntaxError) return null; throw e; });
    } catch (e) {
      const code = String(e?.cause?.code ?? "");
      if (e?.name === "TimeoutError" || /^UND_ERR_(HEADERS|BODY)_TIMEOUT$/.test(code)) fail(`the cockpit didn't answer in ${ms / 60_000} minutes`, { retry: waits, started: true, why: `it took more than ${ms / 60_000} minutes` });
      fail(`the cockpit didn't answer (${code || e?.message || e})`, { retry: true, started: /^(ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT)$/.test(code) ? null : true, why: "Mana's cockpit isn't answering" });
    }
    if (r.ok && data?.ok === true && typeof data[says] === "string") return data;
    const said = typeof data?.error === "string" ? data.error.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    const message = `the cockpit said ${r.status}${said ? `: ${said}` : ""}`;
    if (typeof data?.retry === "boolean") fail(message, { retry: data.retry, started: !data.retry, why: said, ...(Array.isArray(data.did) ? { did: data.did } : {}) });
    return fail(message, { started: r.status >= 400 && r.status < 500 ? null : true });
  };
  return {
    assistant: turn("/api/whatsapp/actions/assistant", "answer", ASSISTANT_MS),
    room: turn("/api/whatsapp/actions/room", "answer", ASSISTANT_MS),
    look: turn("/api/whatsapp/actions/look", "text", LOOK_MS, true),
    apps: () => post("/api/whatsapp/actions/apps").then((d) => (Array.isArray(d.apps) ? d.apps : [])),
    brief: (body) => post("/api/whatsapp/actions/brief", body),
    task: (body) => post("/api/whatsapp/actions/task", body),
    note: (body) => post("/api/whatsapp/actions/note", body),
    notify: (body) => post("/api/whatsapp/actions/notify", body),
    clear: (body) => post("/api/whatsapp/actions/clear", body),
    // Something the owner said about a chat, into its instructions: { chat, add }.
    told: (body) => post("/api/whatsapp/chat", body, { method: "PATCH", ms: TOLD_MS }),
  };
}
