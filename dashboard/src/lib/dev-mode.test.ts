// Run: pnpm test (from dashboard/)
// Dev mode's guards (MANA_ENV=dev): loopback traffic passes, everything else
// fails fast with a dev-mode error; read-only git and `which` run, external
// CLIs and git writes don't. No request leaves the machine: the blocked
// calls never reach DNS or a socket.
import assert from "node:assert/strict";
import { spawn as esmSpawn, exec as esmExec } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// The guards install when the module loads, so the env comes first.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "dev-mode-test-"));
process.env.MANA_ENV = "dev";
process.env.MANA_DATA_ROOT = sandbox;
for (const name of ["MANA_VAULT_ROOT", "MANA_DB_PATH", "MANA_UPLOAD_DIR", "MANA_PRIVATE_BOOKS_DIR", "MANA_OPENAI_AUTH_PATH", "MANA_PROPOSAL_DIR", "MANA_DASHBOARD_ROOT", "MANA_CODE_ROOT"]) delete process.env[name];
const dev = await import("./dev-mode");
assert.equal(dev.DEV, true);

// Hosts
for (const h of ["localhost", "127.0.0.1", "127.3.2.1", "::1", "[::1]", "0.0.0.0", "app.localhost", undefined, ""]) assert.equal(dev.isLoopbackHost(h), true, `${h} is loopback`);
for (const h of ["example.com", "api.openai.com", "10.0.0.5", "192.168.1.2", "100.64.0.1", "mana-server.example.ts.net", "127.example.com"]) assert.equal(dev.isLoopbackHost(h), false, `${h} is not loopback`);

// Commands
const ok = (name: string, ...args: string[]) => dev.commandAllowed({ name, args });
assert.equal(ok("git", "log", "--", "a.md"), true);
assert.equal(ok("git", "-C", "/x", "show", "HEAD:a.md"), true);
assert.equal(ok("git", "commit", "-m", "x"), false);
assert.equal(ok("git", "push"), false);
assert.equal(ok("git"), false);
for (const name of ["claude", "codex", "ssh", "node", "curl", "rsync"]) assert.equal(ok(name), false, `${name} is blocked`);
assert.equal(ok("which", "claude"), true);
assert.equal(dev.commandAllowed({ name: "which", args: [], opaque: true }), false, "a shell line with pipes is blocked");

// fetch: blocked before any connection, loopback still works
await assert.rejects(fetch("https://example.com/x"), /dev mode: outbound request to example\.com blocked/);
const server = http.createServer((_req, res) => res.end("local ok"));
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const port = (server.address() as net.AddressInfo).port;
assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "local ok");
assert.equal(await (await fetch(`http://localhost:${port}/`)).text(), "local ok");

// node http/https and raw sockets: blocked at Socket#connect
const errorOf = (emitter: { on(ev: "error", fn: (e: Error & { code?: string }) => void): unknown }) =>
  new Promise<Error & { code?: string }>(resolve => emitter.on("error", resolve));
const httpsErr = await errorOf(https.get("https://example.com/"));
assert.equal(httpsErr.code, "EDEVBLOCKED");
assert.match(httpsErr.message, /example\.com:443/);
const httpErr = await errorOf(http.get("http://example.com/"));
assert.equal(httpErr.code, "EDEVBLOCKED");
const sockErr = await errorOf(net.connect(443, "example.com"));
assert.equal(sockErr.code, "EDEVBLOCKED");
const local = await new Promise<string>((resolve, reject) => http.get(`http://127.0.0.1:${port}/`, res => { let t = ""; res.on("data", c => (t += c)); res.on("end", () => resolve(t)); }).on("error", reject));
assert.equal(local, "local ok");
await new Promise<void>(r => server.close(() => r()));

// child_process: blocked commands fail like a missing binary, through the
// ESM named imports the server modules use too
const failure = (child: ReturnType<typeof esmSpawn>) => new Promise<{ error?: Error; code: number | null }>(resolve => {
  let error: Error | undefined;
  child.on("error", e => { error = e; });
  child.on("close", code => resolve({ error, code }));
});
const blocked = await failure(esmSpawn("claude", ["-p", "hi"], { stdio: ["ignore", "pipe", "pipe"] }));
assert.match(String(blocked.error?.message), /dev-mode-blocked:claude ENOENT/);
const viaShell = await failure(esmSpawn("ssh mana-server uptime", { shell: true }));
assert.match(String(viaShell.error?.message), /dev-mode-blocked:ssh ENOENT/);
const pexec = promisify(esmExec);
await assert.rejects(pexec("git commit -m nope"), /dev-mode-blocked:git/);
await assert.rejects(pexec("which git | head -1"), /dev-mode-blocked:which/, "pipes are blocked");
const which = await pexec("which git");
assert.match(String(which.stdout), /git/, "promisify(exec) still resolves to { stdout, stderr }");
const childProcess = await import("node:child_process");
assert.throws(() => childProcess.execSync("codex login status"), /dev-mode-blocked:codex/);
assert.throws(() => childProcess.execFileSync("git", ["push"]), /dev-mode-blocked:git/);
assert.match(childProcess.execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: import.meta.dirname }).toString(), /true/, "read-only git runs");

fs.rmSync(sandbox, { recursive: true, force: true });
console.log("dev mode: loopback passes; outbound fetch, http, https and sockets, external CLIs and git writes are blocked.");
