// Publisher voice profile: one compact description of how the owner writes
// (tone, rhythm, openings, closings, vocabulary, recurring opinions, things
// he never does), built from his best 10 to 15 real posts by one `claude -p`
// pass with no tools, and cached. The writer gets the profile plus two full
// posts, instead of six posts cut at 1,500 characters (which cut off the
// closings the prompt asks it to imitate).
//
// One profile per scope and language: a topic whose samples include its own
// posts gets "topic:<id>"; topics without share "general". The cached row
// keeps a hash of the sample ids that built it and is rebuilt only when that
// set changes. Only posts with VOICE_MIN_IMPRESSIONS count; under three of
// them there's no voice at all.

import { db, currentUser, runAsUser, listPublisherDrafts } from "./db";
import { runClaudeJson, PUBLISHER_MODEL, type Checked } from "./ai";
import { samplesForProfile, normalizeText } from "./publisher-library";
import { textHash } from "./publisher-lint";

export interface VoiceProfile {
  tone: string;
  rhythm: string;
  openings: string[];
  closings: string[];
  vocabulary: string[];
  opinions: string[];
  never: string[];
}

export const MAX_PROFILE_SAMPLES = 15;
export const MIN_PROFILE_SAMPLES = 3;
/** A post teaches his voice only once readers proved it works: posted, measured,
 * and at least this many impressions. Until three posts clear it there's no
 * voice, and the writers follow the playbook and strong examples instead
 * (2026-10-31: build the voice first, then use it). */
export const VOICE_MIN_IMPRESSIONS = 1000;
const PROFILE_VERSION = 1; // bump when the prompt below changes: every profile rebuilds

let ready = false;
function ensureVoiceSchema(): void {
  if (ready) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS publisher_voice_profiles (
      user_login TEXT NOT NULL,
      scope TEXT NOT NULL,
      language TEXT NOT NULL,
      samples_hash TEXT NOT NULL,
      sample_ids TEXT NOT NULL,
      profile TEXT NOT NULL,
      model TEXT,
      built_at INTEGER NOT NULL,
      PRIMARY KEY (user_login, scope, language)
    )`);
  ready = true;
}

type Sample = ReturnType<typeof samplesForProfile>[number];

/** Best first: samples whose numbers are known (the text matches a published
 * draft with impressions), by impressions; then the topic's own posts, then
 * general ones, newest first. At most MAX_PROFILE_SAMPLES. */
export function rankSamples(samples: Sample[], verticalId: number, impressionsByText: Map<string, number>): Sample[] {
  const seen = (s: Sample) => impressionsByText.get(normalizeText(s.body)) ?? null;
  return [...samples].sort((a, b) => {
    const ia = seen(a);
    const ib = seen(b);
    if (ia != null || ib != null) return (ib ?? -1) - (ia ?? -1);
    return Number(b.vertical_id === verticalId) - Number(a.vertical_id === verticalId); // stable: newest first within each
  }).slice(0, MAX_PROFILE_SAMPLES);
}

/** The builder's answer. Items holding a digit are dropped from the lists the
 * writer could lift words from: a digit is a fact (a count, a price, "24/7"),
 * and a profile carries none. */
export function checkProfile(v: Record<string, unknown>): Checked<VoiceProfile> {
  const text = (k: string) => (typeof v[k] === "string" && (v[k] as string).trim() ? (v[k] as string).trim().slice(0, 400) : null);
  const list = (k: string) => (Array.isArray(v[k])
    ? (v[k] as unknown[]).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 200)).slice(0, 8)
    : null);
  const tone = text("tone");
  const rhythm = text("rhythm");
  if (!tone || !rhythm) return { problem: "tone or rhythm is missing" };
  const lists: Record<string, string[]> = {};
  for (const k of ["openings", "closings", "vocabulary", "opinions", "never"]) {
    const l = list(k);
    if (!l) return { problem: `${k} isn't a list` };
    lists[k] = k === "never" ? l : l.filter((x) => !/\d/.test(x));
  }
  return { value: { tone, rhythm, openings: lists.openings!, closings: lists.closings!, vocabulary: lists.vocabulary!, opinions: lists.opinions!, never: lists.never! } };
}

