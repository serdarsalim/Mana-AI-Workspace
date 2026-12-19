// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { createTokenGate, pathKey, tokenMatches } from "./cockpit-token";

const TOKEN = "a".repeat(40);

// The compare: only the exact token matches; nothing matches when none is configured.
assert.equal(tokenMatches(TOKEN, TOKEN), true);
assert.equal(tokenMatches(TOKEN, "a".repeat(39)), false);
assert.equal(tokenMatches(TOKEN, `${TOKEN}a`), false);
assert.equal(tokenMatches(TOKEN, ""), false);
assert.equal(tokenMatches(TOKEN, undefined), false);
assert.equal(tokenMatches(TOKEN, [TOKEN]), false, "a repeated header arrives as an array and doesn't count");
assert.equal(tokenMatches(null, ""), false);
assert.equal(tokenMatches("", ""), false);

assert.equal(pathKey("/api/goals/12/key-results"), "/api/goals/:id/key-results");
assert.equal(pathKey("/api/memory/0b6c1b9e-1111-4222-8333-944455556666"), "/api/memory/:id");
assert.equal(pathKey("/api/inbox"), "/api/inbox");

// Report-only: everything gets in; tokenless requests are counted and logged once per path an hour.
let t = 0;
const lines: string[] = [];
const report = createTokenGate({ token: TOKEN, enforce: false, log: (l) => lines.push(l), now: () => t, exempt: (p) => p.startsWith("/api/whatsapp/actions/") });
assert.equal(report.check({ method: "GET", path: "/api/goals", remote: "127.0.0.1", token: TOKEN }), "pass");
assert.deepEqual([lines, report.counts()], [[], {}], "a valid token is neither counted nor logged");
assert.equal(report.check({ method: "POST", path: "/api/jobs/runs", remote: "127.0.0.1", token: undefined }), "pass");
assert.equal(report.check({ method: "POST", path: "/api/jobs/runs", remote: "127.0.0.1", token: undefined }), "pass");
assert.equal(report.check({ method: "GET", path: "/api/goals/7", remote: "100.105.158.71", token: "nope" }), "pass");
assert.equal(lines.length, 2, "one line per path, not per request");
assert.match(lines[0]!, /^\[cockpit-token\] let in as the owner, no token: POST \/api\/jobs\/runs from 127\.0\.0\.1 \(1 since this path's last line, 1 since start\)$/);
assert.match(lines[1]!, /wrong token: GET \/api\/goals\/:id from 100\.105\.158\.71/);
assert.ok(!lines.join("").includes("nope"), "the token given never reaches the log");
t += 60 * 60 * 1000;
report.check({ method: "POST", path: "/api/jobs/runs", remote: "127.0.0.1", token: undefined });
assert.equal(lines.length, 3, "an hour on, the path logs again");
assert.match(lines[2]!, /\(2 since this path's last line, 3 since start\)$/);
assert.deepEqual(report.counts(), { "POST /api/jobs/runs": 3, "GET /api/goals/:id": 1 });
// The WhatsApp watcher's door checks its own secret: not counted, never refused.
assert.equal(report.check({ method: "POST", path: "/api/whatsapp/actions/task", token: undefined }), "pass");
assert.equal(lines.length, 3);

// Enforced: a missing or wrong token is refused (and logged); the right one passes.
const refused: string[] = [];
const enforce = createTokenGate({ token: TOKEN, enforce: true, log: (l) => refused.push(l), now: () => 0, exempt: (p) => p.startsWith("/api/whatsapp/actions/") });
assert.equal(enforce.check({ method: "GET", path: "/api/me", token: TOKEN }), "pass");
assert.equal(enforce.check({ method: "GET", path: "/api/me", token: undefined }), "refuse");
assert.equal(enforce.check({ method: "GET", path: "/api/me", token: "b".repeat(40) }), "refuse");
assert.equal(enforce.check({ method: "POST", path: "/api/whatsapp/actions/notify", token: undefined }), "pass");
assert.equal(refused.length, 1);
assert.match(refused[0]!, /^\[cockpit-token\] refused, no token: GET \/api\/me/);

// No token configured: every request is tokenless (report-only lets it in).
const none = createTokenGate({ token: null, enforce: false, log: () => {} });
assert.equal(none.check({ path: "/api/goals", token: "anything-at-all-0123456789" }), "pass");
assert.deepEqual(none.counts(), { "GET /api/goals": 1 });

// The log keys are capped: a caller inventing paths can't grow memory without bound.
const many = createTokenGate({ token: TOKEN, enforce: false, log: () => {} });
for (let i = 0; i < 1100; i++) many.check({ path: `/api/x${i}`, token: undefined });
assert.equal(Object.keys(many.counts()).length, 1001);
assert.equal(many.counts()["(other paths)"], 100);

console.log("cockpit-token: ok");
