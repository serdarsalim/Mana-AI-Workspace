// What every operation needs: the store, the embedding cache, an optional
// model, the tuning and a clock. The clock is injectable so the simulation
// can live through weeks in a second.
import type { EmbeddingCache } from "./embed";
import type { Llm } from "./llm";
import type { SelfStore } from "./store";
import type { CharacterTuning } from "./types";

export interface Ctx {
  store: SelfStore;
  cache: EmbeddingCache;
  /** Null when no model is available: recall, context and decay still work. */
  llm: Llm | null;
  t: CharacterTuning;
  now(): number;
}
