/** Visual states only. These never change Mana's memory, prompts or actions. */
export const OWL_STATES = ['idle','listening','curious','thinking','happy','surprised','sleepy','sleeping','waking','flying','proud','confused','sad'] as const;
export type OwlState = typeof OWL_STATES[number];
export const OWL_REACTION_MS = { happy:6800, surprised:4800, waking:6200, flying:8600, proud:5800, confused:5000, sad:7200 } as const;
/** Quiet this long, heavy eyes, then asleep. Quiet means he hasn't turned to the owl itself (hovered,
 * clicked, typed to it); work elsewhere in Mana doesn't count, so it doesn't fidget while he works.
 * The rule since 2026-10-19, kept on 2026-10-20 after minutes were tried: the moving distracted. */
export const OWL_SLEEPY_MS = 20_000;
export const OWL_SLEEP_MS = 30_000;
/** From about 11 pm it's drowsier: heavy-eyed and asleep sooner. */
export const OWL_NIGHT_SLEEPY_MS = 10_000;
export const OWL_NIGHT_SLEEP_MS = 20_000;
export function isOwlState(value: unknown): value is OwlState {
  return typeof value === 'string' && (OWL_STATES as readonly string[]).includes(value);
}
/** 11 pm to 5 am, his local time. */
export function isNight(hour: number): boolean {
  return hour >= 23 || hour < 5;
}
export function restingOwlState(quietMs: number, night = false): 'idle'|'sleepy'|'sleeping' {
  if (quietMs >= (night ? OWL_NIGHT_SLEEP_MS : OWL_SLEEP_MS)) return 'sleeping';
  return quietMs >= (night ? OWL_NIGHT_SLEEPY_MS : OWL_SLEEPY_MS) ? 'sleepy' : 'idle';
}
export function resolveOwlState(s: {
  override?: OwlState|'auto'; dictation: 'off'|'listening'|'writing'; sending: boolean;
  reaction: OwlState|null; curious: boolean; open: boolean; rest: 'idle'|'sleepy'|'sleeping';
}): OwlState {
  if(isOwlState(s.override))return s.override;
  if(s.dictation==='listening')return 'listening';
  if(s.reaction==='surprised')return 'surprised';
  if(s.sending||s.dictation==='writing')return 'thinking';
  if(s.reaction)return s.reaction;
  if(s.curious)return 'curious';
  if(s.open)return 'listening';
  return s.rest;
}
