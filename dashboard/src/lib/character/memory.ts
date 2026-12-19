// How strongly a memory is held. Pure, so it is unit-tested and the
// simulation can replay it over invented days.
//
//   retention   R = exp(-days since last recall / stability). The forgetting
//               curve from MemoryBank (Zhong et al. 2023), with t measured
//               from the last recall like Park et al.'s recency. (MemoryBank's
//               code computes exp(-t / 5*S), which makes strong memories
//               fade faster; this doesn't port that.)
//   stability   starts higher for important memories and much higher for
//               reflections. A recall multiplies it by 1 + gain * (1 - R):
//               the spacing effect. Recalling something you just recalled
//               barely strengthens it; recalling it as it was slipping away
//               strengthens it most. That also stops a few memories from
//               crowding out the rest by being recalled every turn.
import type { CharacterTuning, MemoryRecord } from "./types";

export const DAY_MS = 86_400_000;

export function initialStability(type: MemoryRecord["type"], importance: number, t: CharacterTuning): number {
  const s = t.stabilityBase * Math.pow(t.stabilityGrowth, importance);
  return Math.min(t.maxStability, type === "reflection" ? s * t.reflectionStabilityFactor : s);
}

export function daysSince(iso: string | null, now: number): number {
  const at = Date.parse(String(iso || ""));
  return Number.isFinite(at) ? Math.max(0, (now - at) / DAY_MS) : 0;
}

export function retention(m: Pick<MemoryRecord, "created_at" | "last_recalled_at" | "stability">, now: number): number {
  return Math.exp(-daysSince(m.last_recalled_at || m.created_at, now) / Math.max(0.1, m.stability));
}

/** The memory after being recalled at `now`. */
export function reinforce(m: MemoryRecord, now: number, t: CharacterTuning): MemoryRecord {
  const r = retention(m, now);
  return {
    ...m,
    stability: Math.min(t.maxStability, m.stability * (1 + t.recallGain * (1 - r))),
    last_recalled_at: new Date(now).toISOString(),
    recall_count: m.recall_count + 1,
  };
}

export type DecayAction = "keep" | "fade-detail" | "fade";

/** What sleep does with a memory: keep it, drop its detail, or let it fade out
 * of recall. Important memories and those an active reflection rests on keep
 * their gist however old they get. */
export function decayAction(m: MemoryRecord, now: number, t: CharacterTuning, cited: boolean): DecayAction {
  if (m.status !== "active") return "keep";
  const r = retention(m, now);
  if (r < t.fadeRetention && m.importance < t.keepImportance && !cited) return "fade";
  if (r < t.detailFadeRetention && m.detail) return "fade-detail";
  return "keep";
}
