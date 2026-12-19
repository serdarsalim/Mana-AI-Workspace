import { QURAN_RECITERS, type QuranReciter, type QuranRecording } from "../../../../src/types";

export type RecitationChoice = QuranReciter | QuranRecording;

export function choiceId(choice: RecitationChoice): string {
  return typeof choice === "string" ? choice : choice.id;
}

export function covers(recording: QuranRecording, { s, a }: { s: number; a: number }): boolean {
  return recording.surah === s && a >= recording.from && a <= recording.to;
}

export function pickRecitation(
  ref: { s: number; a: number },
  history: readonly string[],
  recordings: readonly QuranRecording[],
  fallback: QuranReciter,
  unavailable: ReadonlySet<string>,
): RecitationChoice {
  for (const id of history) {
    const fullReciter = QURAN_RECITERS.find(reciter => reciter.id === id);
    if (fullReciter) return fullReciter.id;
    const recording = recordings.find(item => item.id === id);
    if (recording && !unavailable.has(id) && covers(recording, ref)) return recording;
  }
  return fallback;
}