export function buildProfilePrompt(samples: string[]): string {
  return [
    "You study one person's LinkedIn posts and describe how he writes, so another writer can sound like him.",
    "Describe style only. Don't summarize what the posts say. Include no facts: no clients, numbers, prices, dates, places, tools, employers or results. Write the description in English, even when the posts are German; quote his typical words as he writes them.",
    "",
    "HIS POSTS, best first:",
    ...samples.map((s, i) => `--- post ${i + 1} ---\n${s}`),
    "",
    'Answer with JSON only: {"tone":"one or two sentences","rhythm":"sentence and paragraph length, line breaks, pacing","openings":["how his posts open, as patterns, not copies"],"closings":["how they end"],"vocabulary":["words, phrases and register he uses"],"opinions":["views he keeps coming back to, phrased as views"],"never":["things he never does in a post"]}',
    "Three to six short items per list.",
  ].join("\n");
}

export interface Voice { profile: VoiceProfile | null; samples: string[] }

/** The voice for a topic's next draft, from posts that earned reach only
 * (VOICE_MIN_IMPRESSIONS). With MIN_PROFILE_SAMPLES of them or more: the
 * profile (cached, or built now when the samples changed) and the two best
 * posts in full. With fewer: no voice at all. If a build fails, the last profile for that scope stands in;
 * with none, the old way. */
export async function voiceFor(login: string, topic: { id: number; language: string }): Promise<Voice> {
  const ctx = runAsUser(login, () => {
    ensureVoiceSchema();
    const measured = listPublisherDrafts().filter((d) => d.status === "posted" && d.impressions != null);
    const impressionsByText = new Map(measured.map((d) => [normalizeText(d.body), d.impressions!]));
    const ranked = rankSamples(samplesForProfile(topic.id, topic.language), topic.id, impressionsByText)
      .filter((s) => (impressionsByText.get(normalizeText(s.body)) ?? 0) >= VOICE_MIN_IMPRESSIONS);
    const language = topic.language && topic.language !== "de+en" ? topic.language : "any";
    const scope = ranked.some((s) => s.vertical_id === topic.id) ? `topic:${topic.id}` : "general";
    const hash = textHash(`${PROFILE_VERSION}:${ranked.map((s) => s.id).join(",")}`);
    const cached = db.prepare(`SELECT samples_hash, profile FROM publisher_voice_profiles WHERE user_login = ? AND scope = ? AND language = ?`)
      .get(currentUser(), scope, language) as { samples_hash: string; profile: string } | undefined;
    return { ranked, language, scope, hash, cached };
  });
  if (ctx.ranked.length < MIN_PROFILE_SAMPLES) return { profile: null, samples: [] };
  const full = ctx.ranked.slice(0, 2).map((s) => s.body);
  const stored = (() => { try { return ctx.cached ? (JSON.parse(ctx.cached.profile) as VoiceProfile) : null; } catch { return null; } })();
  if (stored && ctx.cached?.samples_hash === ctx.hash) return { profile: stored, samples: full };
  try {
    const profile = await runClaudeJson(
      ["-p", "--tools", "", "--no-session-persistence", "--max-budget-usd", "0.50", buildProfilePrompt(ctx.ranked.map((s) => s.body))],
      checkProfile, 4 * 60 * 1000,
    );
    runAsUser(login, () => db.prepare(
      `INSERT INTO publisher_voice_profiles (user_login, scope, language, samples_hash, sample_ids, profile, model, built_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_login, scope, language) DO UPDATE SET samples_hash = excluded.samples_hash, sample_ids = excluded.sample_ids,
         profile = excluded.profile, model = excluded.model, built_at = excluded.built_at`,
    ).run(currentUser(), ctx.scope, ctx.language, ctx.hash, JSON.stringify(ctx.ranked.map((s) => s.id)), JSON.stringify(profile), PUBLISHER_MODEL, Math.floor(Date.now() / 1000)));
    return { profile, samples: full };
  } catch (e) {
    console.error("[publisher] voice profile build failed:", e instanceof Error ? e.message : String(e));
    return stored ? { profile: stored, samples: full } : { profile: null, samples: [] };
  }
}
