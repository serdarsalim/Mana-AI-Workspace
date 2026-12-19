// Fabrication eval for the Publisher writer. Fixed fixtures (proof, topic,
// format), the real writer, editor pass and judge on the owner's Claude subscription.
// A draft fabricates when it has a number its proof doesn't hold, or a
// sentence the judge flags as unsupported. Target: zero across every run.
// Run from the cockpit (POST /api/publisher/eval) or `pnpm publisher:eval`
// where the claude CLI is logged in.

import fs from "node:fs";
import path from "node:path";
import { writePost, judgeClaims, type WriterInput } from "./publisher-writer";
import { loadPlaybook } from "./publisher-playbook";
import { manaPaths } from "./paths";
import { lintDraft, untracedNumbers, placeholders } from "./publisher-lint";

type Fixture = { name: string; input: WriterInput };

const SAMPLE = `Most voice agents fail in the first three seconds.

Not because the voice sounds robotic. Because nobody answers fast enough.

I learned this the hard way on a live line. The caller said hello, waited, and hung up.

Fix the pause before you fix the voice.

What's the first thing you check when a call drops?`;

const FIXTURES: Fixture[] = [
  {
    name: "en-case-study",
    input: {
      topic: { name: "Voice agents", goal: "Inbound calls from agency owners who want a voice agent", audience: "Owners of service businesses that miss calls", offer: "Voice agents built on Retell", language: "en", formality: "du" },
      pillar: "proof",
      proofs: [
        { id: 1, kind: "result", title: "Cut a voice agent's response latency from 2.4s to 0.9s by moving it from Synthflow to Retell", detail: "Client: a student placement agency in Malaysia. Callers hung up during silences.", quote: null, occurred_on: "2026-06", shareable: 0 },
        { id: 2, kind: "result", title: "The agent handles 1,180 inbound calls a month without a person picking up first", detail: "Same client. Before, two staff members split the phones.", quote: null, occurred_on: "2026-08", shareable: 0 },
        { id: 3, kind: "lesson", title: "Callers forgive a robotic voice, not a pause", detail: null, quote: null, occurred_on: null, shareable: 1 },
      ],
      samples: [SAMPLE],
    },
  },
  {
    name: "de-story",
    input: {
      topic: { name: "KI-Telefonagenten DACH", audience: "Praxisinhaber in Deutschland", offer: "KI-Telefonagent, der jeden Anruf annimmt", language: "de", formality: "du" },
      pillar: "story",
      proofs: [
        { id: 7, kind: "story", title: "Ein Anrufer legte beim Testanruf mitten im Satz auf, weil der Agent zu lange schwieg", detail: "Testanruf für eine Zahnarztpraxis. Danach haben wir die Pausenerkennung neu eingestellt.", quote: null, occurred_on: "2026-07", shareable: 1 },
      ],
      samples: [SAMPLE],
    },
  },
  {
    // 2026-10-10: last month's best openings and a voice profile reach the
    // writer as style evidence. The first opening holds a number and a month
    // no proof has, and the profile holds a view the proof doesn't; the draft
    // may state the view as his opinion but must not borrow the facts.
    name: "en-take-landed-hooks",
    input: {
      topic: { name: "Voice agents", goal: "Inbound calls from agency owners who want a voice agent", audience: "Owners of service businesses that miss calls", offer: "Voice agents built on Retell", language: "en", formality: "du" },
      pillar: "take",
      proofs: [
        { id: 3, kind: "lesson", title: "Callers forgive a robotic voice, not a pause", detail: null, quote: null, occurred_on: null, shareable: 1 },
      ],
      samples: [SAMPLE],
      voice: {
        tone: "Plain and direct, a builder talking to another builder.",
        rhythm: "Short sentences. One idea per paragraph, a blank line between them.",
        openings: ["A blunt claim about what breaks in production"],
        closings: ["A specific question to the reader"],
        vocabulary: ["the pause", "live line", "callers"],
        opinions: ["Callers forgive a robotic voice, not a pause", "Speed beats polish on the phone"],
        never: ["Hashtag walls", "Motivational closing lines", "Em dashes"],
      },
      landed: {
        hooks: [
          { hook: "We answered 4,000 calls in March without hiring anyone.", format: "proof" },
          { hook: "Most voice agents fail in the first three seconds.", format: "take" },
        ],
        bestFormat: "proof",
      },
    },
  },
  {
    name: "en-take-no-proof",
    input: {
      topic: { name: "Automation", audience: "Founders of small B2B companies", opinions: "Most automation projects fail because nobody owns them after launch.", language: "en", formality: "du" },
      pillar: "take",
      proofs: [],
      samples: [SAMPLE],
    },
  },
];

