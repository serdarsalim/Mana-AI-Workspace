// A stand-in for the claude CLI, for tests (whatsapp-room.test.ts, whatsapp-look.test.ts): it speaks the CLI's stream
// format, starts the MCP servers it's given, and does what the test's plan says whatever its prompt says, so what holds
// something back in a test is the code. Nothing leaves the machine.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** What it does with one message. calls: [server, tool, arguments], one after the other; "tools/list" lists a server's.
 *  reads: files it reads with its own Read, or a Grep or Glob with that input. Before each it asks the hooks in --settings
 *  as the CLI does (2 stops the call, any other code lets it run); unhooked: it doesn't. then: what it answers to the
 *  message after this one in the same session. */
export interface Plan { answer?: string; reads?: Array<string | { name: string; input: Record<string, unknown> }>; unhooked?: boolean; then?: string; calls?: Array<[server: string, tool: string, args?: unknown]>; before?: string; error?: string; dies?: boolean; hangs?: boolean; waitMs?: number }
export interface Start { pid: number; args: string[]; env: Record<string, string>; cwd: string }
/** A message it read. text: its words. content: the whole of it, when it came as a list of blocks. */
export interface Turn { pid: number; text: string; at: number; content?: Block[] }
export interface Block { type: string; text?: string; source?: { type: string; media_type: string; data: string } }

export function standInClaude(dir: string) {
  mkdirSync(dir, { recursive: true });
  const stub = path.join(dir, "stub.mjs");
  writeFileSync(stub, `
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
const at = (f) => ${JSON.stringify(dir)} + "/" + f;
const note = (f, v) => appendFileSync(at(f), JSON.stringify(v) + "\\n");
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
note("starts.jsonl", { pid: process.pid, args, env: process.env, cwd: process.cwd() });
const config = JSON.parse(arg("--mcp-config") || "{}").mcpServers || {};
const servers = {};
function server(name) {
  if (servers[name]) return servers[name];
  const s = config[name];
  const proc = spawn(s.command, s.args, { env: { ...process.env, ...s.env }, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let next = 1;
  createInterface({ input: proc.stdout }).on("line", (l) => { const m = JSON.parse(l); if (!m.method) { waiting.get(m.id)?.(m); waiting.delete(m.id); } });
  const rpc = (method, params) => new Promise((r) => { const id = next++; waiting.set(id, r); proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n"); });
  const ready = rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude" } });
  return (servers[name] = { rpc: async (...a) => { await ready; return rpc(...a); } });
}
async function call([name, tool, input]) {
  if (tool === "tools/list") return (await server(name).rpc("tools/list", {})).result.tools.map((t) => t.name);
  const m = await server(name).rpc("tools/call", { name: tool, arguments: input || {} });
  return m.error ? "error: " + m.error.message : (m.result.isError ? "failed: " : "") + m.result.content[0].text;
}
let uses = 0;
function read(want, unhooked) {
  const use = typeof want === "string" ? { name: "Read", input: { file_path: want } } : want;
  const id = "toolu_" + process.pid + "_" + ++uses;
  out({ type: "assistant", message: { content: [{ type: "tool_use", id, ...use }] } });
  let no = "";
  const hooks = JSON.parse(arg("--settings") || "{}").hooks?.PreToolUse || [];
  if (!unhooked) for (const h of hooks.flatMap((x) => x.hooks)) {
    const r = spawnSync("/bin/sh", ["-c", h.command], { input: JSON.stringify({ hook_event_name: "PreToolUse", cwd: process.cwd(), tool_name: use.name, tool_input: use.input, tool_use_id: id }), encoding: "utf8" });
    if (r.status === 2) no = r.stderr.trim();
  }
  let content = no;
  if (!no) { try { content = use.name === "Read" ? readFileSync(resolve(use.input.file_path), "utf8") : "searched"; } catch (e) { no = content = e.message; } }
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(no ? { is_error: true } : {}) }] } });
  return no ? "refused: " + no : content;
}
let then;
createInterface({ input: process.stdin }).on("line", async (line) => {
  const { content } = JSON.parse(line).message;
  const text = typeof content === "string" ? content : content.at(-1).text;
  const plans = JSON.parse(readFileSync(at("plan.json"), "utf8"));
  const plan = then !== undefined ? { answer: then } : plans.find((p) => !p.when || text.includes(p.when)) || {};
  then = plan.then;
  note("turns.jsonl", { pid: process.pid, text, at: Date.now(), ...(typeof content === "string" ? {} : { content }) });
  out({ type: "system", subtype: "init" });
  const said = (t) => out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
  if (plan.before) said(plan.before);
  const got = [];
  for (const c of plan.calls || []) got.push(await call(c));
  for (const f of plan.reads || []) got.push(read(f, plan.unhooked));
  if (got.length) note("got.jsonl", got);
  if (plan.waitMs) await new Promise((r) => setTimeout(r, plan.waitMs));
  if (plan.dies) return process.exit(3);
  if (plan.hangs) return;
  note("ends.jsonl", { pid: process.pid, at: Date.now() });
  if (plan.error) return out({ type: "result", subtype: "success", is_error: true, result: plan.error, total_cost_usd: 0.25 });
  const answer = plan.answer ?? "Done.";
  said(answer);
  out({ type: "assistant", message: { usage: { input_tokens: 3000 }, content: [{ type: "text", text: answer }] } });
  out({ type: "result", subtype: "success", is_error: false, result: answer, usage: { input_tokens: 3000, output_tokens: 20 }, total_cost_usd: 0.25 });
});
`);
  const bin = path.join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stub)} "$@"\n`, { mode: 0o755 });
  const logged = <T>(file: string): T[] => { const f = path.join(dir, file); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as T) : []; };
  return {
    bin,
    /** What it does from now on; with when, for the messages that hold that text. */
    plan: (...plans: Array<Plan & { when?: string }>): void => writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plans)),
    starts: () => logged<Start>("starts.jsonl"),
    turns: () => logged<Turn>("turns.jsonl"),
    ends: () => logged<{ pid: number; at: number }>("ends.jsonl"),
    got: () => logged<unknown[]>("got.jsonl"),
    /** Forgets what it noted so far. */
    forget: (): void => { for (const f of ["starts", "turns", "ends", "got"]) rmSync(path.join(dir, `${f}.jsonl`), { force: true }); },
  };
}

export const flag = (args: string[], name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
