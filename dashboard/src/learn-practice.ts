export const PRACTICE_MODES = ["understand", "apply", "rehearse"] as const;
export type PracticeMode = (typeof PRACTICE_MODES)[number];
export const PRACTICE_TOPIC_LIMIT = 2000;

export interface PracticeExercise {
  title: string;
  goal: string;
  example: string;
  prompt: string;
  hint: string;
  criteria: string;
  starterJson?: string;
  selfGuided?: true;
}

export interface PracticeFeedback {
  observation: string;
  nextMove: string;
  ready: boolean;
}

export interface PracticeSummary {
  id: number;
  topic: string;
  mode: PracticeMode;
  title: string;
  attempts: number;
}

export interface PracticeSession extends PracticeSummary {
  exercise: Omit<PracticeExercise, "criteria">;
  answer: string | null;
  feedback: PracticeFeedback | null;
}

/** Local and static workspaces use the same exercises without making model calls. */
const SELF_GUIDED: Record<PracticeMode, Omit<PracticeExercise, "selfGuided">> = {
  understand: {
    title: "Explain one idea",
    goal: "Put an idea from your learning goal into your own words.",
    example: "A clear explanation starts with what the idea does, gives a concrete example, and says where the example stops applying.",
    prompt: "Pick one idea from your learning goal. Explain it to someone seeing it for the first time. Use an example of your own.",
    hint: "Start with what would change if the idea did not exist.",
    criteria: "Check that your explanation names the idea, shows what it does with one concrete example, and uses terms your listener already knows.",
  },
  apply: {
    title: "Try it on a real problem",
    goal: "Use what you know to make a concrete decision or solve a small problem.",
    example: "Name the situation, choose one action, and state what result would tell you it worked.",
    prompt: "Pick a small situation where you could use this skill. What would you do first, why, and how would you tell if it worked?",
    hint: "Pick a situation small enough to describe in two sentences.",
    criteria: "Check that your action fits the situation and that you defined a result someone could observe.",
  },
  rehearse: {
    title: "Practice one short take",
    goal: "Make one clear point for a specific audience.",
    example: "Start with the point you want a listener to remember. Give an example they would recognise. End by telling them why it matters.",
    prompt: "Choose someone who would benefit from hearing about this topic. Give them a 30-second explanation or practice the first thing you would say.",
    hint: "Think about what your listener already understands and the one thing they need from you.",
    criteria: "Check that the point comes early, the example fits this listener, and the ending makes the point easy to remember.",
  },
};

export function selfGuidedExercise(mode: PracticeMode, followUp: boolean): PracticeExercise {
  const exercise = SELF_GUIDED[mode];
  if (!followUp) return { ...exercise, selfGuided: true };
  return {
    ...exercise,
    title: mode === "understand" ? "Explain it with a new example" : mode === "apply" ? "Apply it in a different situation" : "Try a different audience",
    prompt: mode === "understand"
      ? "Pick a different example for the same idea. Explain what still works and where this example stops fitting."
      : mode === "apply"
        ? "Choose a different situation for the same skill. What would you keep from your first approach, and what would you change?"
        : "Try your explanation again for a different audience. Change one example or phrase to make the point easier for them to follow.",
    selfGuided: true,
  };
}

/** Keeps the receiver available to people who started the original JSON exercise. */
export function checkSamplePayload(answer: string): PracticeFeedback {
  let value: { event?: unknown; call?: { id?: unknown; duration_seconds?: unknown } } | null;
  try { value = JSON.parse(answer); } catch {
    return { observation: "400 Bad Request. The receiver couldn't read the JSON.", nextMove: "Check for a missing quote, comma or bracket, then run it again.", ready: false };
  }
  if (value?.event !== "call.ended" || value.call?.id !== "c42") {
    return { observation: "422 Unprocessable Content. The receiver could read the JSON, but the event or call ID didn't match.", nextMove: "Keep the event as call.ended and the ID as c42 inside call.", ready: false };
  }
  if (value.call.duration_seconds !== 38) {
    return { observation: "422 Unprocessable Content. The receiver didn't find the expected number at call.duration_seconds.", nextMove: "Put duration_seconds inside call and set it to 38 without quotes.", ready: false };
  }
  return { observation: "200 OK. The receiver saved a duration of 38 seconds for call c42.", nextMove: "Next, think about what happens if the same event arrives more than once.", ready: true };
}

export function selfGuidedFeedback(criteria: string): PracticeFeedback {
  return {
    observation: "Compare your answer with the points below.",
    nextMove: criteria,
    ready: false,
  };
}
