// Claude sign-in from Settings (2026-12-06: when the Pro's Claude
// login expires, sign it in again from Mana instead of an SSH session).
//
// The cockpit runs in the Pro's logged-in user session, so `claude auth login`
// started here can save the new login to the keychain (over SSH the keychain
// is locked first). Without a terminal it prints the sign-in link and waits
// for the code on stdin: start() returns the link, finish() writes the code.
// One sign-in at a time; an unfinished one ends after 10 minutes.

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { aiConfig, execFileClaude, spawnClaude, type ClaudeMode } from "./ai";
import { DEV } from "./dev-mode";

export interface ClaudeLoginStatus {
  loggedIn: boolean;
  email?: string;
  plan?: string;
  method?: string;
  pending: boolean;
  dev?: boolean;
  /** How this Mana runs Claude: only "subscription" has a sign-in. */
  mode: ClaudeMode;
}

interface Pending { child: ChildProcessWithoutNullStreams; out: string; url: string; timer: NodeJS.Timeout }
let pending: Pending | null = null;

const LINK = /https:\/\/\S+oauth\/authorize\S+/;
// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function end(p: Pending | null): void {
  if (!p) return;
  clearTimeout(p.timer);
  try { p.child.kill(); } catch { /* already gone */ }
  if (pending === p) pending = null;
}

export function claudeLoginStatus(): Promise<ClaudeLoginStatus> {
  const mode = aiConfig().claude;
  if (DEV) return Promise.resolve({ loggedIn: false, pending: false, dev: true, mode });
  // On an API key or off there's no login to check: the card says so instead.
  if (mode !== "subscription") return Promise.resolve({ loggedIn: false, pending: false, mode });
  const read = (stdout: unknown): ClaudeLoginStatus => {
    let j: Record<string, unknown> = {};
    try { j = JSON.parse(String(stdout)) as Record<string, unknown>; } catch { /* not signed in, or an old CLI */ }
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    return {
      loggedIn: j.loggedIn === true,
      email: str(j.email),
      plan: str(j.subscriptionType),
      method: str(j.authMethod),
      pending: !!pending,
      mode,
    };
  };
  return execFileClaude(["auth", "status"], { timeout: 15_000 }).then((r) => read(r.stdout), (e: { stdout?: unknown }) => read(e?.stdout));
}

export function startClaudeLogin(): Promise<{ url: string }> {
  if (DEV) return Promise.reject(new Error("Dev doesn't run Claude. Sign in on production."));
  const mode = aiConfig().claude;
  if (mode === "api-key") return Promise.reject(new Error("Claude runs on an API key here, so there's nothing to sign in."));
  if (mode === "off") return Promise.reject(new Error("Claude is off in this Mana, so there's nothing to sign in."));
  end(pending);
  return new Promise((resolve, reject) => {
    // BROWSER: don't open a browser on the Pro's own screen; the link goes to him.
    const child = spawnClaude(["auth", "login"], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, BROWSER: "/usr/bin/true" } });
    const p: Pending = { child, out: "", url: "", timer: setTimeout(() => end(p), 10 * 60_000) };
    pending = p;
    const failSoon = setTimeout(() => { end(p); reject(new Error("Claude didn't give a sign-in link.")); }, 20_000);
    const read = (d: Buffer) => {
      p.out += plain(String(d));
      const m = !p.url && p.out.match(LINK);
      if (m) { p.url = m[0]; clearTimeout(failSoon); resolve({ url: p.url }); }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (e) => { clearTimeout(failSoon); end(p); reject(e); });
    child.on("exit", () => { clearTimeout(failSoon); if (!p.url) reject(new Error(p.out.trim().slice(-200) || "Claude stopped before giving a link.")); if (pending === p) { clearTimeout(p.timer); pending = null; } });
  });
}

export function finishClaudeLogin(code: string): Promise<{ ok: boolean; message: string }> {
  const p = pending;
  if (!p) return Promise.resolve({ ok: false, message: "That sign-in ended. Start again." });
  const clean = code.trim();
  if (!/^[\w\-#.~]{8,1024}$/.test(clean)) return Promise.resolve({ ok: false, message: "That doesn't look like the code. Copy the whole code from the page." });
  return new Promise((resolve) => {
    const from = p.out.length;
    const done = (ok: boolean, message: string) => { clearTimeout(timer); resolve({ ok, message }); };
    const timer = setTimeout(() => { end(p); done(false, "No answer from Claude. Start again."); }, 30_000);
    const check = () => {
      const said = p.out.slice(from);
      if (/login successful/i.test(said)) { end(p); done(true, "Signed in."); }
      else if (/error|invalid|failed|expired/i.test(said)) { end(p); done(false, said.trim().split("\n").pop()?.slice(0, 200) || "Sign-in failed."); }
    };
    p.child.stdout.on("data", check);
    p.child.stderr.on("data", check);
    p.child.on("exit", () => { setTimeout(() => { check(); done(false, "Sign-in failed. Start again."); }, 50); });
    p.child.stdin.write(`${clean}\n`);
  });
}
