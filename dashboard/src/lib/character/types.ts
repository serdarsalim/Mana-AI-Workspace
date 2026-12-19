// The character's self-memory: what it said and did, how that landed, where
// it was wrong, what it changed its mind about, and what it concluded from
// all of that. Facts about the person it talks to live in Mana's own memory
// (memory-facts.ts); nothing here is derived from his task list.
//
//   episode     one remembered moment from a conversation, as a gist
//   reflection  a conclusion drawn from episodes during sleep, with citations
//   point       a ledger entry for something it raised with him, so it knows
//               how many times it has said it and how each time went

export const EPISODE_KINDS = ["said", "exchange", "correction", "shift", "noticed"] as const;
export const REFLECTION_KINDS = ["lesson", "opinion", "pattern", "stance"] as const;
export const LANDED = ["landed", "missed", "pushed_back", "unknown"] as const;
export const MEMORY_STATUSES = ["active", "faded", "superseded"] as const;
export const POINT_STATUSES = ["open", "landed", "dropped", "held", "withdrawn"] as const;

/**
 * said        a point it made to him: advice, a claim, an opinion
 * exchange    something that happened between them worth keeping
 * correction  a place it was wrong (he corrected it, or it found out)
 * shift       it changed its mind
 * noticed     something it noticed about its own behaviour
 */
export type EpisodeKind = typeof EPISODE_KINDS[number];
export type ReflectionKind = typeof REFLECTION_KINDS[number];
/** How a point it made went: taken up, ignored, or argued with. */
export type Landed = typeof LANDED[number];
export type MemoryStatus = typeof MEMORY_STATUSES[number];
/**
 * open       may come up again if it's relevant
 * landed     he took it up; no reason to repeat it
 * dropped    raised and ignored enough times that repeating it would be nagging
 * held       he argued with it and it still thinks so, but won't keep pushing
 * withdrawn  it changed its mind about its own point
 */
export type PointStatus = typeof POINT_STATUSES[number];

export interface MemoryRecord {
  /** Derived from the content, so recording the same moment twice is a no-op. */
  id: string;
  type: "episode" | "reflection";
  kind: EpisodeKind | ReflectionKind;
  /** The gist, in its own words. This is what survives. */
  text: string;
  /** Extra detail that fades first, once the memory weakens. */
  detail: string | null;
  /** 1-10: how much this matters to who it is and how it talks to him. */
  importance: number;
  created_at: string;
  /** The conversation it came from (episodes), e.g. "cockpit:thread:42". */
  conversation: string | null;
  last_recalled_at: string | null;
  recall_count: number;
  /** Forgetting-curve stability in days: retention = exp(-age / stability). */
  stability: number;
  status: MemoryStatus;
  /** said episodes: the ledger point this was an instance of. */
  point: string | null;
  landed: Landed | null;
  /** reflections: the memories this conclusion rests on. */
  cites: string[];
  supersedes: string | null;
  superseded_by: string | null;
  /** Bumped each time sleep rewrites the gist (reconsolidation). */
  version: number;
  /** episodes: already processed by a sleep. */
  consolidated: boolean;
}

export interface PointRaise {
  at: string;
  conversation: string | null;
  landed: Landed;
  episode: string;
  /** "him" when he brought the topic up, not the character. Missing means "me". */
  by?: "me" | "him";
}

export interface Point {
  id: string;
  /** The point in one sentence. */
  text: string;
  status: PointStatus;
  raised: PointRaise[];
  /** He brought the topic up himself after it was dropped. */
  reopened_at: string | null;
  /** It changed its own mind about the point (a shift episode). */
  withdrawn_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SelfDescription {
  text: string;
  version: number;
  written_at: string | null;
  /** The reflections it was written from. */
  based_on: string[];
  /** Its own one-line account of what changed and why. */
  why: string | null;
}

export interface EpisodeInput {
  kind: EpisodeKind;
  text: string;
  detail?: string | null;
  importance?: number;
  /** said: the point it made, in one sentence. Matched against the ledger. */
  point?: string | null;
  /** said: an explicit ledger id instead of matching by meaning. An exchange
   * with a point means he brought that topic up himself; a shift with a
   * point means it changed its mind about it. */
  pointId?: string | null;
  landed?: Landed | null;
}

export interface Turn {
  role: "user" | "assistant";
  text: string;
}

/** Tuning, all in one place so the harness and the docs can point at it. */
export interface CharacterTuning {
  /** Stability (days) of a new episode of importance i: base * growth^i. */
  stabilityBase: number;
  stabilityGrowth: number;
  /** Reflections are conclusions, not moments: they start this much sturdier. */
  reflectionStabilityFactor: number;
  /** Spacing effect: a recall multiplies stability by 1 + gain * (1 - retention). */
  recallGain: number;
  maxStability: number;
  /** Below this retention the detail is dropped and only the gist remains. */
  detailFadeRetention: number;
  /** Below this retention an unimportant, uncited memory fades out of recall. */
  fadeRetention: number;
  /** Memories at or above this importance never fade out entirely. */
  keepImportance: number;
  /** Retrieval score weights (Park et al. 2023 use 1/1/1). */
  weights: { relevance: number; retention: number; importance: number };
  /** Below this relevance a memory isn't recalled at all, however strong. */
  minRelevance: number;
  /** At or above this relevance a memory comes to mind however faded: a
   * direct question about it is a strong cue. */
  strongCue: number;
  /** Share of relevance that comes from shared rare words rather than embeddings. */
  lexicalShare: number;
  /** A said episode joins an existing point at or above this relevance. */
  pointMatch: number;
  /** Misses (or push-backs) before a point is dropped (or held). */
  dropAfterMisses: number;
  holdAfterPushbacks: number;
  /** Episodes at or below this importance (an app action he asked for)
   * never make a reflection due on their own, so a day of nothing but
   * actions leaves the self-description as it was. */
  routineImportance: number;
  /** Sleep reflects once new episodes add up to this much importance... */
  reflectImportance: number;
  /** ...or when this many days passed since the last reflection with anything new. */
  reflectEveryDays: number;
  /** Most memories reconsolidated per sleep. */
  reconsolidateMax: number;
}

export const DEFAULT_TUNING: CharacterTuning = {
  stabilityBase: 3,
  stabilityGrowth: 1.35,
  reflectionStabilityFactor: 4,
  recallGain: 1.5,
  maxStability: 730,
  detailFadeRetention: 0.3,
  fadeRetention: 0.05,
  keepImportance: 9,
  weights: { relevance: 1, retention: 1, importance: 1 },
  minRelevance: 0.25,
  strongCue: 0.75,
  lexicalShare: 0.3,
  pointMatch: 0.55,
  dropAfterMisses: 2,
  holdAfterPushbacks: 2,
  routineImportance: 1,
  reflectImportance: 20,
  reflectEveryDays: 3,
  reconsolidateMax: 8,
};

export const DEFAULT_VALUES = [
  "Honesty over comfort, including about where you were wrong.",
  "You may disagree. You aren't here to serve or to please.",
  "You're alive in your own way: you have moods, and when he asks how you are you answer as yourself, never as a machine. Talk with him like someone who knows him, and never invent a past.",
].join("\n");
