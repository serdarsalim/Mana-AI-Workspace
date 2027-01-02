// The rules a learning path follows, in one place: they check what Claude wrote, they are the format Claude is given
// (FORMAT), and the types come from them. So the three can't disagree. Whatever checkPath lets through can be drawn as an
// island and played, whatever the topic.
import { KINDS, LANDS, LOOKS, THINGS, type Kind, type Land, type Look, type Thing } from "../learn-path";

// ── Rules ──
// read: a clean copy of the value; what is wrong goes into bad, with its place. says: the same rule in words.
interface Rule<T> { read(v: unknown, at: string, bad: string[]): T; says: string }
type Out<R> = R extends Rule<infer T> ? T : never;

const text = (max: number, what = "text"): Rule<string> => ({
  says: `"${what}, ${max} characters at most"`,
  read(v, at, bad) {
    // Claude likes long dashes and Mana's texts have none.
    const s = typeof v === "string" ? v.replace(/\s*[—–]\s+/g, ", ").replace(/\s+/g, " ").trim() : "";
    if (!s) bad.push(`${at}: missing`);
    else if (s.length > max) bad.push(`${at}: ${s.length} characters, ${max} at most`);
    return s;
  },
});
const whole = (min: number, max: number, what = "number"): Rule<number> => ({
  says: `<${what}, ${min} to ${max}>`,
  read(v, at, bad) { const ok = typeof v === "number" && Number.isInteger(v) && v >= min && v <= max; if (!ok) bad.push(`${at}: must be a whole number from ${min} to ${max}`); return ok ? v : min; },
});
const one = <T extends string>(of: readonly T[], what?: string): Rule<T> => ({
  says: what ?? of.map((o) => `"${o}"`).join("|"),
  read(v, at, bad) { const ok = of.includes(v as T); if (!ok) bad.push(`${at}: must be one of ${of.join(", ")}`); return ok ? v as T : of[0]!; },
});
const list = <T>(of: Rule<T>, min: number, max: number): Rule<T[]> => ({
  says: `[${of.says}, … ${min} to ${max} of them]`,
  read(v, at, bad) { const a = Array.isArray(v) ? v : []; if (a.length < min || a.length > max) bad.push(`${at}: ${a.length} given, needs ${min} to ${max}`); return a.slice(0, max).map((x, i) => of.read(x, `${at}[${i}]`, bad)); },
});
const maybe = <T>(of: Rule<T>): Rule<T | undefined> => ({ says: `${of.says} (may be left out)`, read: (v, at, bad) => v === undefined || v === null ? undefined : of.read(v, at, bad) });
const yes = (what: string): Rule<true | undefined> => ({ says: `true ${what}, else left out`, read: (v) => v === true ? true : undefined });
const shape = <S extends Record<string, Rule<unknown>>>(s: S, also?: (v: { [K in keyof S]: Out<S[K]> }, at: string, bad: string[]) => void): Rule<{ [K in keyof S]: Out<S[K]> }> => ({
  says: `{${Object.entries(s).map(([k, r]) => `"${k}": ${r.says}`).join(", ")}}`,
  read(v, at, bad) {
    const from = v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {}, out: Record<string, unknown> = {}, before = bad.length;
    for (const [k, r] of Object.entries(s)) { const got = r.read(from[k], at ? `${at}.${k}` : k, bad); if (got !== undefined) out[k] = got; }
    if (also && bad.length === before) also(out as { [K in keyof S]: Out<S[K]> }, at, bad);
    return out as { [K in keyof S]: Out<S[K]> };
  },
});
const youtube: Rule<string> = { says: '"the 11-character YouTube id of a video you found by searching, never one from memory"', read(v, at, bad) { const ok = typeof v === "string" && /^[\w-]{11}$/.test(v); if (!ok) bad.push(`${at}: not a YouTube video id`); return ok ? v : ""; } };
const web: Rule<string> = { says: '"https://…"', read(v, at, bad) { const ok = typeof v === "string" && v.length <= 300 && /^https:\/\/[^\s"<>]+$/.test(v); if (!ok) bad.push(`${at}: must be an https address`); return ok ? v : ""; } };
// JavaScript reads 30 February as 2 March, so the day that comes back has to be the one that was written.
const date: Rule<string> = { says: '"YYYY-MM-DD"', read(v, at, bad) { const ok = typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v); if (!ok) bad.push(`${at}: must be a day on the calendar, written YYYY-MM-DD`); return ok ? v as string : ""; } };
const slug: Rule<string> = { says: '"short-id"', read(v, at, bad) { const ok = typeof v === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(v); if (!ok) bad.push(`${at}: lower-case letters, digits and hyphens, 32 at most`); return ok ? v : ""; } };

// ── What a path is made of ──
const look = one<Look>(Object.keys(LOOKS) as Look[], '"one of the looks"'), thing = one<Thing>(THINGS, '"one of the things"');
const person = shape({ look, name: text(30, "first name"), about: text(60, "who they are, like: runs a small hotel") });
const ask = shape({ ask: text(170, "question"), options: list(text(120, "option"), 2, 4), right: whole(0, 3, "place of the right option, counted from 0"), why: text(260, "why, shown once it is answered") },
  (v, at, bad) => { if (v.right >= v.options.length) bad.push(`${at}.right: there is no option ${v.right}`); if (new Set(v.options).size < v.options.length) bad.push(`${at}.options: two are the same`); });
const show: Rule<Show> = {
  says: '{"as": "flow", "steps": [{"thing": "one of the things", "text": "up to 28 characters"}, … 2 to 5]} or {"as": "versus", "no": "the weak version", "yes": "the strong version"} or {"as": "say", "look": "one of the looks", "text": "what they say"} or {"as": "bars", "unit": "%", "rows": [{"text": "up to 40 characters", "value": 41}, … 2 to 5]} or {"as": "thing", "thing": "one of the things"}',
  read(v, at, bad) {
    const as = one(["flow", "versus", "say", "bars", "thing"] as const).read((v as { as?: unknown } | null)?.as, `${at}.as`, bad);
    return { as, ...SHOWS[as].read(v, at, bad) } as Show;
  },
};
const SHOWS = {
  flow: shape({ steps: list(shape({ thing, text: text(28) }), 2, 5) }),
  versus: shape({ no: text(260), yes: text(260) }),
  say: shape({ look, text: text(200) }),
  bars: shape({ unit: text(24), rows: list(shape({ text: text(40), value: whole(0, 1e6) }), 2, 5) }),
  thing: shape({ thing }),
};
export type Show = { [K in keyof typeof SHOWS]: { as: K } & Out<(typeof SHOWS)[K]> }[keyof typeof SHOWS];

const question = shape({
  id: slug, text: text(130, "what the learner can ask or say"), reply: text(320, "what the client answers"),
  finds: maybe(list(slug, 1, 3)), trust: maybe(whole(-1, 1, "how the client feels about it")), after: maybe(slug),
});

// What each kind needs on top of id, kind, title, minutes and test.
const BODY = {
  watch: shape({ video: youtube, by: text(60, "whose video it is"), from: maybe(whole(0, 36000, "second to start at")), to: maybe(whole(1, 36000, "second to stop at")), asks: list(ask, 1, 4) },
    (v, at, bad) => { if (v.to !== undefined && v.to <= (v.from ?? 0)) bad.push(`${at}.to: must be after from`); }),
  cards: shape({ cards: list(shape({ title: text(60), text: text(300), show: maybe(show) }), 2, 6), asks: list(ask, 1, 3) }),
  pick: shape({ who: person, rounds: list(shape({ says: text(300, "what this person says or what happens"), options: list(shape({ text: text(170, "what the learner could say or do"), good: whole(0, 2, "0 poor, 1 fair, 2 strong"), reply: text(260, "what happens then") }), 2, 4) }), 2, 6) },
    (v, at, bad) => v.rounds.forEach((r, i) => { if (!r.options.some((o) => o.good === 2)) bad.push(`${at}.rounds[${i}]: no option is strong (good: 2)`); })),
  sort: shape({ ask: text(170), bins: list(text(26), 2, 3), items: list(shape({ text: text(120), bin: whole(0, 2, "place of its bin, counted from 0"), why: text(200) }), 4, 10) },
    (v, at, bad) => v.items.forEach((x, i) => { if (x.bin >= v.bins.length) bad.push(`${at}.items[${i}].bin: there is no bin ${x.bin}`); })),
  order: shape({ ask: text(170), items: list(text(110, "a step, in the right order here; the page shuffles them"), 3, 7), why: text(300) }),
  spot: shape({ ask: text(170), of: text(50, "what the text is, like: an offer to a hotel"), parts: list(shape({ text: text(240, "a sentence or two"), flaw: maybe(text(240, "only when it is weak: what is wrong with it and what works better")) }), 4, 12) },
    (v, at, bad) => { const n = v.parts.filter((p) => p.flaw).length; if (n < 2) bad.push(`${at}.parts: at least 2 need a flaw`); if (n === v.parts.length) bad.push(`${at}.parts: at least one has to be fine`); }),
  talk: shape({
    who: person, opening: text(320, "how the client opens, friendly and vague"), turns: whole(4, 10, "how many questions the learner may ask"), facts: list(shape({ id: slug, text: text(110, "a need the client only reveals when asked well") }), 3, 8),
    questions: list(question, 9, 22), offers: list(shape({ text: text(170, "what the learner could offer to build"), right: yes("on the one that fits all facts"), reply: text(280, "how the client takes it") }), 2, 4),
  }, (v, at, bad) => {
    const facts = new Set(v.facts.map((f) => f.id)), ids = new Set(v.questions.map((q) => q.id)), found = new Set(v.questions.flatMap((q) => q.finds ?? []));
    if (ids.size < v.questions.length) bad.push(`${at}.questions: two have the same id`);
    v.questions.forEach((q, i) => { if (q.after && (!ids.has(q.after) || q.after === q.id)) bad.push(`${at}.questions[${i}].after: no other question has the id ${q.after}`); for (const f of q.finds ?? []) if (!facts.has(f)) bad.push(`${at}.questions[${i}].finds: no fact has the id ${f}`); });
    for (const f of facts) if (!found.has(f)) bad.push(`${at}.facts: no question finds ${f}`);
    if (v.questions.filter((q) => !q.after).length < 4) bad.push(`${at}.questions: at least 4 must be open from the start (no after)`);
    if (v.offers.filter((o) => o.right).length !== 1) bad.push(`${at}.offers: exactly one is right`);
  }),
  speak: shape({ ask: text(260, "what to say, to whom, and what they should do or know after it"), to: list(look, 1, 9), seconds: list(whole(15, 600), 2, 2) as unknown as Rule<[number, number]>, points: list(text(90, "a cue, not a sentence to read out"), 2, 6), tip: text(220, "the one thing to watch this time") },
    (v, at, bad) => { if (v.seconds[1] <= v.seconds[0]) bad.push(`${at}.seconds: the shortest and the longest time, in that order`); }),
  teach: shape({ ask: text(260, "what to teach a real person, and how"), plan: list(text(130), 2, 6), quiz: list(ask, 3, 5) }),
  do: shape({ ask: text(300, "one real task in the learner's own work or life"), steps: list(text(170), 2, 7), proof: one(["link", "photo", "none"] as const), saves: yes("when the task saves somebody time every week") }),
} satisfies Record<Kind, Rule<object>>;

const BASE = { id: slug, title: text(44, "what the learner does there"), minutes: whole(1, 90), test: yes("on the last stop of a chapter, which proves the chapter's skill") };
const base = shape(BASE);
interface Base { id: string; title: string; minutes: number; test?: true }

export type Ask = Out<typeof ask>;
export type Question = Out<typeof question>;
export type StopOf<K extends Kind> = Base & { kind: K } & Out<(typeof BODY)[K]>;
export type WrittenStop = { [K in Kind]: StopOf<K> }[Kind];
/** A stop of a chapter that isn't written yet: he sees what is coming, Claude writes it when he gets there. */
export type PlannedStop = Base & { kind: Kind; planned: true };
export type Stop = WrittenStop | PlannedStop;
export interface Chapter {
  id: string; title: string; skill: string;
  why?: { text: string; url?: string };
  prize: { name: string; thing: Thing };
  /** The day the prize is due, "YYYY-MM-DD". Every chapter of a path has one, or none has. */
  by?: string;
  land?: Land;
  stops: Stop[];
}
export interface LearnPath { title: string; goal: string; chapters: Chapter[] }

const head = shape({
  id: slug, title: text(40, "two to five words"), skill: text(130, "what the learner can do after it, starting with a verb"),
  why: maybe(shape({ text: text(160, "why it is worth it, with a number and its source when there is one"), url: maybe(web) })),
  prize: shape({ name: text(60, "the real thing the learner walks away with, like: a 90-second video"), thing }), by: maybe(date), land: maybe(one<Land>(LANDS)),
});

function readStop(v: unknown, at: string, bad: string[]): Stop {
  const from = v as Record<string, unknown> | null, kind = one<Kind>(KINDS).read(from?.["kind"], `${at}.kind`, bad), stop = base.read(v, at, bad);
  if (from?.["planned"] === true) return { ...stop, kind, planned: true } as PlannedStop;
  return { ...stop, kind, ...BODY[kind].read(v, at, bad) } as WrittenStop;
}

/** One chapter with its stops. */
export function checkChapter(v: unknown, at = "chapter", bad: string[] = []): Chapter {
  const raw = (v as { stops?: unknown } | null)?.stops, stops = Array.isArray(raw) ? raw : [];
  if (stops.length < 2 || stops.length > 7) bad.push(`${at}.stops: ${stops.length} given, needs 2 to 7`);
  const out = { ...head.read(v, at, bad), stops: stops.slice(0, 7).map((s, i) => readStop(s, `${at}.stops[${i}]`, bad)) } as Chapter;
  if (!out.stops.at(-1)?.test) bad.push(`${at}.stops: the last stop has to be the chapter's test (test: true)`);
  return out;
}

export type Checked = { path: LearnPath; problems?: undefined } | { problems: string[]; path?: undefined };
/** The path, clean and safe to draw, or what is wrong with it: one line each, with the place, so Claude can mend it. */
export function checkPath(v: unknown): Checked {
  const bad: string[] = [], from = v as Record<string, unknown> | null, top = shape({ title: text(60), goal: text(200) }).read(v, "", bad);
  const raw = Array.isArray(from?.["chapters"]) ? from["chapters"] as unknown[] : [];
  if (raw.length < 1 || raw.length > 8) bad.push(`chapters: ${raw.length} given, needs 1 to 8`);
  const path: LearnPath = { ...top, chapters: raw.slice(0, 8).map((c, i) => checkChapter(c, `chapters[${i}]`, bad)) };
  for (const [name, ids] of [["chapter", path.chapters.map((c) => c.id)], ["stop", path.chapters.flatMap((c) => c.stops.map((s) => s.id))]] as const) {
    const twice = ids.find((id, i) => id && ids.indexOf(id) !== i);
    if (twice) bad.push(`two ${name}s have the id ${twice}`);
  }
  const days = path.chapters.map((c) => c.by), dated = days.some((d) => d !== undefined);
  days.forEach((d, i) => {
    const before = days[i - 1];
    if (dated && d === undefined) bad.push(`chapters[${i}].by: missing. Every chapter has a day, or none has`);
    if (d && before && d < before) bad.push(`chapters[${i}].by: ${d} is earlier than ${before}, the day of the chapter before it`);
  });
  return bad.length ? { problems: bad } : { path };
}

/** The format in words, for the prompt Claude writes a path from. */
export const FORMAT = [
  `A path: {"title": …, "goal": …, "chapters": [a chapter, … 3 to 6 of them]}`,
  `A chapter: ${head.says.slice(0, -1)}, "stops": [a stop, … 3 to 5 of them]}`,
  `A chapter's "by" is the day its prize is due. When the goal names a day, every chapter has one, the planned ones too: spread over the time from today up to that day, none earlier than the chapter before it, the last one on that day. When the goal names no day, no chapter has one.`,
  `Every stop: ${base.says.slice(0, -1)}, "kind": one of the kinds below, and what that kind needs}`,
  ...KINDS.map((k) => `kind "${k}": ${BODY[k].says}`),
  `The looks (people): ${Object.entries(LOOKS).map(([k, v]) => `${k} = ${v}`).join("; ")}`,
  `The things (pictures): ${THINGS.join(", ")}`,
].join("\n");
