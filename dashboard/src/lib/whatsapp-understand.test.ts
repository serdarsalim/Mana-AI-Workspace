// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { AiProviderOffError, standInFor, type Checked } from "./ai";
import { MAX_NOTES, NOTE_CHARS, SYSTEM, checkUnderstood, understand, understandArgs, understandPrompt, type Understood } from "./whatsapp-understand";

const CLAUDE = { model: "claude-opus-5-6", effort: "normal" } as const;
const GOOD = { file: "auto", tasks: "off", briefs: "auto", notes: ["Answers in Turkish"], asks: ["voice"] };
const flag = (args: string[], f: string): string | undefined => args[args.indexOf(f) + 1];

// ── what it asks: one answer, with nothing to reach for
{
  const instructions = "Don't add tasks.\nMaya runs the office.";
  const args = understandArgs({ chat: 'Quote "portal"', instructions, claude: CLAUDE });
  assert.deepEqual([flag(args, "--model"), flag(args, "--tools"), flag(args, "--setting-sources"), flag(args, "--system-prompt")], ["claude-opus-5-6", "", "", SYSTEM]);
  assert.ok(args.includes("--strict-mcp-config") && args.includes("--no-session-persistence") && args.includes("--max-budget-usd"));
  assert.equal(args.includes("--effort"), false, "normal is the CLI's own");
  assert.equal(flag(understandArgs({ chat: "x", instructions, claude: { model: "claude-sonnet-5-6", effort: "low" } }), "--effort"), "low");
  assert.equal(understandArgs({ chat: "x", instructions, claude: { model: "claude-haiku-4-5-20251001", effort: "low" } }).includes("--effort"), false, "a model without an effort setting");
  const prompt = args.at(-1)!;
  assert.equal(prompt, understandPrompt({ chat: 'Quote "portal"', instructions }));
  assert.ok(prompt.includes(`<<<INSTRUCTIONS\n${instructions}\nINSTRUCTIONS>>>`) && prompt.includes('"Quote \\"portal\\""'));
  assert.ok(standInFor(args), "with Claude off and OpenAI on, the stand-in can answer it");
}

// ── what it takes for an answer: strict, and never the owner's two choices
{
  const ok = (v: unknown) => (checkUnderstood(v as Record<string, unknown>) as { value: Understood }).value;
  const problem = (v: unknown) => (checkUnderstood(v as Record<string, unknown>) as { problem?: string }).problem;
  assert.deepEqual(ok(GOOD), { does: { file: "auto", tasks: "off", briefs: "auto", notes: ["Answers in Turkish"] }, asks: ["voice"] });
  assert.deepEqual(ok({ ...GOOD, replies: "live", voice: "everyone", of: "x", asks: ["replies", "voice", "money", 3] }), { does: { file: "auto", tasks: "off", briefs: "auto", notes: ["Answers in Turkish"] }, asks: ["voice", "replies"] });
  for (const bad of ["on", true, undefined, null, "AUTO"]) assert.match(problem({ ...GOOD, tasks: bad }) ?? "", /must each be "auto" or "off"/, String(bad));
  assert.match(problem({ ...GOOD, notes: "Answers in Turkish" }) ?? "", /notes must be a list/);
  assert.match(problem({ ...GOOD, notes: [{ text: "x" }] }) ?? "", /notes must be a list/);
  assert.deepEqual(ok({ ...GOOD, asks: undefined }).asks, []);
  const tidy = ok({ ...GOOD, notes: ["- Answers in\n  Turkish.", "Answers in Turkish", "", "x".repeat(400), ...Array.from({ length: 10 }, (_, i) => `Line ${i}`)] }).does.notes;
  assert.deepEqual([tidy[0], tidy[1]!.length, tidy[1]!.endsWith("…"), tidy.length], ["Answers in Turkish", NOTE_CHARS, true, MAX_NOTES], "one line each, once, short, and only so many");
}

// ── the call: the account's Claude, checked by the rules above; what stops it passes through
{
  let asked: { args: string[]; timeoutMs?: number } | null = null;
  const run = (answer: Record<string, unknown>) => (async <T>(args: string[], check: (v: Record<string, unknown>) => Checked<T>, timeoutMs?: number): Promise<T> => {
    asked = { args, timeoutMs };
    const r = check(answer);
    if ("problem" in r) throw new Error(r.problem);
    return r.value;
  });
  const o = { chat: "Quote portal", instructions: "Answer in Turkish.", claude: CLAUDE };
  assert.deepEqual((await understand(o, run(GOOD))).asks, ["voice"]);
  assert.deepEqual(asked!.args, understandArgs(o));
  assert.ok(2 * asked!.timeoutMs! < 100_000, "asked twice, it still answers before Cloudflare gives up");
  await assert.rejects(understand(o, run({ ...GOOD, file: "maybe" })), /must each be/);
  await assert.rejects(understand(o, async () => { throw new AiProviderOffError("off"); }), AiProviderOffError);
}

console.log("WhatsApp instructions: one Claude call with no tools; its answer checked key by key; Replies and Voice only ever named, never set.");