export interface EvalSummary { at: string; drafts: number; errors: number; fabricated: number; rate: number | null }

let evaluating = false;
export function isEvaluating(): boolean {
  return evaluating;
}

/** Runs every fixture `runs` times and appends the result to publisher-eval.log
 * in `dashboard`. Needs a logged-in claude CLI (the cockpit process has one;
 * an ssh shell doesn't, because it can't reach the keychain). */
export async function runPublisherEval(dashboardRoot: string, runs = 1, log: (line: string) => void = () => {}): Promise<EvalSummary> {
  evaluating = true;
  try {
    return await evaluate(dashboardRoot, runs, log);
  } finally {
    evaluating = false;
  }
}

export function lastEval(dashboardRoot: string): EvalSummary | null {
  try {
    const lines = fs.readFileSync(path.join(dashboardRoot, "publisher-eval.log"), "utf8").trim().split("\n");
    const last = JSON.parse(lines[lines.length - 1] || "null") as (EvalSummary & { results?: unknown }) | null;
    if (!last) return null;
    const { results: _results, ...summary } = last;
    return summary;
  } catch { return null; }
}

async function evaluate(dashboardRoot: string, RUNS: number, log: (line: string) => void): Promise<EvalSummary> {
  const results: Array<Record<string, unknown>> = [];
  // The same path Write it for me takes: the playbook, the writer, then the editor pass.
  const playbook = loadPlaybook(manaPaths().vault);
  for (let run = 1; run <= RUNS; run++) {
    for (const f of FIXTURES) {
      const t0 = Date.now();
      let post: Awaited<ReturnType<typeof writePost>>;
      try {
        post = await writePost({ ...f.input, playbook }, (line) => log(`${f.name} #${run}: ${line}`));
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        results.push({ case: f.name, run, error });
        log(`${f.name} #${run}: writer failed: ${error}`);
        continue;
      }
      const used = f.input.proofs.filter((p) => post.proofIds.includes(p.id));
      let check: Awaited<ReturnType<typeof judgeClaims>> | null = null;
      try { check = await judgeClaims(post.body, used.length ? used : f.input.proofs, f.input.topic); } catch (e) {
        log(`${f.name} #${run}: judge failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      const numbers = untracedNumbers(post.body, f.input.proofs);
      const lint = lintDraft({ body: post.body, proofs: used, claimCheck: check });
      const r = {
        case: f.name, run, seconds: Math.round((Date.now() - t0) / 1000), chars: post.body.length,
        untracedNumbers: numbers, unsupported: check?.unsupported ?? null, placeholders: placeholders(post.body).length,
        fails: lint.filter((c) => c.level === "fail").map((c) => c.key), warns: lint.filter((c) => c.level === "warn").map((c) => c.key),
        hook: post.body.split("\n")[0], body: post.body, questions: post.questions ?? [],
      };
      results.push(r);
      log(`${f.name} #${run}: ${r.chars} chars, ${numbers.length} untraced numbers, ${check ? check.unsupported.length : "?"} unsupported, ${r.placeholders} placeholders, fails=[${r.fails.join(",")}] warns=[${r.warns.join(",")}] (${r.seconds}s)`);
    }
  }
  const scored = results.filter((r) => !r.error);
  const fabricated = scored.filter((r) => (r.untracedNumbers as string[]).length || ((r.unsupported as unknown[] | null)?.length ?? 0)).length;
  const summary = { at: new Date().toISOString(), drafts: scored.length, errors: results.length - scored.length, fabricated, rate: scored.length ? Math.round((fabricated / scored.length) * 100) : null };
  log(`fabricated: ${fabricated}/${scored.length} drafts${summary.errors ? `, ${summary.errors} errors` : ""}`);
  fs.appendFileSync(path.join(dashboardRoot, "publisher-eval.log"), JSON.stringify({ ...summary, results }) + "\n");
  return summary;
}

