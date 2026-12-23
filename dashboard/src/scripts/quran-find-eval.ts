// How well recite-to-find lands on the right ayah, from transcripts of real
// recitation: unrun src/scripts/quran-find-eval.ts <heard.tsv>
// Each line of heard.tsv is "sssaaa<TAB>what Whisper heard".
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseTanzilText } from "../lib/quran-meta";
import { AyahFinder } from "../lib/quran-find";

const dir = path.join(import.meta.dirname, "../../data/quran");
const finder = new AyahFinder(parseTanzilText(readFileSync(path.join(dir, "quran-uthmani.txt"), "utf8")).ayahs);
const counts = { found: 0, listed: 0, wrong: 0, none: 0, short: 0 };
for (const line of readFileSync(process.argv[2]!, "utf8").split("\n").filter(Boolean)) {
  const [id, heard = ""] = line.split("\t");
  const surah = Number(id!.slice(0, 3)), ayah = Number(id!.slice(3));
  const t0 = performance.now();
  // NEAR=1: he's reading the surah the recital is from, at its first ayah.
  const r = finder.find(heard, process.env.NEAR ? { surah, ayah: 1 } : undefined);
  const ms = Math.round(performance.now() - t0);
  const hit = r.matches.findIndex(m => m.surah === surah && m.ayah === ayah);
  const verdict = r.status === "found" ? (hit === 0 ? "found" : "wrong") : r.status === "choose" ? (hit >= 0 ? "listed" : "wrong") : r.status;
  counts[verdict as keyof typeof counts]++;
  console.log(`${surah}:${ayah}\t${verdict}\t${ms}ms\t${r.matches.map(m => `${m.surah}:${m.ayah}=${m.score}`).join(" ")}\t${heard.trim()}`);
}
console.log(counts);
