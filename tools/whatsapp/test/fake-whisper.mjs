// Stands in for whisper-cli in tests. FAKE_WHISPER_MODE picks what it does; FAKE_WHISPER_DUMP gets its
// arguments, FAKE_WHISPER_CALLS those of every run, a line each. fakeWhisper() makes an executable wrapper, as the watcher spawns a binary.
import { appendFileSync, chmodSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// What it "hears": two segments, as whisper-cli prints them (when, then the text, one a line).
export const SEGMENTS = ["Merhaba Alex, randevu onayı WhatsApp'tan gitmemiş.", "Yarın saat ikide, danışman Yağmur."];
export const TRANSCRIPT = SEGMENTS.join(" ");

export function fakeWhisper(dir) {
  const bin = join(dir, "whisper-cli");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(import.meta.url)}" "$@"\n`);
  chmodSync(bin, 0o755);
  return bin;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const mode = process.env.FAKE_WHISPER_MODE || "ok";
  if (process.env.FAKE_WHISPER_DUMP) writeFileSync(process.env.FAKE_WHISPER_DUMP, JSON.stringify({ args }));
  if (process.env.FAKE_WHISPER_CALLS) appendFileSync(process.env.FAKE_WHISPER_CALLS, `${JSON.stringify({ args })}\n`);
  const file = args[args.indexOf("-f") + 1];
  process.stderr.write("load_backend: loaded CPU backend from /usr/local/Cellar/ggml/libggml-cpu.so\n");
  if (!file || !existsSync(file)) {
    process.stderr.write(`error: input file not found '${file}'\n`);
    process.exitCode = 2;
  } else if (args.includes("-dl")) {
    // Only telling the language of each file: FAKE_WHISPER_LANG is "tr 0.98", or one per file ("en 0.98,tr 0.99"); "stop"
    // is a run the watcher stopped.
    const said = (process.env.FAKE_WHISPER_LANG || "").split(",").map((l) => l.trim().split(" "));
    if (said[0][0] === "stop") process.kill(process.pid, "SIGTERM");
    else if (said[0][1]) args.filter((_, i) => args[i - 1] === "-f").forEach((f, i) => {
      process.stderr.write(`main: processing '${f}' (1 samples, 0.0 sec), 4 threads, 1 processors, 5 beams + best of 5, lang = auto, task = transcribe, timestamps = 1 ...\n`);
      if (said[i]?.[1]) process.stderr.write(`whisper_full_with_state: auto-detected language: ${said[i][0]} (p = ${said[i][1]})\n`);
      process.stderr.write("whisper_print_timings: as much as the real one says about a file\n".repeat(30));
    });
    else process.exitCode = 1;
  } else if (mode === "echo") {
    // What it was asked: the language, and how many seconds the file has.
    process.stdout.write(`\n[00:00:00.000 --> 00:00:01.000]   ${args[args.indexOf("-l") + 1]} ${Math.round((statSync(file).size - 44) / 32000)}s\n`);
  } else if (mode === "ok") {
    // Written in two pieces that split "ı" (two bytes in UTF-8) down the middle.
    const out = Buffer.from(`\n${[...SEGMENTS, "[BLANK_AUDIO]"].map((s, i) => `[00:00:0${i}.000 --> 00:00:0${i + 1}.000]   ${s}\n`).join("")}`);
    const cut = out.indexOf(Buffer.from("ı")) + 1;
    process.stdout.write(out.subarray(0, cut), () => setTimeout(() => process.stdout.write(out.subarray(cut)), 50));
  } else if (mode === "empty") process.stdout.write(" [BLANK_AUDIO]\n");
  else if (mode === "usage") process.stderr.write("error: unknown argument: -bs 1 -bo 1\n\nusage: whisper-cli [options] file0 file1 ...\n");
  else if (mode === "fail") {
    process.stderr.write("whisper_init_from_file: failed to load model\n");
    process.exitCode = 1;
  } else if (mode === "slow") setTimeout(() => process.stdout.write(" late\n"), 10_000);
}
