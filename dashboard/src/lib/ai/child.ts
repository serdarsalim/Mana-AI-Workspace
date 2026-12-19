// Children that look like a spawned CLI to the code that started them, without a CLI behind them:
// one that never started (a provider is off), and one that answers through a function instead
// (Claude's stand-in on OpenAI). Each emits what a real child does, in the same order: output,
// then `close` (or `error` then `close` when it couldn't start), so every caller's existing
// handlers keep working unchanged.
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  readonly pid = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  private input: Buffer[] = [];
  private inputDone: Promise<string>;
  private finished = false;
  readonly abort = new AbortController();

  constructor() {
    super();
    let ended!: (text: string) => void;
    this.inputDone = new Promise((resolve) => { ended = resolve; });
    this.stdin = new Writable({
      write: (chunk: Buffer, _enc, cb) => { this.input.push(Buffer.from(chunk)); cb(); },
      final: (cb) => { ended(Buffer.concat(this.input).toString("utf8")); cb(); },
    });
    this.stdin.on("error", () => {});
  }

  /** What the caller wrote to stdin, once it ended it. */
  stdinText(): Promise<string> {
    return this.inputDone;
  }

  ref(): this { return this; }
  unref(): this { return this; }

  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    if (this.finished) return false;
    this.killed = true;
    this.abort.abort();
    this.close(null, typeof signal === "string" ? signal : "SIGTERM");
    return true;
  }

  /** Ends output and emits close once. */
  close(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.finished) return;
    this.finished = true;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => { this.emit("exit", code, signal); this.emit("close", code, signal); });
  }

  /** Emits error then close, the way a child whose binary is missing does. */
  failToStart(error: Error): void {
    if (this.finished) return;
    this.finished = true;
    process.nextTick(() => {
      this.emit("error", error);
      this.stdout.end();
      this.stderr.end();
      setImmediate(() => this.emit("close", -2, null));
    });
  }
}

/** A child that never started, with this reason as its `error` event. */
export function failedChild(error: Error): ChildProcessWithoutNullStreams {
  const child = new FakeChild();
  child.failToStart(error);
  return child as unknown as ChildProcessWithoutNullStreams;
}

export interface ScriptedRun {
  /** The text the caller wrote to stdin (empty when it ignored stdin), resolved once stdin ended. */
  stdin: () => Promise<string>;
  signal: AbortSignal;
}

/** A child whose stdout, stderr and exit code come from `run`. Killing it aborts `run` and closes with the signal. */
export function scriptedChild(run: (io: ScriptedRun) => Promise<{ stdout: string; stderr?: string; code: number }>): ChildProcessWithoutNullStreams {
  const child = new FakeChild();
  process.nextTick(() => {
    run({ stdin: () => child.stdinText(), signal: child.abort.signal })
      .then((r) => {
        if (child.killed) return;
        if (r.stdout) child.stdout.write(r.stdout);
        if (r.stderr) child.stderr.write(r.stderr);
        child.close(r.code);
      })
      .catch((e: unknown) => {
        if (child.killed) return;
        child.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
        child.close(1);
      });
  });
  return child as unknown as ChildProcessWithoutNullStreams;
}
