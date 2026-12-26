// Learn's background Claude jobs. All three run off-request and detached, and
// all write back as the owning user: Learn is PRIVATE, so the login is captured
// at schedule time and every DB write runs inside runAsUser(login, ...) rather
// than trusting ambient context on a detached task.
//
//   1. steps  — when a quest is created or regenerated: 5-8 steps, each an
//               action with a proof kind, a bar and a day budget; the last one
//               is the gate (someone other than the user, or a live run).
//   2. judge  — when proof lands on a step: pass or miss against the bar. A
//               miss shrinks the step so the next try is smaller, never a
//               longer explanation.
//   3. scroll — when the user is stuck: a 10-minute unblock (the idea, a tiny
//               example, a write-it-from-scratch probe), stored on the step.
//
// The panel polls /api/learn and picks results up when statuses flip.
//
// A quest, its steps and its proof are the user's own words. The owner's go to
// Claude as before; anybody else's go to a sealed call, which has no tool and
// opens no file (lib/ai/claude.ts).

import { spawnOneShot } from "./ai";
import { DEFAULT_MENTOR_MODEL } from "./models";
import { OWNER } from "./owner";
import {
  runAsUser,
  members,
  getLearnSkill,
  getLearnLesson,
  createLearnLesson,
  clearLearnLessons,
  patchLearnSkill,
  patchLearnLesson,
  passLearnLesson,
  missLearnLesson,
} from "./db";


function runClaude(prompt: string, login: string): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawnOneShot(login === OWNER.login, ["-p", "--model", DEFAULT_MENTOR_MODEL, "--max-budget-usd", "0.50", prompt], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });
    child.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    child.on("error", () => resolve(""));
    child.on("close", (code) => resolve(code === 0 ? out : ""));
  });
}

