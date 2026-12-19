// Pure scoring for the memory recall eval. No I/O, so it is unit-tested
// (score.test.mjs) and reusable by any future recall engine: it only needs
// the ranked list of memories that get_context returned.
//
// A ref names one memory by stable traits, never by id. Ids change when the
// index is rebuilt, and chunk boundaries change when chunking changes, so a
// ref is { source?: "path prefix", text?: ["needle", ...] }. A returned
// memory matches when its source starts with `source` and its text contains
// every needle (case-, accent- and Turkish-dotless-i-insensitive). When the
// same fact lives in two files, { anyOf: [ref, ref] } accepts either.

export const GROUPS = ["direct", "multi-session", "knowledge-update", "temporal", "abstention"];
export const K = 5;

export function normalize(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/ı/g, "i")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function matchesRef(memory, ref) {
  if (ref.anyOf) return ref.anyOf.some((alt) => matchesRef(memory, alt));
  const source = String(memory?.metadata?.source ?? memory?.source ?? "");
  const text = normalize(memory?.memory ?? memory?.text ?? "");
  if (ref.source && !source.startsWith(ref.source)) return false;
  return (ref.text || []).every((needle) => text.includes(normalize(needle)));
}

export function validateQuestions(questions) {
  const errors = [];
  const ids = new Set();
  for (const q of questions) {
    const at = q.id || "(missing id)";
    if (!q.id || ids.has(q.id)) errors.push(`${at}: id missing or duplicated`);
    ids.add(q.id);
    if (!GROUPS.includes(q.group)) errors.push(`${at}: unknown group ${q.group}`);
    if (!String(q.query || "").trim()) errors.push(`${at}: empty query`);
    const expected = q.expected || [];
    if (q.group === "abstention" && expected.length) errors.push(`${at}: abstention questions expect nothing`);
    if (q.group !== "abstention" && !expected.length) errors.push(`${at}: needs at least one expected ref`);
    for (const ref of [...expected, ...(q.forbidden || [])].flatMap((r) => r.anyOf || [r])) {
      if (!ref.source && !(ref.text || []).length) errors.push(`${at}: a ref needs a source or text needles`);
    }
  }
  return errors;
}

// One question against the ranked memories get_context returned.
export function scoreQuestion(q, matches, k = K) {
  const top = matches.slice(0, k);
  const expected = q.expected || [];
  const forbidden = q.forbidden || [];
  const foundTop = expected.map((ref) => top.some((m) => matchesRef(m, ref)));
  const foundAll = expected.map((ref) => matches.some((m) => matchesRef(m, ref)));
  // Everything returned lands in the agent's context, so a superseded fact
  // anywhere in the list counts, not just in the top k.
  const forbiddenFound = forbidden.map((ref) => matches.some((m) => matchesRef(m, ref)));
  const share = (flags) => (flags.length ? flags.filter(Boolean).length / flags.length : null);
  return {
    recallAtK: share(foundTop),
    recallAll: share(foundAll),
    foundTop,
    forbiddenFound,
    wrong: forbidden.length ? forbiddenFound.some(Boolean) : null,
    returned: matches.length,
    abstained: matches.length === 0,
    correctAbstention: q.group === "abstention" ? matches.length === 0 : null,
  };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (x, d = 3) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

// Nearest-rank percentile.
export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

// rows: [{ group, variant, latencyMs, score }]
export function aggregate(rows) {
  const answerable = rows.filter((r) => r.group !== "abstention");
  const withForbidden = rows.filter((r) => r.score.wrong !== null);
  const abstention = rows.filter((r) => r.group === "abstention");
  const latencies = rows.map((r) => r.latencyMs);
  return {
    questions: rows.length,
    recallAt5: round(mean(answerable.map((r) => r.score.recallAtK))),
    recallAll: round(mean(answerable.map((r) => r.score.recallAll))),
    wrongMemoryRate: round(mean(withForbidden.map((r) => (r.score.wrong ? 1 : 0)))),
    abstentionAccuracy: round(mean(abstention.map((r) => (r.score.correctAbstention ? 1 : 0)))),
    falseAbstentionRate: round(mean(answerable.map((r) => (r.score.abstained ? 1 : 0)))),
    latencyP50Ms: round(percentile(latencies, 50), 0),
    latencyP95Ms: round(percentile(latencies, 95), 0),
  };
}

export function breakdown(rows, key) {
  const out = {};
  for (const value of [...new Set(rows.map((r) => r[key]))].sort()) out[value] = aggregate(rows.filter((r) => r[key] === value));
  return out;
}

// Regression = worse than the pinned baseline by more than the tolerance.
// Only questions whose definition is unchanged since the baseline are
// compared, so editing or adding questions never fakes a regression.
export const TOLERANCE = {
  recallAt5: 0.05, // about 2 of 40 questions
  wrongMemoryRate: 0.001, // any new superseded fact surfacing
  abstentionAccuracy: 0.001, // any abstention question newly answered
  latencyP95Ratio: 1.5, // and at least latencyP95MinMs slower
  latencyP95MinMs: 250,
};

export function compare(baselineRows, currentRows, tolerance = TOLERANCE) {
  const baseByKey = new Map(baselineRows.map((r) => [`${r.id}:${r.hash}`, r]));
  const common = currentRows.filter((r) => baseByKey.has(`${r.id}:${r.hash}`));
  const before = aggregate(common.map((r) => baseByKey.get(`${r.id}:${r.hash}`)));
  const after = aggregate(common);
  const regressions = [];
  const worse = (metric, higherIsBetter, tol) => {
    const b = before[metric], a = after[metric];
    if (b == null || a == null) return;
    if (higherIsBetter ? b - a > tol : a - b > tol) regressions.push({ metric, before: b, after: a });
  };
  worse("recallAt5", true, tolerance.recallAt5);
  worse("wrongMemoryRate", false, tolerance.wrongMemoryRate);
  worse("abstentionAccuracy", true, tolerance.abstentionAccuracy);
  const b95 = before.latencyP95Ms, a95 = after.latencyP95Ms;
  if (b95 != null && a95 != null && a95 > b95 * tolerance.latencyP95Ratio && a95 - b95 >= tolerance.latencyP95MinMs) {
    regressions.push({ metric: "latencyP95Ms", before: b95, after: a95 });
  }
  return { compared: common.length, before, after, regressions };
}
