// A standalone warm-session runner: the companion's RunModel on the claude
// CLI's own login, for the live eval and local dev. In Mana the cockpit's
// runPersistentTurn (mentor.ts) does this job; this is a small port of it.
//
// One child per model session, spawned with stream-json input so turns go
// over stdin and only the first pays the boot. Isolated like every model
// call the character makes: no tools, no MCP, no settings, hooks or
// CLAUDE.md beyond the prompt it's given.
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnClaude } from "../ai";
import { ISOLATED_ARGS } from "./llm";
import type { ModelEvent, ModelTurn, RunModel } from "./companion-types";

interface Child { proc: ChildProcessWithoutNullStreams; queue: Array<ModelEvent | { type: "model"; model: string }>; notify: (() => void) | null; dead: boolean; stderr: string }

export interface WarmOptions {
  bin?: string;
  model?: string;
  /** The CLI's --effort for the replies; unset is the CLI's default, which the cockpit uses. */
  effort?: string;
  /** Working directory for the CLI. Use one outside any folder with a CLAUDE.md. */
  cwd?: string;
  /** Children kept alive at once; the least recently used one goes first. */
  max?: number;
}

export interface WarmRunner {
  run: RunModel;
  /** The model the CLI reported for the last session it started. */
  model(): string | null;
  close(): void;
}

export function claudeWarmRunner(o: WarmOptions = {}): WarmRunner {
  const pool = new Map<string, Child>();
  let lastModel: string | null = null;

  const push = (c: Child, e: Child["queue"][number]) => { c.queue.push(e); const n = c.notify; c.notify = null; n?.(); };

  function spawnChild(turn: ModelTurn): Child {
    while (pool.size >= (o.max ?? 2)) {
      const [k, old] = pool.entries().next().value as [string, Child];
      old.proc.kill("SIGKILL");
      pool.delete(k);
    }
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
      "--system-prompt", turn.systemPrompt, ...(turn.resume ? ["--resume", turn.sessionId] : ["--session-id", turn.sessionId]),
      ...ISOLATED_ARGS, ...(o.model ? ["--model", o.model] : []), ...(o.effort ? ["--effort", o.effort] : [])];
    const proc: ChildProcessWithoutNullStreams = spawnClaude(args, { bin: o.bin, stdio: ["pipe", "pipe", "pipe"], cwd: o.cwd, env: { ...process.env, FORCE_COLOR: "0", CLAUDECODE: "", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } });
    const c: Child = { proc, queue: [], notify: null, dead: false, stderr: "" };
    let buf = "";
    let partial = false;
    proc.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString();
      for (let nl; (nl = buf.indexOf("\n")) !== -1; ) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev: Record<string, any>;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === "system" && typeof ev.model === "string") push(c, { type: "model", model: ev.model });
        else if (ev.type === "stream_event" && ev.event?.type === "content_block_delta" && ev.event.delta?.type === "text_delta") { partial = true; push(c, { type: "text", text: ev.event.delta.text }); }
        else if (ev.type === "assistant" && !partial) {
          const text = (ev.message?.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
          if (text) push(c, { type: "text", text });
        } else if (ev.type === "result") {
          partial = false;
          if (ev.is_error) push(c, { type: "error", error: String(ev.result ?? "claude failed") });
          else push(c, { type: "done", tokensIn: ev.usage?.input_tokens ?? null, tokensOut: ev.usage?.output_tokens ?? null, result: typeof ev.result === "string" ? ev.result : null });
        }
      }
    });
    proc.stderr.on("data", (b: Buffer) => { c.stderr = (c.stderr + b.toString()).slice(-2000); });
    const die = () => { if (c.dead) return; c.dead = true; push(c, { type: "error", error: c.stderr.trim() || "claude session ended" }); if (pool.get(turn.sessionId) === c) pool.delete(turn.sessionId); };
    proc.on("close", die);
    proc.on("error", die);
    pool.set(turn.sessionId, c);
    return c;
  }

  const run: RunModel = async function* (turn) {
    let c = pool.get(turn.sessionId);
    if (!c || c.dead) c = spawnChild(turn);
    // Most recently used last, for eviction.
    pool.delete(turn.sessionId); pool.set(turn.sessionId, c);
    const onAbort = () => c!.proc.kill("SIGKILL");
    turn.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      c.proc.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: turn.userMessage } }) + "\n");
      for (;;) {
        if (!c.queue.length) { if (c.dead) return; await new Promise<void>(r => { c!.notify = r; }); continue; }
        const ev = c.queue.shift()!;
        if (ev.type === "model") { lastModel = ev.model; continue; }
        yield ev;
        if (ev.type === "done" || ev.type === "error") return;
      }
    } finally {
      turn.signal?.removeEventListener("abort", onAbort);
    }
  };

  return {
    run,
    model: () => lastModel,
    close: () => { for (const c of pool.values()) c.proc.kill("SIGKILL"); pool.clear(); },
  };
}