function firstJson(raw: string): unknown {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

const str = (v: unknown): string => String(v ?? "").trim();

// A single emoji (allowing ZWJ/variation sequences), nothing else.
function firstEmoji(s: string): string | null {
  const m = s.match(/\p{Extended_Pictographic}(‍\p{Extended_Pictographic}|️)*/u);
  return m ? m[0] : null;
}

// ── 1. steps ────────────────────────────────────────────────────────────────

const PROOF_KINDS = new Set(["link", "file", "screenshot", "recording", "photo", "quote", "other"]);

type QuestRow = { topic: string; mission: string | null; known: string | null; success: string | null; weeks: number };

function buildStepsPrompt(q: QuestRow): string {
  return [
    "You design a quest: a short run of concrete steps that take one person from where they are to a real outcome other people can see. They want to achieve, not study. Learning happens only as the smallest thing needed to clear the next step.",
    "",
    `QUEST: ${q.topic}`,
    q.mission ? `OUTCOME (what exists when it's done): ${q.mission}` : "",
    q.known ? `ALREADY HAS OR KNOWS (skip it): ${q.known}` : "",
    q.success ? `GATE (who confirms it's real, or the live run that proves it): ${q.success}` : "GATE: not given — make the last step a real test in front of someone else.",
    `TIME: ${q.weeks} week${q.weeks === 1 ? "" : "s"}`,
    "",
    "Design 5-8 steps. Rules:",
    "- Every step is ONE action phrased as an instruction (build, write, send, record, show, run), doable in one sitting of 15-90 minutes. Never 'learn about' or 'understand'. If a concept is needed, fold the smallest piece of it into the action itself.",
    "- Every step ends in PROOF the person can attach. proof_kind is one of: link, file, screenshot, recording, photo, quote (what someone else said), other.",
    "- Every step has a BAR: one sentence a stranger could use to say pass or fail from the proof alone. Specific and checkable, never 'looks good' or 'feels ready'.",
    "- Steps build on each other. Step 1 is small and happens today.",
    "- The LAST step is the gate. It must involve someone other than the person (a user, a listener, a client, a reviewer) or a live run in the real place, matching GATE above. Mark it \"gate\": true. Exactly one gate, always last.",
    "- days: how many days this step should take. The sum of all days fits inside TIME.",
    "- Skip anything covered by ALREADY HAS OR KNOWS. No rookie basics.",
    "- title: max 5 words. action: 1-3 sentences, concrete enough to start now.",
    "- Also pick one emoji for the quest: an object or tool, not a face.",
    "",
    "Reply with ONLY compact JSON, no prose, no code fence:",
    '{"emoji":"🧭","steps":[{"title":"...","action":"...","proof_kind":"link","bar":"...","days":2,"gate":false}]}',
  ].filter(Boolean).join("\n");
}

interface ParsedStep { title: string; action: string | null; proofKind: string; bar: string | null; days: number | null; gate: boolean }

function parseSteps(parsed: unknown): ParsedStep[] {
  const o = parsed as { steps?: unknown } | null;
  if (!o || !Array.isArray(o.steps)) return [];
  const steps = o.steps
    .map((s: unknown): ParsedStep | null => {
      const x = s as { title?: unknown; action?: unknown; proof_kind?: unknown; bar?: unknown; days?: unknown; gate?: unknown };
      const title = str(x?.title);
      if (!title) return null;
      const kind = str(x?.proof_kind).toLowerCase();
      const days = Number(x?.days);
      return {
        title,
        action: str(x?.action) || null,
        proofKind: PROOF_KINDS.has(kind) ? kind : "other",
        bar: str(x?.bar) || null,
        days: Number.isFinite(days) && days >= 1 ? Math.round(days) : null,
        gate: x?.gate === true || x?.gate === "true",
      };
    })
    .filter((s): s is ParsedStep => s !== null)
    .slice(0, 8);
  // Exactly one gate, always last: the generator's flag is advisory.
  steps.forEach((s) => { s.gate = false; });
  if (steps.length) steps[steps.length - 1]!.gate = true;
  return steps;
}

const stepsInFlight = new Set<number>();

export function scheduleLearnPathFill(skillId: number, login: string): void {
  if (!members.aiAllowed(login)) return; // AI off for this member (Members page)
  if (stepsInFlight.has(skillId)) return;
  stepsInFlight.add(skillId);
  setTimeout(() => {
    void runStepsFill(skillId, login).finally(() => stepsInFlight.delete(skillId));
  }, 50);
}

async function runStepsFill(skillId: number, login: string): Promise<void> {
  const quest = runAsUser(login, () => getLearnSkill(skillId));
  if (!quest) return;
  try {
    const raw = await runClaude(buildStepsPrompt(quest), login);
    const parsed = firstJson(raw);
    const steps = parseSteps(parsed);
    runAsUser(login, () => {
      if (!steps.length) {
        patchLearnSkill(skillId, { path_status: "failed" });
        return;
      }
      // Regen: replace whatever was there. Fresh quest: clear is a no-op.
      clearLearnLessons(skillId);
      steps.forEach((s, i) => {
        createLearnLesson({ skillId, seq: i + 1, title: s.title, exercise: s.action, bar: s.bar, proofKind: s.proofKind, isGate: s.gate, days: s.days });
      });
      const emoji = firstEmoji(str((parsed as { emoji?: unknown } | null)?.emoji));
      patchLearnSkill(skillId, { path_status: "ready", ...(emoji ? { emoji } : {}) });
    });
  } catch (e) {
    console.error(`[learn] steps for quest#${skillId} failed:`, e instanceof Error ? e.message : String(e));
    runAsUser(login, () => patchLearnSkill(skillId, { path_status: "failed" }));
  }
}

// ── 2. judge ────────────────────────────────────────────────────────────────

function buildJudgePrompt(q: QuestRow, step: { title: string; exercise: string | null; bar: string | null; proof_kind: string | null; proof: string | null; proof_url: string | null; is_gate: number }): string {
  return [
    "You judge whether a piece of proof clears a step's bar. Be fair and literal: the bar is the test, not your taste. The person is doing this for real. A pass means the bar is met from the proof alone; a miss names exactly what is missing.",
    "",
    `QUEST: ${q.topic}${q.mission ? ` — OUTCOME: ${q.mission}` : ""}`,
    `STEP: ${step.title}${step.exercise ? ` — ${step.exercise}` : ""}${step.is_gate ? " (this is the GATE: someone else, or a live run, must be in the proof)" : ""}`,
    `BAR: ${step.bar ?? "(no bar written — judge against the step's action)"}`,
    `PROOF KIND EXPECTED: ${step.proof_kind ?? "any"}`,
    `PROOF TEXT: ${step.proof ?? "(empty)"}`,
    `PROOF LINK: ${step.proof_url ?? "(none)"}`,
    "You cannot open links. Judge from the text. If the text is too thin to tell, that is a miss, and the note says what to paste next time.",
    "",
    "Reply with ONLY compact JSON, no prose, no code fence. Either",
    '{"verdict":"pass","note":"one or two sentences: what specifically cleared the bar"}',
    "or",
    '{"verdict":"miss","note":"one or two sentences: exactly what is missing","smaller":{"title":"max 5 words","action":"a smaller version of the same step, under 30 minutes, that still ends in proof","bar":"one checkable sentence"}}',
    "On a miss: shrink, don't lecture. The smaller step keeps the same direction, removes scope, and names the first concrete move.",
  ].join("\n");
}

const judgeInFlight = new Set<number>();

export function scheduleLearnJudge(lessonId: number, login: string): void {
  if (!members.aiAllowed(login)) return; // AI off for this member (Members page)
  if (judgeInFlight.has(lessonId)) return;
  judgeInFlight.add(lessonId);
  setTimeout(() => {
    void runJudge(lessonId, login).finally(() => judgeInFlight.delete(lessonId));
  }, 50);
}

const JUDGE_DOWN = "The judge didn't answer. If the bar is met, mark it passed yourself; otherwise try again.";

async function runJudge(lessonId: number, login: string): Promise<void> {
  const ctx = runAsUser(login, () => {
    const step = getLearnLesson(lessonId);
    const quest = step ? getLearnSkill(step.skill_id) : null;
    return step && quest ? { step, quest } : null;
  });
  if (!ctx) return;
  try {
    const raw = await runClaude(buildJudgePrompt(ctx.quest, ctx.step), login);
    const parsed = firstJson(raw) as { verdict?: unknown; note?: unknown; smaller?: unknown } | null;
    const verdict = str(parsed?.verdict).toLowerCase();
    const note = str(parsed?.note);
    runAsUser(login, () => {
      // The user may have reopened or re-proved meanwhile; only act on a step still waiting on us.
      const fresh = getLearnLesson(lessonId);
      if (!fresh || fresh.verdict !== "judging") return;
      if (verdict === "pass") {
        passLearnLesson(lessonId, note || null);
      } else if (verdict === "miss") {
        const sm = (parsed?.smaller ?? null) as { title?: unknown; action?: unknown; bar?: unknown } | null;
        missLearnLesson(lessonId, note || "Missed the bar.", sm ? { title: str(sm.title) || null, exercise: str(sm.action) || null, bar: str(sm.bar) || null } : null);
      } else {
        patchLearnLesson(lessonId, { verdict: null, verdict_note: JUDGE_DOWN });
      }
    });
  } catch (e) {
    console.error(`[learn] judge for step#${lessonId} failed:`, e instanceof Error ? e.message : String(e));
    runAsUser(login, () => patchLearnLesson(lessonId, { verdict: null, verdict_note: JUDGE_DOWN }));
  }
}

// ── 3. scroll ───────────────────────────────────────────────────────────────

function buildScrollPrompt(q: QuestRow, step: { title: string; exercise: string | null; bar: string | null; stuck: string | null }): string {
  return [
    "Write a scroll: a 10-minute unblock for someone stuck on one step of a real quest. They want to get the step done, not study the field. They are an experienced builder; skip rookie basics unless the stuck note asks for them.",
    "",
    `QUEST: ${q.topic}${q.mission ? ` — OUTCOME: ${q.mission}` : ""}`,
    `STEP: ${step.title}${step.exercise ? ` — ${step.exercise}` : ""}`,
    step.bar ? `BAR: ${step.bar}` : "",
    `STUCK ON: ${step.stuck ?? "(not said — infer the one concept this step needs)"}`,
    "",
    "Write plain, direct prose in markdown with exactly these three headings:",
    "## The idea",
    "Max 120 words: the one concept the step actually needs. Nothing adjacent.",
    "## Tiny example",
    "The smallest complete example in their actual context, using the real names from the step. Code or text as the step needs.",
    "## Now you",
    "One write-it-from-scratch probe: a 5-10 minute task they do without help that proves the idea stuck, and how they'd know it worked. No answer.",
    "",
    "No greeting, no encouragement, no closing line.",
  ].filter(Boolean).join("\n");
}

const scrollInFlight = new Set<number>();

export function scheduleLearnScroll(lessonId: number, login: string): void {
  if (!members.aiAllowed(login)) return; // AI off for this member (Members page)
  if (scrollInFlight.has(lessonId)) return;
  scrollInFlight.add(lessonId);
  setTimeout(() => {
    void runScroll(lessonId, login).finally(() => scrollInFlight.delete(lessonId));
  }, 50);
}

async function runScroll(lessonId: number, login: string): Promise<void> {
  const ctx = runAsUser(login, () => {
    const step = getLearnLesson(lessonId);
    const quest = step ? getLearnSkill(step.skill_id) : null;
    return step && quest ? { step, quest } : null;
  });
  if (!ctx) return;
  try {
    const raw = (await runClaude(buildScrollPrompt(ctx.quest, ctx.step), login)).trim();
    const body = raw.includes("## ") ? raw.slice(raw.indexOf("## ")) : raw;
    runAsUser(login, () => {
      if (!body) patchLearnLesson(lessonId, { scroll_status: "failed" });
      else patchLearnLesson(lessonId, { scroll: body, scroll_status: "ready" });
    });
  } catch (e) {
    console.error(`[learn] scroll for step#${lessonId} failed:`, e instanceof Error ? e.message : String(e));
    runAsUser(login, () => patchLearnLesson(lessonId, { scroll_status: "failed" }));
  }
}
