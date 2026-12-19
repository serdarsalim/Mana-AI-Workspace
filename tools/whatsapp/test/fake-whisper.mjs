// Stands in for whisper-cli in tests. FAKE_WHISPER_MODE picks what it does; FAKE_WHISPER_DUMP gets its
// arguments. fakeWhisper() makes an executable wrapper, as the watcher spawns a binary.
import { writeFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// What it "hears": two segments, as whisper-cli -nt prints them (a leading space, one a line).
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
  const file = args[args.indexOf("-f") + 1];
  process.stderr.write("load_backend: loaded CPU backend from /usr/local/Cellar/ggml/libggml-cpu.so\n");
  if (!file || !existsSync(file)) {
    process.stderr.write(`error: input file not found '${file}'\n`);
    process.exitCode = 2;
  } else if (mode === "ok") {
    // Written in two pieces that split "ı" (two bytes in UTF-8) down the middle.
    const out = Buffer.from(`${SEGMENTS.map((s) => ` ${s}\n`).join("")} [BLANK_AUDIO]\n`);
    const cut = out.indexOf(Buffer.from("ı")) + 1;
    process.stdout.write(out.subarray(0, cut), () => setTimeout(() => process.stdout.write(out.subarray(cut)), 50));
  } else if (mode === "empty") process.stdout.write(" [BLANK_AUDIO]\n");
  else if (mode === "usage") process.stderr.write("error: unknown argument: -bs 1 -bo 1\n\nusage: whisper-cli [options] file0 file1 ...\n");
  else if (mode === "fail") {
    process.stderr.write("whisper_init_from_file: failed to load model\n");
    process.exitCode = 1;
  } else if (mode === "slow") setTimeout(() => process.stdout.write(" late\n"), 10_000);
}
