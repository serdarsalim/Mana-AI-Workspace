// <mana-companion>: Mana, floating over every pane (R1). An avatar and a
// one-line bubble that shows only the current exchange: his line, its
// reply and what it did with an Undo chip. Earlier exchanges from this visit
// are tucked away; continuity across visits lives in its memory.
//
// Mounted once by <mana-app> for the owner only. It reports where he is
// with each line (pane, planner tab, week), and the server reads the rows
// itself. When a reply points at a row (R10), the avatar walks to it, the
// row scrolls into view and shows bold until he answers or dismisses it.
// He can drag it anywhere, by the avatar or the bubble, and it stays there on
// that device. After it changes a row that's on screen, it walks over to it,
// then goes back.
//
// What he shows it rides along with his next line: text he highlighted
// anywhere on the page, the row or text he dragged it onto, and the row he
// last clicked. The server turns those into words, strongest first.
//
// He can talk instead of typing: the mic, or ⌘D from anywhere (Settings can
// change the shortcut), records a take that Mana's on-box whisper sends directly.
// A tap on the owl opens the bubble to type. On a phone, holding the owl still
// records until he lets go, then sends. On a desktop, a right-click offers Type,
// Talk, Chat history and Hide owl; hidden, the open or dictation shortcut brings
// it back. Send and the mic sit inside the input; a click outside closes the bubble.
// The input grows a line at a time; Enter sends, Shift+Enter
// starts a new line. Dropped somewhere, the first keys he types land in it.
//
// A change it drafts to one of the Workshop's agent docs shows as a short
// before and after with Apply and Not now. Nothing is written until he taps
// Apply (or says yes); then it's an action like any other, with Undo.
//
// A few exact commands skip the model (the fast lane, fast-lane.ts): "open
// finance" opens the pane the way the sidebar does, and the owl says so;
// "come here" and its other moves by name, it just does; "add task X",
// "park X" and, on Shopping, "add X" add the row the way its pane does, with
// the same Undo chip, which deletes that row. Each goes into the day's
// conversation as a [did] line, as a model turn's action does.
//
// His notes: a note he asks for opens in the notes pane (it switches there
// first), or, when a few fit, he picks one from a short list. A publish to his
// blog shows the note's title, what will happen and a Publish button; only the
// tap sends it, never a typed yes, and the line then says what happened.
import { html, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { styleMap } from "lit/directives/style-map.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore, type RightPaneMode } from "@/store/mana-store";
import { desktopOn, isSeen } from "@/lib/desktop";
import { ensureStyles } from "./companion-styles";
import { postJson, streamTurn, UNREACHABLE, type ActionNote, type ConfirmNote, type DraftNote, type NoteChoices, type NoteHit, type OwlMood, type OwlMove, type RowRef, type ScreenTouch, type ViewState } from "./companion-stream";
import { openOwlMenu } from "./owl-menu";
import { isOwlHidden, OWL_VISIBILITY_EVENT, setOwlHidden } from "./owl-visibility";
import { avatarSize, bubblePosition, bubbleWidth, clampBox, clampToView, fromSpot, homePosition, isInput, MARGIN, nearHome, nearRow, rowKey, stepAside, toSpot, type Point, type Rect, type Spot, type Viewport } from "./placement";
import { DEFAULT_SHORTCUT, MAX_TAKE_MS, SHORTCUT_SETTING, matchesShortcut, parseShortcut, silenceNote, transcribe } from "./dictation";
import { Recorder } from "./recorder";
import { addNotes, isoWeekOf, matchFastLane, type FastMatch, type PlannerTab } from "./fast-lane";
import "./mana-owl";
import { isNight, isOwlState, OWL_REACTION_MS, resolveOwlState, restingOwlState, type OwlState } from "./owl-state";

/** No word from the server for this long: say so instead of spinning (R6). */
export const SLOW_MS = 10_000;
/** How long an Undo chip stays (R5). */
export const UNDO_MS = 30_000;
/** After a finished exchange with no activity, it collapses to the avatar. */
export const IDLE_MS = 90_000;
/** Pointer travel before a press on the avatar counts as a drag, not a tap. */
export const DRAG_PX = 6;
/** Carried this long, the owl takes off and flies after its branch; a quicker move just carries it. */
export const FLY_AFTER_MS = 1500;
/** A press held this long without moving picks the owl up: it takes off at once. */
export const LONG_PRESS_MS = 450;
/** A second tap this soon after the first is a double tap: a happy hop. */
export const DOUBLE_TAP_MS = 320;
/** Strokes over its head slower than this, in px a second, are petting; faster is a drag or a pass. */
const PET_MAX_SPEED = 900;
/** A stroke this long, as a share of the owl's size, counts as one stroke of petting. */
const PET_STROKE = 0.45;
/** Phones that can buzz do so at most this often while he pets it. */
const PET_BUZZ_GAP_MS = 450;
/** Carried and shaken back and forth this many times within SHAKE_MS, it gets dizzy. */
const SHAKE_TURNS = 4;
const SHAKE_MS = 1200;
const SHAKE_SPEED = 600;
/** A phone has no cursor to follow: it glances this long at where his finger lands. */
const GLANCE_MS = 1600;
/** The paragraph it's dropped on goes along whole, up to this many characters, so the server can find it in the note. */
const MAX_FOCUS = 2000;
/** How long it stays beside a row it just changed before it goes back. */
export const VISIT_MS = 2400;
/** It flies to a place at least this far away when it moves on its own; nearer, it slides. */
export const FLY_MIN_PX = 90;
/** Up off its branch before it sets off. */
const TAKEOFF_MS = 700;
/** Its cruise between places, px a second, kept within these bounds. */
const CRUISE_PX_S = 700;
const CRUISE_MS = [450, 1100] as const;
/** From letting go of the flight to sitting still on the branch again. */
const LANDING_MS = 1300;
/** Called over ("come here"), it stays this long, then flies back to its perch. */
export const COME_MS = 8000;
/** It comes beside his cursor when the cursor moved this recently (a desktop); otherwise to the middle of the screen. */
export const COME_CURSOR_MS = 10_000;
/** How far beside his cursor it lands, so it doesn't sit under it. */
const COME_GAP_PX = 24;
/** Local conversational gestures: never per keystroke or per token. */
export const TYPE_PAUSE_MS = 1100;
export const CONVERSATION_GAP_MS = 6000;
/** Its reply appears at a speaking pace, characters a second, so the beak and the words keep time. */
export const REVEAL_CPS = 45;
/** Further behind the stream than this, it catches up instead of falling back. */
const CATCH_UP_MS = 1200;
/** A breath after a sentence and a shorter one after a comma; the beak shuts for both. */
const SENTENCE_PAUSE_MS = 260;
const COMMA_PAUSE_MS = 110;
/** A highlight older than this isn't what he's talking about any more. */
export const HIGHLIGHT_MS = 5 * 60_000;
/** Nor is a row he clicked longer ago than this. */
export const TOUCH_MS = 2 * 60_000;
/** His cursor this close to the avatar's middle draws the owl's eyes. */
export const LOOK_PX = 150;
/** It stares this long, then loses interest for a while (between the two). */
export const STARE_MS = 4000;
const BORED_MS = [5000, 9000] as const;
/** The cursor resting near it this long may get a head tilt, at most once per TILT_GAP_MS. */
const LINGER_MS = 1200;
export const TILT_GAP_MS = 25_000;
/** Every hover gets a greeting; this gap only stops a cursor crossing the edge from spamming it. */
export const GREET_GAP_MS = 8_000;
/** Its hover greetings, mostly eyes open; never the same one twice running. */
export const GREETINGS = ["hop", "nod", "tilt", "squint", "ruffle"] as const;
/** The same reaction doesn't play in full again within this long: the same face twice reads as a tic. */
export const REACT_GAP_MS = 4 * 60_000;
/** A happy mood again within REACT_GAP_MS gets one of these smaller gestures instead. */
const SMALL_HAPPY = ["squint", "hop", "nod"] as const;
/** Awake with the bubble open while he's gone quiet (FIDGET_QUIET_MS), it fidgets: the first within
 * FIDGET_FIRST_MS, then once every one to two minutes. Never while he works elsewhere: it sleeps then. */
export const FIDGET_MS = [60_000, 120_000] as const;
const FIDGET_QUIET_MS = 20_000;
const FIDGET_FIRST_MS = 40_000;
/** Its fidgets, never the same twice running; at night it yawns. */
const FIDGETS = ["preen", "look", "shift", "stretch"] as const;
const NIGHT_FIDGETS = ["yawn", "preen", "yawn", "shift"] as const;
/** Where it looks for text under itself when it isn't on a row. */
const TEXT_BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, blockquote, pre, label, figcaption, [contenteditable='true']";
/** After a drop, typing within this long opens the bubble with his keys in it. */
export const TYPE_ARM_MS = 15_000;
/** The fields it keeps clear of are measured at most this often. */
const OBSTACLE_MS = 250;
/** The input grows to about six lines, then scrolls. */
const INPUT_MAX_PX = 148;
const RETURN = html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>`;
const MIC = html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`;
const PLANNER_TAB_KEY = "mana.cockpit.plannerTab";
/** Where he dragged it, per pane and per device. */
const SPOT_KEY = "mana.companion.spot";

/** A press on the avatar or the bubble that may become a drag. `bo` is the bubble's offset from the
 * avatar, kept while they move as one. `branch`: the press was on the avatar itself, so the owl flies
 * while he carries its branch. `pet`: a finger on its head, petting until it leaves the owl or goes fast. */
type Drag = {
  id: number; x0: number; y0: number; dx: number; dy: number; bo: Point | null; moved: boolean; branch: boolean;
  fly: ReturnType<typeof setTimeout> | null; flying: boolean; canMove: boolean; touch: boolean; pet: boolean; slid: boolean;
  long: ReturnType<typeof setTimeout> | null; picked: boolean; shaken: boolean; talk: boolean;
  shake: { x: number; y: number; at: number; sign: number; turns: number[] };
};

type Line =
  /** `undoFast`: a fast add's own Undo, which deletes the row it made and says how that went. */
  | { kind: "action"; action: ActionNote; until: number; undone?: string; undoFast?: () => Promise<string> }
  | { kind: "draft"; draft: DraftNote; busy?: boolean }
  | { kind: "notes"; found: NoteChoices; busy?: boolean }
  | { kind: "confirm"; confirm: ConfirmNote; busy?: boolean }
  | { kind: "notice" | "error"; text: string };

@customElement("mana-companion")
export class ManaCompanion extends TailwindElement {
  /** Set by <mana-app> from /api/me: members don't get a companion. */
  @property({ type: Boolean }) owner = false;
  /** Kept for older mounts. The owl supplies its own cached artwork. */
  @property() avatar = "/office-avatars/mana.svg";
  /** Explicit visual override. Flight is never selected automatically. */
  @property({ attribute: "animation-state" }) animationState: OwlState | "auto" = "auto";
  @state() private reaction: OwlState | null = null;
  @state() private reactionTrigger = 0;
  @state() private rest: "idle" | "sleepy" | "sleeping" = "idle";
  /** When he last turned to the owl; an open bubble keeps this current. `lastTouched` is his own last touch. */
  private lastActivity = Date.now();
  private lastTouched = Date.now();
  private nextFidget = 0;
  private lastFidget: string | null = null;
  private restTimer: ReturnType<typeof setInterval> | null = null;
  private reactionTimer: ReturnType<typeof setTimeout> | null = null;
  private doneTimer: ReturnType<typeof setTimeout> | null = null;

  @state() private open = false;
  @state() private sending = false;
  @state() private mine = "";
  @state() private spoken = false;
  @state() private typing = false;
  @state() private owlHidden = isOwlHidden();
  @state() private reviewTake = "";
  @state() private historyOpen = false;
  @state() private exchanges: Array<{ mine: string; reply: string }> = [];
  @state() private reply = "";
  @state() private lines: Line[] = [];
  @state() private slow = false;
  /** The word on the status line while it works: "Thinking", or "Adding" for a fast add. */
  @state() private status = "Thinking";
  @state() private pointing: { ref: RowRef; title: string; el: HTMLElement | null } | null = null;
  @state() private pos: Point = { x: -100, y: -100 };
  @state() private bubble: Point = { x: -1000, y: -1000 };
  @state() private justActed = false;
  /** The spot he dragged it to; null is home. */
  /** Its perch on each pane ("home" when he put it back in the corner); the current pane's is `spot`. */
  private spots: Spots = loadSpots();
  private pane = manaStore.getState().rightPaneMode;
  @state() private spot: Spot | null = spotFor(this.spots, this.pane);
  private unsubscribe: (() => void) | null = null;
  @state() private dragging = false;
  /** A row it just changed and walked over to. */
  @state() private visiting: HTMLElement | null = null;
  /** The row or text it sits on, after he dragged it there. */
  @state() private sitting: (ScreenTouch & { el: HTMLElement | null }) | null = null;
  private focusView: ViewState | null = null;
  private returnSpot: Spot | null = null;
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastConversationGesture = 0;
  private readingReply = false;
  private replyGestures = 0;
  /** How much of the reply is on screen; the rest appears at a speaking pace. */
  @state() private shown = 0;
  private revealFrame = 0;
  private revealAt = 0;
  private revealCarry = 0;
  private pauseUntil = 0;
  private talking = false;
  /** Text he highlighted on the page, until it's sent or he highlights something else. */
  @state() private highlight: { key: string | null; text: string; at: number } | null = null;
  /** The row he last clicked outside the companion. */
  private touched: (ScreenTouch & { at: number }) | null = null;

  @query(".mc-input") private input?: HTMLTextAreaElement;
  @query(".mc-bubble") private bubbleEl?: HTMLElement;
  @query("mana-owl") private owl?: HTMLElementTagNameMap["mana-owl"];

  private abort: AbortController | null = null;
  private slowTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private chipTimer: ReturnType<typeof setTimeout> | null = null;
  /** Dictation: listening to the mic, or writing the take down. */
  @state() private dictation: "off" | "listening" | "writing" = "off";
  @state() private micOpening = false;
  private takeGeneration = 0;
  private sttAbort: AbortController | null = null;
  private recorder = new Recorder();
  private takeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Just dropped somewhere: until then, the first keys he types open the bubble and land in it. */
  private typeArmedUntil = 0;
  private frame = 0;
  private drag: Drag | null = null;
  /** The last tap on the avatar, for a double tap. */
  private lastTap: { at: number; x: number; y: number } | null = null;
  private tapTimer: ReturnType<typeof setTimeout> | null = null;
  private pointerType = "mouse";
  /** Strokes over its head: path since the last pet, and how often he turned back. */
  private stroke: { x: number; y: number; at: number; path: number; turns: number; sign: number } | null = null;
  private lastPetBuzz = 0;
  private glanceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set for the click that ends a drag, so dropping it doesn't open the bubble. */
  private dragged = false;
  private visitTimer: ReturnType<typeof setTimeout> | null = null;
  /** He called it over: beside his cursor (`near`), or the middle of the screen when that's null. */
  private coming: { near: Point | null } | null = null;
  private comeTimer: ReturnType<typeof setTimeout> | null = null;
  /** His cursor where it last moved (a mouse; a phone has none). */
  private cursor: { x: number; y: number; at: number } | null = null;
  /** A flight between places. The box already sits at `to`; a transform carries it there from `from`
   * (offsets from `to`) along an arc `lift` high, once the owl is up (`go`). `off` is where it is now. */
  private trip: { to: Point; from: Point; off: Point; lift: number; go: number; ms: number; raf: number } | null = null;
  /** The next move is one it makes on purpose (pointing, a visit, going back): it flies there. */
  private flyNext = false;
  private arrivedAt = 0;
  @query(".mc-avatar") private avatarEl?: HTMLElement;
  /** Its eyes on his cursor: since when, until it gets bored. */
  private watching: number | null = null;
  private boredUntil = 0;
  private stareTimer: ReturnType<typeof setTimeout> | null = null;
  private lingerTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTilt = 0;
  private lastGreeting = 0;
  private lastGreetingKind: typeof GREETINGS[number] | null = null;
  private lastReaction: { state: OwlState; at: number } | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    ensureStyles();
    window.addEventListener("resize", this.onResize);
    window.addEventListener("scroll", this.schedulePlace, true);
    window.addEventListener(OWL_VISIBILITY_EVENT, this.onVisibilityChange);
    window.visualViewport?.addEventListener("resize", this.onResize);
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pagehide", this.onPageHide);
    document.addEventListener("selectionchange", this.onSelection);
    document.addEventListener("pointermove", this.onActivity, { passive: true });
    document.addEventListener("pointermove", this.onWatch, { passive: true });
    document.addEventListener("pointerout", this.onPointerOut, { passive: true });
    document.addEventListener("pointerdown", this.onActivity, true);
    document.addEventListener("pointerdown", this.onGlance, { capture: true, passive: true });
    document.addEventListener("keydown", this.onActivity, true);
    this.restTimer = setInterval(this.updateRest, 1000);
    const off = manaStore.subscribe(this.onStore);
    this.unsubscribe = typeof off === "function" ? () => { off(); } : null;
    this.schedulePlace();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("scroll", this.schedulePlace, true);
    window.removeEventListener(OWL_VISIBILITY_EVENT, this.onVisibilityChange);
    window.visualViewport?.removeEventListener("resize", this.onResize);
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.onPageHide);
    document.removeEventListener("selectionchange", this.onSelection);
    document.removeEventListener("pointermove", this.onActivity);
    document.removeEventListener("pointermove", this.onWatch);
    document.removeEventListener("pointerout", this.onPointerOut);
    document.removeEventListener("pointerdown", this.onActivity, true);
    document.removeEventListener("pointerdown", this.onGlance, true);
    document.removeEventListener("keydown", this.onActivity, true);
    if (this.restTimer) clearInterval(this.restTimer);
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.glanceTimer) clearTimeout(this.glanceTimer);
    if (this.drag?.long) clearTimeout(this.drag.long);
    if (this.drag?.fly) clearTimeout(this.drag.fly);
    this.stopConversation();
    for (const timer of [this.reactionTimer, this.doneTimer]) if (timer) clearTimeout(timer);
    if (this.frame) cancelAnimationFrame(this.frame);
    if (this.trip?.raf) cancelAnimationFrame(this.trip.raf);
    this.trip = null;
    this.stopReveal();
    this.sitting?.el?.classList.remove("mana-companion-focus");
    if (this.takeTimer) clearTimeout(this.takeTimer);
    if (this.tapTimer) clearTimeout(this.tapTimer);
    void this.cancelDictation();
    this.abort?.abort();
    for (const t of [this.slowTimer, this.idleTimer, this.chipTimer, this.visitTimer, this.comeTimer, this.stareTimer, this.lingerTimer]) if (t) clearTimeout(t);
    this.clearPointed();
  }

  /** Run a visual state once. This sends no message and changes no memory. */
  playAnimation(state: OwlState): void {
    if (!isOwlState(state)) return;
    if (this.reactionTimer) clearTimeout(this.reactionTimer);
    this.reaction = state; this.reactionTrigger++;
    const duration = state in OWL_REACTION_MS ? OWL_REACTION_MS[state as keyof typeof OWL_REACTION_MS] : 8000;
    this.reactionTimer = setTimeout(() => { this.reaction = null; this.reactionTimer = null; }, duration);
  }

  /** A reaction to what happened. The same one again within `gapMs` doesn't
   * replay in full: a happy one gets a smaller gesture, so it still answers. */
  private react(state: OwlState, gapMs = REACT_GAP_MS): void {
    const now = Date.now();
    if (this.lastReaction?.state === state && now - this.lastReaction.at < gapMs) {
      if (state === "happy") this.owl?.gesture(SMALL_HAPPY[Math.floor(Math.random() * SMALL_HAPPY.length)]!);
      return;
    }
    this.lastReaction = { state, at: now };
    this.playAnimation(state);
  }

  /** He asked it to do something: it does, whatever played a moment ago. */
  private doMove(move: OwlMove): void {
    if (move === "hop" || move === "nod" || move === "tilt" || move === "squint" || move === "ruffle") { this.owl?.gesture(move); return; }
    if (move === "come") { this.comeOver(); return; }
    const state: OwlState = move === "fly" ? "flying" : move;
    this.lastReaction = { state, at: Date.now() };
    this.playAnimation(state);
  }

  // ── it notices him ─────────────────────────────────────────────────────────

  /** His cursor near the owl draws its eyes. It stares a few seconds, then
   * loses interest for a while; a cursor that rests near it may get a tilt. */
  private onWatch = (e: PointerEvent): void => {
    if (e.pointerType === "mouse") this.cursor = { x: e.clientX, y: e.clientY, at: Date.now() };
    if (e.pointerType === "touch" || !this.owner || !this.owl || this.rest !== "idle") return;
    if (this.typingTimer || this.sending) return;
    const now = Date.now();
    const near = !this.dragging && !this.pointing && Math.hypot(e.clientX - (this.pos.x + this.size / 2), e.clientY - (this.pos.y + this.size / 2)) <= LOOK_PX;
    if (!near) { this.stopWatching(); return; }
    if (now < this.boredUntil) return;
    if (this.watching === null) {
      this.watching = now;
      this.stareTimer = setTimeout(this.loseInterest, STARE_MS);
    }
    this.owl.lookAt({ x: e.clientX, y: e.clientY });
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(this.onLinger, LINGER_MS);
  };

  private loseInterest = (): void => {
    this.stopWatching();
    this.boredUntil = Date.now() + BORED_MS[0] + Math.random() * (BORED_MS[1] - BORED_MS[0]);
  };

  private onLinger = (): void => {
    this.lingerTimer = null;
    if (this.watching === null || Date.now() - this.lastTilt < TILT_GAP_MS || Math.random() > 0.6) return;
    if (this.owl?.gesture("tilt")) this.lastTilt = Date.now();
  };

  private stopWatching(): void {
    for (const t of [this.stareTimer, this.lingerTimer]) if (t) clearTimeout(t);
    this.stareTimer = this.lingerTimer = null;
    if (this.watching !== null) this.owl?.lookAt(null);
    this.watching = null;
  }

  /** The cursor left the window. */
  private onPointerOut = (e: PointerEvent): void => { if (!e.relatedTarget) this.stopWatching(); };

  /** A hover gets a greeting, a different one each time; within GREET_GAP_MS of the last, just eye contact. */
  private onHover = (e: PointerEvent): void => {
    this.onActivity();
    this.owl?.preload();
    const typing = document.activeElement === this.input && !!this.input?.value.trim();
    if (e.pointerType === "touch" || this.dragging || this.reaction || this.sending || this.typingTimer || typing || this.rest !== "idle") return;
    const now = Date.now();
    if (now - this.lastGreeting < GREET_GAP_MS) return;
    const choices = GREETINGS.filter(g => g !== this.lastGreetingKind);
    const kind = choices[Math.floor(Math.random() * choices.length)]!;
    if (this.owl?.gesture(kind)) { this.lastGreeting = now; this.lastGreetingKind = kind; }
  };

  /** Turning to the owl itself (hovering, clicking, typing to it) wakes it; work elsewhere in Mana leaves it asleep. */
  private onActivity = (e?: Event): void => {
    // A press anywhere is the only moment a browser lets sound start.
    if (e && !e.composedPath().includes(this)) return;
    this.lastActivity = this.lastTouched = Date.now();
    if (this.rest === "idle") return;
    const asleep = this.rest === "sleeping";
    this.rest = "idle";
    if (!asleep) return;
    this.playAnimation("waking");
  };

  private updateRest = (): void => {
    if (!this.owner) return;
    const now = Date.now(), night = isNight(new Date(now).getHours());
    if (this.open || this.sending || this.dictation !== "off" || this.dragging) { this.lastActivity = now; this.rest = "idle"; this.maybeFidget(now, night); return; }
    this.nextFidget = 0;
    this.rest = restingOwlState(now - this.lastActivity, night);
    if (this.rest !== "idle") this.stopWatching();
  };

  /** Awake with the bubble open and him gone quiet, a fidget now and then: preening, a look around,
   * shifting its feet, a stretch, and from 11 pm a yawn. Never while he works elsewhere: it sleeps then. */
  private maybeFidget(now: number, night: boolean): void {
    if (!this.open || this.sending || this.dictation !== "off" || this.dragging || this.reaction || this.trip || this.pointing || this.visiting || this.typingTimer || this.talking || now - this.lastTouched < FIDGET_QUIET_MS) { this.nextFidget = 0; return; }
    if (!this.nextFidget) { this.nextFidget = now + Math.random() * FIDGET_FIRST_MS; return; }
    if (now < this.nextFidget) return;
    this.nextFidget = now + FIDGET_MS[0] + Math.random() * (FIDGET_MS[1] - FIDGET_MS[0]);
    if (reducedMotion()) return;
    const choices = (night ? NIGHT_FIDGETS : FIDGETS).filter(k => k !== this.lastFidget);
    const kind = choices[Math.floor(Math.random() * choices.length)]!;
    if (this.owl?.gesture(kind)) this.lastFidget = kind;
  }

  // ── where it sits ──────────────────────────────────────────────────────────

  /** The visible area. With the phone keyboard open, visualViewport is the
   * part above it, so the bubble rises with the keyboard. */
  private viewport(): Viewport {
    const vv = window.visualViewport;
    return { width: document.documentElement.clientWidth || window.innerWidth, height: vv ? vv.height + vv.offsetTop : window.innerHeight };
  }

  /** Inputs it must not cover: every visible text field outside the companion,
   * except writing surfaces like the notes editor, which it may sit on. Measured
   * at most every OBSTACLE_MS: a scroll and every frame of a reply place the owl,
   * and measuring each field each time forced a layout per field. */
  private obstacles(): Rect[] {
    const now = performance.now();
    if (this.obstacleCache && now - this.obstacleCache.at < OBSTACLE_MS) return this.obstacleCache.rects;
    const out: Rect[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea, [contenteditable='true']")) {
      if (this.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && isInput(r) && r.bottom > 0 && r.top < window.innerHeight) out.push(r);
    }
    // On the desktop, the Dock and the top bar too.
    for (const el of document.querySelectorAll(".mana-dock, .mana-menubar")) out.push(el.getBoundingClientRect());
    this.obstacleCache = { at: now, rects: out };
    return out;
  }

  /** A new window size or a phone keyboard: the inputs moved, so measure them again. */
  private onResize = (): void => {
    this.obstacleCache = null;
    this.schedulePlace();
  };

  private obstacleCache: { at: number; rects: Rect[] } | null = null;

  private schedulePlace = (): void => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.place(); });
  };

  private place(): void {
    // While he drags it, the pointer decides where both pieces are.
    if (this.dragging) return;
    const vp = this.viewport();
    // Lit may replace a source's DOM while its identity and conversation stay pinned.
    if (this.sitting?.key && (!this.sitting.el?.isConnected || this.sitting.el.dataset.rowKey !== this.sitting.key)) {
      this.sitting.el?.classList.remove("mana-companion-focus");
      const el = document.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(this.sitting.key)}"]`);
      this.sitting.el = el;
      el?.classList.add("mana-companion-focus");
    }
    if (this.sitting && this.focusView?.note && manaStore.getState().viewContext?.note !== this.focusView.note) {
      this.sitting.el?.classList.remove("mana-companion-focus");
      this.sitting.el = null;
    }
    // Called over, it goes to him for a while, even off the row it sits on.
    const come = this.coming ? this.comeTarget(vp) : null;
    const row = come ? null : onScreen(this.pointing?.el, vp) ?? onScreen(this.sitting?.el, vp);
    const visit = row || come ? null : onScreen(this.visiting, vp);
    const rest = this.restingPlace(vp);
    const size = avatarSize(vp);
    const next = come ?? (row ? nearRow(row, vp, size) : visit ? nearRow(visit, vp, size) : rest);
    // A move it makes on purpose is a flight; a flight already under way follows the target.
    const fly = this.flyNext || !!this.trip;
    this.flyNext = false;
    if ((next.x !== this.pos.x || next.y !== this.pos.y) && !(fly && this.flyTo(next))) {
      this.cancelTrip();
      this.pos = { x: next.x, y: next.y };
    }
    if (this.open) {
      // On a visit the bubble stays where he's reading; it follows a drag and a point.
      const anchor = visit ? rest : this.pos;
      const h = this.bubbleEl?.offsetHeight ?? 120;
      const b = bubblePosition(anchor, vp, { width: bubbleWidth(vp), height: h }, row ?? undefined, size);
      if (b.x !== this.bubble.x || b.y !== this.bubble.y) this.bubble = b;
    }
  }

  /** He switched panes: it flies to its perch there. A subject it sits on stays pinned; letting go of
   * it returns the owl to this pane's perch. */
  private onStore = (s: { rightPaneMode: string }): void => {
    // On the desktop the page in front changes with every click on a window: it keeps one perch there.
    if (s.rightPaneMode === this.pane || desktopOn()) return;
    this.pane = s.rightPaneMode as typeof this.pane;
    const spot = spotFor(this.spots, this.pane);
    if (this.sitting) { this.returnSpot = spot; return; }
    this.spot = spot;
    this.flyNext = true;
    this.schedulePlace();
  };

  /** Where it goes when he calls it over: beside his cursor, or the middle of the visible screen, off any input. */
  private comeTarget(vp: Viewport): Point {
    const size = avatarSize(vp), c = this.coming?.near, vv = window.visualViewport;
    const right = c && c.x + COME_GAP_PX + size <= vp.width - MARGIN;
    const p = c
      ? { x: right ? c.x + COME_GAP_PX : c.x - COME_GAP_PX - size, y: c.y - size / 2 }
      : { x: (vp.width - size) / 2, y: (vv?.offsetTop ?? 0) + ((vv?.height ?? vp.height) - size) / 2 };
    const at = stepAside({ x: Math.round(p.x), y: Math.round(p.y) }, vp, this.obstacles(), size);
    return { x: Math.round(at.x), y: Math.round(at.y) };
  }

  /** Home, or the spot he dragged it to, off any input either would cover. */
  private restingPlace(vp: Viewport): Point {
    const obstacles = this.obstacles();
    const size = avatarSize(vp), spot = this.sitting && !onScreen(this.sitting.el, vp) ? this.returnSpot : this.spot;
    return spot ? stepAside(fromSpot(spot, vp, size), vp, obstacles, size) : homePosition(vp, obstacles, size);
  }

  protected override updated(): void {
    if (!this.owner && (this.micOpening || this.dictation !== "off")) void this.cancelDictation();
    if (this.open) this.place();
  }

  private onPageHide = (): void => { void this.cancelDictation(); };
  private onVisibility = (): void => { if (document.hidden) this.onPageHide(); };

  // ── open, close, idle ──────────────────────────────────────────────────────

  private toggle = (e: MouseEvent): void => {
    if (this.dragged) { this.dragged = false; return; }
    const now = performance.now(), last = this.lastTap;
    this.lastTap = null;
    // Wait for a possible second tap before opening the mic. A hop never starts a recording.
    if (last && e.detail && now - last.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 24) {
      if (this.tapTimer) clearTimeout(this.tapTimer);
      this.tapTimer = null;
      this.onActivity();
      if (!reducedMotion() && this.owl?.gesture("hop", true)) { if (this.pointerType !== "mouse") buzz(10); }
      return;
    }
    this.lastTap = { at: now, x: e.clientX, y: e.clientY };
    if (this.tapTimer) clearTimeout(this.tapTimer);
    // Keyboard activation has no double-tap ambiguity.
    if (!e.detail) { this.tapOwl(); return; }
    this.tapTimer = setTimeout(() => {
      this.tapTimer = null; this.lastTap = null;
      this.tapOwl();
    }, DOUBLE_TAP_MS);
  };

  private toggleHistory(): void {
    this.historyOpen = !(this.historyOpen && this.open);
    if (this.historyOpen && !this.open) this.show();
  }

  /** A tap opens the bubble to type, or closes it. Mid-take, it stops and sends. */
  private tapOwl(): void {
    if (this.micOpening || this.dictation !== "off" || this.reviewTake) void this.toggleDictation();
    else if (this.open && this.typing) this.collapse();
    else this.typeToMana();
  }

  private onVisibilityChange = (e: Event): void => {
    this.owlHidden = !!(e as CustomEvent<{ hidden: boolean }>).detail?.hidden;
    if (this.owlHidden) this.collapse();
  };

  show(): void {
    this.open = true;
    this.touch();
    void this.updateComplete.then(() => { this.place(); return this.updateComplete; }).then(() => this.springBubble());
  }

  /** Only an explicit keyboard action may focus the editor and summon a phone keyboard. */
  private typeToMana = (): void => {
    void this.cancelDictation();
    this.typing = true;
    this.historyOpen = false;
    this.show();
    void this.updateComplete.then(() => { this.input?.focus(); this.grow(); });
  };

  /** The bubble springs out of the owl as it opens. */
  private springBubble(): void {
    const el = this.bubbleEl;
    if (!this.open || !el?.animate || reducedMotion()) return;
    el.style.transformOrigin = `${this.pos.x + this.size / 2 - this.bubble.x}px ${this.pos.y + this.size / 2 - this.bubble.y}px`;
    el.animate([
      { transform: "scale(0.4)", opacity: 0 },
      { transform: "scale(1.05)", opacity: 1, offset: 0.6 },
      { transform: "scale(0.98)", offset: 0.82 },
      { transform: "none", opacity: 1 },
    ], { duration: 420, easing: "cubic-bezier(0.25, 0.8, 0.35, 1)" });
  }

  /** ⌘J (Settings can change it): opens the bubble from anywhere; again, it focuses the input; again, it closes. */
  private openFromKeyboard(): void {
    if (!this.open || !this.typing || document.activeElement !== this.input) this.typeToMana();
    else this.collapse();
  }

  /** Esc, Close or idle release a perch. Outside clicks only fold the bubble. */
  collapse(release = true): void {
    this.lastTap = null;
    if (this.tapTimer) clearTimeout(this.tapTimer);
    this.tapTimer = null;
    this.endCome();
    if (this.pointing) void this.dismissPoint();
    void this.cancelDictation();
    this.open = false;
    this.typing = false;
    this.historyOpen = false;
    this.reviewTake = "";
    this.input?.blur();
    this.stopConversation();
    this.revealAll();
    if (release) {
      this.highlight = null;
      this.touched = null;
      this.typeArmedUntil = 0;
      document.getSelection()?.removeAllRanges();
    }
    if (release && this.sitting) {
      this.spot = this.returnSpot;
      this.setFocus(null);
      this.flyNext = true;
      this.schedulePlace();
    }
  }

  /** A press anywhere else: remember the row he clicked, and fold the bubble away. */
  private onOutside = (e: PointerEvent): void => {
    if (e.composedPath().includes(this)) return;
    const row = (e.target as Element | null)?.closest?.<HTMLElement>("[data-row-key]");
    if (row?.dataset.rowKey) this.touched = { key: row.dataset.rowKey, text: textOf(row, 200), at: Date.now(), ...(Number(row.dataset.manaThread) > 0 ? { thread: Number(row.dataset.manaThread) } : {}) };
    if (this.open || this.tapTimer) this.collapse(false);
  };

  /** Text he highlights outside the companion is what "this" means next. */
  private onSelection = (): void => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const node = sel.anchorNode;
    const el = node instanceof Element ? node : node?.parentElement ?? null;
    if (!el || this.contains(el)) return;
    if (this.sitting && !this.sitting.el?.contains(el)) return;
    const text = sel.toString().replace(/\s+/g, " ").trim().slice(0, 1000);
    if (text.length < 2 || text === this.highlight?.text) return;
    this.highlight = { key: el.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey ?? null, text, at: Date.now() };
  };

  private onKey = (e: KeyboardEvent): void => {
    // Dictation from anywhere in the cockpit: the first press listens, the second writes it down.
    const settings = manaStore.getState().settings;
    const sc = parseShortcut(settings?.[SHORTCUT_SETTING]) ?? parseShortcut(DEFAULT_SHORTCUT)!;
    if (!e.repeat && matchesShortcut(sc, e)) { e.preventDefault(); if (this.owlHidden) setOwlHidden(false); void this.toggleDictation(); return; }
    // The Open Mana shortcut opens the chat box now (mana-app), not the owl.
    if (e.key === "Escape" && (this.dictation !== "off" || this.micOpening)) { e.preventDefault(); void this.cancelDictation(); return; }
    if (e.key === "Escape" && (this.open || this.pointing || this.sitting || this.highlight)) { e.preventDefault(); this.collapse(); return; }
    // Just dropped somewhere, he starts typing: the keys go to the bubble.
    if (!this.open && Date.now() < this.typeArmedUntil && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable(document.activeElement)) {
      e.preventDefault();
      this.typeArmedUntil = 0;
      this.typeToMana();
      void this.updateComplete.then(() => { if (this.input) { this.input.value += e.key; this.grow(); } });
    }
  };

  /** Enter sends; Shift+Enter starts a new line. Never in the middle of composing a character. */
  private onInputKey = (e: KeyboardEvent): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void this.send(this.input?.value ?? ""); }
  };

  private onInput = (): void => {
    this.touch();
    this.grow();
    if (!this.input?.value.trim() || this.sending || this.dictation !== "off") { this.stopConversation(); return; }
    this.stopWatching();
    this.lookAtInput();
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => {
      this.typingTimer = null;
      if (this.open && this.input?.value.trim() && document.activeElement === this.input && !this.sending) this.conversationGesture("tilt");
    }, TYPE_PAUSE_MS);
  };

  private lookAtInput(): void {
    if (reducedMotion()) return;
    const r = this.input?.getBoundingClientRect();
    if (r) this.owl?.lookAt({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }

  private conversationGesture(kind: "tilt" | "nod" | "ruffle"): boolean {
    if (reducedMotion() || this.dragging || this.reaction || Date.now() - this.lastConversationGesture < CONVERSATION_GAP_MS) return false;
    if (!this.owl?.gesture(kind)) return false;
    this.lastConversationGesture = Date.now();
    return true;
  }

  private stopConversation(): void {
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.typingTimer = null;
    this.readingReply = false;
    this.owl?.lookAt(null);
  }

  /** Words arrived. They appear at a speaking pace while the beak moves; with reduced motion, at once. */
  private onReplyText(): void {
    if (!this.readingReply) { this.readingReply = true; this.requestUpdate(); }
    if (!reducedMotion()) { if (!this.revealFrame) this.revealFrame = requestAnimationFrame(this.revealStep); return; }
    const before = this.reply.slice(0, this.shown);
    this.shown = this.reply.length;
    this.sentenceBeat(before, this.reply);
  }

  /** One frame of the reveal: a few more characters, or a breath at a sentence or a comma. */
  private revealStep = (now: number): void => {
    this.revealFrame = 0;
    const text = this.reply, from = this.shown;
    if (from >= text.length) { this.revealAt = 0; this.setTalking(false); return; }
    const dt = this.revealAt ? Math.min(100, now - this.revealAt) : 16;
    this.revealAt = now;
    const backlog = text.length - from;
    const hurry = backlog > REVEAL_CPS * CATCH_UP_MS / 1000;
    if (now < this.pauseUntil && !hurry) { this.setTalking(false); this.revealFrame = requestAnimationFrame(this.revealStep); return; }
    this.revealCarry += Math.max(REVEAL_CPS, backlog * 1000 / CATCH_UP_MS) * dt / 1000;
    let to = from;
    while (this.revealCarry >= 1 && to < text.length) {
      this.revealCarry--;
      const ch = text[to++]!, end = !/\S/.test(text[to] ?? " ");
      if (hurry || !end || !/[.!?,;:]/.test(ch)) continue;
      this.pauseUntil = now + (/[.!?]/.test(ch) ? SENTENCE_PAUSE_MS : COMMA_PAUSE_MS);
      this.revealCarry = 0;
      break;
    }
    this.shown = to;
    this.setTalking(to < text.length && now >= this.pauseUntil);
    this.sentenceBeat(text.slice(0, from), text.slice(0, to));
    this.revealFrame = requestAnimationFrame(this.revealStep);
  };

  private setTalking(on: boolean): void {
    if (on === this.talking) return;
    this.talking = on;
    this.owl?.talk(on);
  }

  /** The rest of the reply at once: the bubble closed, or a new exchange began. */
  private revealAll(): void {
    this.stopReveal();
    this.shown = this.reply.length;
  }

  private stopReveal(): void {
    if (this.revealFrame) cancelAnimationFrame(this.revealFrame);
    this.revealFrame = 0; this.revealAt = 0; this.revealCarry = 0; this.pauseUntil = 0;
    this.setTalking(false);
  }

  private clearReply(): void {
    this.stopReveal();
    this.reply = ""; this.shown = 0;
  }

  /** A sentence beat as a sentence end appears, at most twice in a reply; streaming chunks can split punctuation. */
  private sentenceBeat(before: string, after: string): void {
    const beats = (after.match(/[.!?](?:\s|$)/g) ?? []).length;
    const was = (before.match(/[.!?](?:\s|$)/g) ?? []).length;
    if (beats > was && this.replyGestures < 2) {
      if (this.conversationGesture(this.replyGestures === 0 ? "nod" : "ruffle")) this.replyGestures++;
    }
  }

  /** The input grows a line at a time as he types, up to about six, then scrolls. */
  private grow = (): void => {
    const el = this.input;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, INPUT_MAX_PX)}px`;
    el.style.overflowY = el.scrollHeight > INPUT_MAX_PX ? "auto" : "hidden";
    this.schedulePlace();
  };

  /** Activity keeps the exchange up; without it the bubble folds away, retaining the answer. */
  private touch = (): void => {
    this.onActivity();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.sending || this.dictation !== "off" || document.activeElement === this.input && this.input?.value) return this.touch();
      this.collapse();
    }, IDLE_MS);
  };

  // ── a turn ─────────────────────────────────────────────────────────────────

  private view(): ViewState {
    const s = manaStore.getState();
    const pane = s.rightPaneMode;
    const tab: ViewState["tab"] = pane === "goals" ? plannerTab() : null;
    const now = Date.now();
    const live: ViewState = {
      pane, ...(pane === "grocery" ? { shoppingList: shoppingList() } : {}), tab, week: s.currentWeek ?? null, summary: s.viewContext?.summary ?? null, note: s.viewContext?.note ?? null,
      focus: this.sitting ? { key: this.sitting.key, text: this.sitting.text, ...(this.sitting.thread ? { thread: this.sitting.thread } : {}) } : null,
      highlight: this.highlight && now - this.highlight.at < HIGHLIGHT_MS ? { key: this.highlight.key, text: this.highlight.text } : null,
      touched: this.touched && now - this.touched.at < TOUCH_MS ? { key: this.touched.key, text: this.touched.text, ...(this.touched.thread ? { thread: this.touched.thread } : {}) } : null,
    };
    return this.sitting && this.focusView ? { ...live, ...this.focusView, focus: live.focus, highlight: live.highlight, touched: null } : live;
  }

  private onSubmit = (e: Event): void => {
    e.preventDefault();
    void this.send(this.input?.value ?? "");
  };

  async send(raw: string, spoken = false): Promise<void> {
    const started = performance.now();
    const message = raw.replace(/\s+/g, " ").trim();
    if (!message || this.sending) return;
    if (this.mine && this.reply) this.exchanges = [...this.exchanges.slice(-19), { mine: this.mine, reply: this.reply }];
    this.spoken = spoken;
    this.reviewTake = "";
    this.historyOpen = false;
    this.stopConversation();
    this.replyGestures = 0;
    if (this.input && !spoken) { this.input.value = ""; this.grow(); }
    // A typed yes may apply a note change: what he typed in the note gets saved first.
    const pinnedNoteOpen = this.focusView?.note && manaStore.getState().viewContext?.note === this.focusView.note;
    if (manaStore.getState().rightPaneMode === "canvas" || pinnedNoteOpen || this.lines.some(l => l.kind === "draft" && l.draft.noteFile)) await settleNotes();
    const answering = this.pointing;
    this.abort?.abort();
    const abort = (this.abort = new AbortController());
    this.mine = message;
    this.clearReply();
    this.lines = [];
    this.slow = false;
    this.status = "Thinking";
    this.sending = true;
    this.touch();
    const s = manaStore.getState();
    const fast = matchFastLane(message, { owner: this.owner, pane: s.rightPaneMode, openTasks: s.commitments.filter(c => !c.done).map(c => c.title) });
    if (fast) { await this.runFast(fast, message, started); return; }
    this.slowTimer = setTimeout(() => { if (!this.reply) this.slow = true; }, SLOW_MS);
    let pointedNow = false;
    let mood: OwlMood | null = null;
    let move: OwlMove | null = null;
    // Its face answers the reply as the reply starts; the end only covers a failure.
    let faced = false;
    // A highlight goes with one line; follow-ups ride on the conversation.
    const view = this.view();
    this.highlight = null;
    // Done arrives before the stream closes (the server logs the turn after),
    // so he can type again at done, not when the last byte lands.
    let finished = false;
    const finish = (): void => {
      if (finished || this.abort !== abort) return;
      finished = true;
      this.sending = false;
      this.stopConversation();
      this.abort = null;
      if (this.slowTimer) clearTimeout(this.slowTimer);
      this.slowTimer = null;
      if (this.slow && !this.reply && !this.lines.length) this.lines = [{ kind: "error", text: UNREACHABLE }];
      this.slow = false;
      const failed = this.lines.some(line => line.kind === "error" || line.kind === "action" && !line.action.ok);
      // Its face follows the reply's mood, when it has one; calm shows nothing.
      if (failed) this.react("surprised", 20_000);
      else if (!faced && move) this.doMove(move);
      else if (!faced && mood && mood !== "calm" && !pointedNow) this.react(mood);
      // His line answered the question it asked: the row goes back to normal.
      if (answering && !pointedNow && this.pointing === answering) this.endPointing();
      this.touch();
    };
    try {
      for await (const ev of streamTurn({ message, view }, abort.signal)) {
        if (abort.signal.aborted) return;
        if (ev.type === "text") { this.reply += ev.text; this.slow = false; this.onReplyText(); }
        else if (ev.type === "action") { this.lines = [...this.lines, { kind: "action", action: ev.action, until: Date.now() + UNDO_MS }]; if (ev.action.ok) { this.flashDone(); void this.visit(ev.action.refs); if (ev.action.noteFile) noteChanged(ev.action.noteFile, ev.action.noteChange); if (ev.action.openNote) void openNote(ev.action.openNote, this); if (ev.action.shopping) void shoppingChanged(ev.action.shopping, this); } else this.playAnimation("surprised"); this.armChips(); }
        else if (ev.type === "draft") this.lines = [...this.lines, { kind: "draft", draft: ev.draft }];
        else if (ev.type === "notes") this.lines = [...this.lines, { kind: "notes", found: ev.found }];
        else if (ev.type === "confirm") this.lines = [...this.lines.filter(l => !(l.kind === "confirm" && l.confirm.id === ev.confirm.id)), { kind: "confirm", confirm: ev.confirm }];
        else if (ev.type === "notice") this.lines = [...this.lines, { kind: "notice", text: ev.text }];
        else if (ev.type === "error") { this.lines = [...this.lines, { kind: "error", text: ev.error || UNREACHABLE }]; this.slow = false; this.playAnimation("surprised"); }
        else if (ev.type === "point") { pointedNow = true; void this.startPointing(ev.ref, ev.title); }
        // A move or a face can be the whole answer, so it counts as a reply arriving.
        else if (ev.type === "mood") { mood = ev.mood; if (!move && mood !== "calm" && !this.pointing) { this.react(mood); faced = true; this.slow = false; } }
        else if (ev.type === "move") { move = ev.move; this.doMove(move); faced = true; this.slow = false; }
        else if (ev.type === "done") finish();
      }
    } finally {
      finish();
    }
  }

  /** The fast lane: done here, with no model turn, then told to the server for his conversation
   * and the turn log. `started` is when he sent it. */
  private async runFast(f: FastMatch, message: string, started: number): Promise<void> {
    // A highlight goes with one line, as it does to the model.
    this.highlight = null;
    let did: string | null;
    if (f.kind === "nav") {
      // The shell's route, as the sidebar uses. A new pane flies the owl to its perch there
      // (onStore): that's its one move, so no face on top of it.
      openPane(this, f.pane, f.tab);
      this.reply = f.note;
      this.onReplyText();
      did = f.note;
    } else if (f.kind === "move") {
      // A move is the whole answer, as when the model sends one: it never describes it in words.
      this.doMove(f.move);
      // With reduced motion only a face shows, and his conversation says so.
      did = reducedMotion() && f.move !== "sleepy" ? "Stayed still: reduced motion is on." : f.note;
    } else did = await this.fastAdd(f);
    this.sending = false;
    this.abort = null;
    this.touch();
    if (did) recordFast({ kind: f.kind, note: did, matched: f.rule, ms: performance.now() - started, message });
  }

  /** A task, a parked idea or a Shopping item, made by the call its own pane makes when he types
   * one, with Undo for 30 s. A task goes to the week on screen when the Weekly tab is showing, as
   * the pane's add does, and otherwise to this week. What it did, for his conversation, or null. */
  private async fastAdd(f: Extract<FastMatch, { kind: "add" }>): Promise<string | null> {
    this.status = "Adding";
    const s = manaStore.getState();
    const list = shoppingList();
    const week = f.target === "task" && s.rightPaneMode === "goals" && plannerTab() === "week" ? s.currentWeek : null;
    const [url, body]: [string, unknown] = f.target === "task" ? ["/api/commitments", { title: f.text, goalId: null, keyResultId: null, ...(week ? { week } : {}) }]
      : f.target === "idea" ? ["/api/ideas", { text: f.text }]
      : ["/api/grocery", { name: f.text, list }];
    const made = await request<{ id?: unknown }>("POST", url, body);
    const id = typeof made?.id === "number" && made.id > 0 ? made.id : null;
    if (!id) {
      this.lines = [{ kind: "error", text: "Couldn't add that: can't reach Mana right now." }];
      this.react("surprised", 20_000);
      return null;
    }
    const notes = addNotes(f.target, f.text, { week, current: isoWeekOf(new Date()), list });
    const refs: RowRef[] = f.target === "task" ? [{ kind: "commitment", id }] : f.target === "idea" ? [{ kind: "idea", id }] : [];
    const remove = `${url}/${id}`;
    const undoFast = async (): Promise<string> => {
      const t0 = performance.now();
      // The pane's own delete, for the row this made.
      if (!(await request("DELETE", remove))) return "Couldn't undo: can't reach Mana right now.";
      if (f.target === "shopping") void shoppingChanged({ list }, this);
      recordFast({ kind: "undo", note: `Undone: ${notes.did}`, matched: f.rule, ms: performance.now() - t0 });
      return `Undone: ${notes.shown}`;
    };
    this.lines = [{ kind: "action", action: { id: `fast-${f.target}-${id}`, ok: true, note: notes.shown, undoable: true, refs }, until: Date.now() + UNDO_MS, undoFast }];
    this.flashDone();
    void this.visit(refs);
    if (f.target === "shopping") void shoppingChanged({ list }, this);
    this.armChips();
    return notes.did;
  }

  private flashDone(): void {
    this.justActed = true;
    this.react("happy");
    if (this.doneTimer) clearTimeout(this.doneTimer);
    this.doneTimer = setTimeout(() => { this.justActed = false; this.doneTimer = null; }, 1200);
  }

  /** Re-render when the next Undo chip expires. */
  private armChips(): void {
    if (this.chipTimer) clearTimeout(this.chipTimer);
    const next = Math.min(...this.lines.filter((l): l is Extract<Line, { kind: "action" }> => l.kind === "action" && l.until > Date.now()).map(l => l.until));
    if (!Number.isFinite(next)) return;
    this.chipTimer = setTimeout(() => { this.lines = [...this.lines]; this.armChips(); }, Math.max(50, next - Date.now() + 20));
  }

  private async undo(line: Extract<Line, { kind: "action" }>): Promise<void> {
    this.touch();
    if (line.undoFast) {
      const run = line.undoFast, id = line.action.id;
      // The chip goes at once, so a second tap can't delete twice.
      this.lines = this.lines.map(l => (l === line ? { ...line, undone: "Undoing…" } : l));
      const note = await run();
      this.lines = this.lines.map(l => (l.kind === "action" && l.action.id === id ? { ...l, undone: note } : l));
      return;
    }
    const file = line.action.noteFile;
    if (file) await settleNotes();
    const r = await postJson<{ ok: boolean; note: string; shopping?: ActionNote["shopping"]; noteChange?: ActionNote["noteChange"] }>("/api/companion/undo", { id: line.action.id });
    this.lines = this.lines.map(l => (l === line ? { ...line, undone: r?.note ?? "Couldn't undo: can't reach Mana right now." } : l));
    if (r?.ok && file) noteChanged(file, r.noteChange);
    if (r?.ok && r.shopping) void shoppingChanged(r.shopping, this);
  }

  /** He approved a draft: the server writes it, and the line becomes the action, with Undo. */
  private async applyDraft(id: string): Promise<void> {
    this.touch();
    if (this.lines.some(l => l.kind === "draft" && l.draft.id === id && l.busy)) return;
    const file = this.lines.find((l): l is Extract<Line, { kind: "draft" }> => l.kind === "draft" && l.draft.id === id)?.draft.noteFile;
    this.lines = this.lines.map(l => (l.kind === "draft" && l.draft.id === id ? { ...l, busy: true } : l));
    // His last keystrokes in that note land first, so his autosave can't overwrite the change.
    if (file) await settleNotes();
    const r = await postJson<{ ok: boolean; note: string; action?: ActionNote }>("/api/companion/draft/apply", { id });
    const action: ActionNote = r?.action ?? { id: "", ok: false, note: r?.note ?? "Couldn't apply: can't reach Mana right now.", undoable: false, refs: [] };
    this.lines = this.lines.map(l => (l.kind === "draft" && l.draft.id === id ? { kind: "action", action, until: Date.now() + UNDO_MS } : l));
    if (action.ok) this.flashDone();
    if (action.ok && action.noteFile) noteChanged(action.noteFile);
    this.armChips();
  }

  /** He turned a draft down. */
  private async discardDraft(id: string): Promise<void> {
    this.touch();
    this.lines = this.lines.map(l => (l.kind === "draft" && l.draft.id === id ? { ...l, busy: true } : l));
    const r = await postJson<{ ok: boolean; note: string }>("/api/companion/draft/discard", { id });
    this.lines = this.lines.map(l => (l.kind === "draft" && l.draft.id === id ? { kind: "notice", text: r?.note ?? UNREACHABLE } : l));
  }

  /** He picked one of the notes that fit: it opens, and the list gives way to what happened. */
  private async pickNote(found: NoteChoices, hit: NoteHit): Promise<void> {
    this.touch();
    if (this.lines.some(l => l.kind === "notes" && l.found === found && l.busy)) return;
    this.lines = this.lines.map(l => (l.kind === "notes" && l.found === found ? { ...l, busy: true } : l));
    const ok = await openNote(hit.file, this);
    const action: ActionNote = { id: "", ok, note: ok ? `Opened: ${hit.title}` : `Couldn't open ${hit.title}: the notes pane didn't answer.`, undoable: false, refs: [] };
    this.lines = this.lines.map(l => (l.kind === "notes" && l.found === found ? { kind: "action", action, until: 0 } : l));
  }

  /** He tapped Publish (or Unpublish): the only way anything reaches his blog from here. */
  private async confirmNote(id: string): Promise<void> {
    this.touch();
    const line = this.lines.find((l): l is Extract<Line, { kind: "confirm" }> => l.kind === "confirm" && l.confirm.id === id);
    if (!line || line.busy) return;
    this.lines = this.lines.map(l => (l === line ? { ...line, busy: true } : l));
    // His last keystrokes in the note go out with it.
    await settleNotes();
    const r = await postJson<{ ok: boolean; note: string; action?: ActionNote }>("/api/companion/confirm/apply", { id });
    const action: ActionNote = r?.action ?? { id: "", ok: false, note: r?.note ?? "Couldn't do that: can't reach Mana right now.", undoable: false, refs: [] };
    this.lines = this.lines.map(l => (l.kind === "confirm" && l.confirm.id === id ? { kind: "action", action, until: 0 } : l));
    if (action.ok) { this.flashDone(); noteChanged(line.confirm.noteFile); }
    else this.react("surprised", 20_000);
  }

  /** He said not now to a publish. */
  private async discardConfirm(id: string): Promise<void> {
    this.touch();
    this.lines = this.lines.map(l => (l.kind === "confirm" && l.confirm.id === id ? { ...l, busy: true } : l));
    const r = await postJson<{ ok: boolean; note: string }>("/api/companion/confirm/discard", { id });
    this.lines = this.lines.map(l => (l.kind === "confirm" && l.confirm.id === id ? { kind: "notice", text: r?.note ?? UNREACHABLE } : l));
  }

  // ── pointing at a row (R10) ────────────────────────────────────────────────

  private async startPointing(ref: RowRef, title: string): Promise<void> {
    this.endVisit();
    this.endCome(false);
    this.clearPointed();
    const s = manaStore.getState();
    if (s.rightPaneMode !== "goals") s.setRightPaneMode("goals");
    // The server's live event moves the planner to the right tab; wait for the row to render.
    const el = await waitForRow(rowKey(ref), 2500);
    this.pointing = { ref, title, el };
    if (!el) return;
    el.classList.add("mana-companion-pointed");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    // Smooth scrolling fires scroll events; place again once it settles.
    setTimeout(this.schedulePlace, reduce ? 0 : 350);
    this.flyNext = true;
    this.schedulePlace();
  }

  private clearPointed(): void {
    this.pointing?.el?.classList.remove("mana-companion-pointed");
  }

  private endPointing(): void {
    this.clearPointed();
    this.pointing = null;
    this.flyNext = true;
    this.schedulePlace();
  }

  private async dismissPoint(): Promise<void> {
    const p = this.pointing;
    if (!p) return;
    this.endPointing();
    await postJson("/api/companion/point/dismiss", p.ref);
  }

  // ── he moves it; it walks over to what it changed ──────────────────────────

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerType = e.pointerType;
    if (e.button !== 0) return;
    // A finger on its head may be petting it. That works mid-reply too, when it can't be moved.
    const canMove = !this.pointing && !this.sending, pet = e.pointerType !== "mouse" && !reducedMotion() && this.onHead(e);
    if (canMove || pet) this.startDrag(e, true, canMove, pet);
  };

  /** The bubble drags too, from anywhere but its input and buttons. */
  private onBubbleDown = (e: PointerEvent): void => {
    this.touch();
    if (e.button !== 0 || this.pointing || this.sending) return;
    if ((e.target as Element | null)?.closest("input, textarea, button, a, select, [contenteditable], .mc-diff, .mc-reply, .mc-history, .mc-take-review")) return;
    this.startDrag(e, false, true, false);
  };

  private startDrag(e: PointerEvent, branch: boolean, canMove: boolean, pet: boolean): void {
    if (canMove) this.cancelTrip();
    const bo = this.open ? { x: this.bubble.x - this.pos.x, y: this.bubble.y - this.pos.y } : null;
    const d: Drag = this.drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: e.clientX - this.pos.x, dy: e.clientY - this.pos.y, bo, moved: false, branch, fly: null, flying: false,
      canMove, touch: e.pointerType !== "mouse", pet, slid: false, long: null, picked: false, shaken: false, talk: false, shake: { x: e.clientX, y: e.clientY, at: performance.now(), sign: 0, turns: [] } };
    if (branch) this.owl?.preload();
    // Held still: on a phone it listens until he lets go; with a mouse it's picked up and takes off.
    if (branch && d.touch) d.long = setTimeout(() => this.holdToTalk(d), LONG_PRESS_MS);
    else if (branch && canMove && !reducedMotion()) d.long = setTimeout(() => this.pickUp(d), LONG_PRESS_MS);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  /** A finger held still on the owl: it records until the finger lifts. */
  private holdToTalk(d: Drag): void {
    d.long = null;
    if (this.drag !== d || d.moved || d.slid || this.sending || this.micOpening || this.dictation !== "off" || this.reviewTake) return;
    d.talk = true;
    d.pet = false;
    buzz(12);
    void this.toggleDictation();
  }

  /** He held the avatar still: it's picked up, and takes off at once. */
  private pickUp(d: Drag): void {
    d.long = null;
    if (this.drag !== d || d.moved || d.slid) return;
    d.picked = d.flying = true;
    d.pet = false;
    this.dragging = true;
    this.endVisit();
    this.stopWatching();
    this.owl?.hold(true);
    if (d.touch) buzz(12);
  }

  private onPointerMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) { if (!d && e.pointerType === "mouse") this.petMove(e, false); return; }
    // Talking, the finger can wander; the owl stays put.
    if (d.talk) return;
    if (!d.slid && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_PX) return;
    d.slid = true;
    if (d.long) { clearTimeout(d.long); d.long = null; }
    // A finger stroking its head is petting, while it stays on the owl and slow. Past that it carries the owl, from where it is.
    if (d.pet) {
      if (this.petMove(e, true)) return;
      d.pet = false;
      this.owl?.lookAt(null);
      d.dx = e.clientX - this.pos.x; d.dy = e.clientY - this.pos.y;
    }
    if (!d.canMove) return;
    // A press on the bubble may have started a text selection before it became a drag.
    if (!d.moved) window.getSelection()?.removeAllRanges();
    // A quick move carries the owl on its branch. Carried longer, it takes off and flies after the branch until he lets go.
    if (!d.moved && d.branch && !d.flying) d.fly = setTimeout(() => { if (this.drag !== d) return; d.flying = true; this.owl?.hold(true); }, FLY_AFTER_MS);
    d.moved = true;
    this.dragging = true;
    this.endVisit();
    // He moved it himself: where he puts it is its perch now, so it doesn't fly back from there.
    this.endCome(false);
    const vp = this.viewport();
    const from = this.pos;
    this.pos = clampToView({ x: e.clientX - d.dx, y: e.clientY - d.dy }, vp, avatarSize(vp));
    if (d.branch) { this.owl?.carry(this.pos.x - from.x, this.pos.y - from.y); this.shakeStep(d, e); }
    // The bubble moves with it as one piece; the placement rules take over again on the drop.
    if (d.bo) this.bubble = clampBox({ x: this.pos.x + d.bo.x, y: this.pos.y + d.bo.y }, vp, { width: bubbleWidth(vp), height: this.bubbleEl?.offsetHeight ?? 120 });
  };

  /** Shaken back and forth while he carries it: it'll be dizzy when it lands. */
  private shakeStep(d: Drag, e: PointerEvent): void {
    const s = d.shake, now = performance.now(), dx = e.clientX - s.x, dy = e.clientY - s.y, dt = Math.max(1, now - s.at);
    s.x = e.clientX; s.y = e.clientY; s.at = now;
    if (d.shaken || Math.hypot(dx, dy) / dt * 1000 < SHAKE_SPEED) return;
    const sign = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 2 * Math.sign(dy);
    if (s.sign && sign === -s.sign) s.turns.push(now);
    s.sign = sign;
    s.turns = s.turns.filter(t => now - t < SHAKE_MS);
    if (s.turns.length < SHAKE_TURNS || reducedMotion()) return;
    d.shaken = true;
    if (d.touch) buzz([18, 40, 18]);
  }

  /** Slow strokes over its head are petting: it shuts its eyes, leans into his hand and hearts float up.
   * False when this isn't petting: off the owl, or too fast. */
  private petMove(e: PointerEvent, pressed: boolean): boolean {
    if (!this.owl || reducedMotion()) return false;
    const x = (e.clientX - this.pos.x) / this.size, y = (e.clientY - this.pos.y) / this.size;
    if (!this.onHead(e)) {
      this.stroke = null;
      // A finger that slips off the head but stays on the owl is still petting.
      return pressed && x > -0.05 && x < 1.05 && y > -0.05 && y < 1.05;
    }
    const now = performance.now(), s = this.stroke;
    if (pressed) this.owl.lookAt({ x: e.clientX, y: e.clientY });
    if (!s || now - s.at > 400) { this.stroke = { x: e.clientX, y: e.clientY, at: now, path: 0, turns: 0, sign: 0 }; return true; }
    const dx = e.clientX - s.x, dy = e.clientY - s.y, step = Math.hypot(dx, dy);
    if (step < 1) return true;
    if (step / Math.max(1, now - s.at) * 1000 > PET_MAX_SPEED) { this.stroke = null; return false; }
    const sign = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 2 * Math.sign(dy);
    if (s.sign && sign === -s.sign) s.turns++;
    Object.assign(s, { x: e.clientX, y: e.clientY, at: now, path: s.path + step, sign });
    // A finger on it strokes on purpose; a passing cursor has to go back and forth at least once.
    if (s.path < this.size * PET_STROKE || !(pressed || s.turns > 0)) return true;
    s.path = 0;
    if (this.owl.gesture("pet", true)) {
      this.onActivity();
      if (pressed && now - this.lastPetBuzz > PET_BUZZ_GAP_MS) { this.lastPetBuzz = now; buzz(8); }
    }
    return true;
  }

  /** The pointer is over the owl's head: the top half of the avatar, between its ear tufts. */
  private onHead(e: PointerEvent): boolean {
    const x = (e.clientX - this.pos.x) / this.size, y = (e.clientY - this.pos.y) / this.size;
    return x > 0.15 && x < 0.85 && y > 0.04 && y < 0.52;
  }

  /** The avatar's size in CSS pixels: smaller on a phone. */
  private get size(): number { return avatarSize(this.viewport()); }

  /** A phone has no cursor to follow: it glances at where his finger lands. */
  private onGlance = (e: PointerEvent): void => {
    if (e.pointerType !== "touch" || !this.owner || this.rest !== "idle" || this.drag || this.sending || reducedMotion()) return;
    if (e.composedPath().includes(this)) return;
    this.owl?.lookAt({ x: e.clientX, y: e.clientY });
    if (this.glanceTimer) clearTimeout(this.glanceTimer);
    this.glanceTimer = setTimeout(() => { this.glanceTimer = null; if (!this.typingTimer && !this.drag) this.owl?.lookAt(null); }, GLANCE_MS);
  };

  /** Sounds are off unless he turns them on in Settings. */

  /** A long press on a phone would open the browser's menu over the owl. A right-click opens the owl's own. */
  private onContextMenu = (e: Event): void => {
    e.preventDefault();
    if (this.pointerType !== "mouse" || !this.avatarEl) return;
    const m = e as MouseEvent;
    openOwlMenu({ x: m.clientX, y: m.clientY }, this.avatarEl, [
      { label: "Type to Mana", run: () => this.typeToMana() },
      { label: "Talk to Mana", run: () => void this.toggleDictation() },
      ...(this.exchanges.length || this.mine ? [{ label: this.historyOpen && this.open ? "Hide chat history" : "Chat history", run: () => this.toggleHistory() }] : []),
      { label: "Hide owl", run: () => setOwlHidden(true) },
    ]);
  };

  /** A drop keeps the spot, or goes home when it lands near home. A tap falls through to the click. */
  private onPointerUp = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.stroke = null;
    if (d.fly) clearTimeout(d.fly);
    if (d.long) clearTimeout(d.long);
    // Let go after a hold: send what he said. Lifted before the mic opened, nothing is sent.
    if (d.talk) {
      this.dragged = true; setTimeout(() => { this.dragged = false; }, 0);
      if (this.dictation === "listening") void this.finishDictation(true);
      else if (this.micOpening) void this.cancelDictation();
      return;
    }
    if (d.touch && d.slid) this.owl?.lookAt(null);
    if (!d.moved) {
      // Picked up and put back, or petted: it lands where it was, and the click that ends the press doesn't open the bubble.
      if (d.picked) { this.owl?.hold(false); this.dragging = false; }
      if (d.picked || d.slid) { this.dragged = true; setTimeout(() => { this.dragged = false; }, 0); }
      return;
    }
    // Let go: if it took off, the owl comes back down and lands on the branch.
    if (d.flying) this.owl?.hold(false);
    if (d.shaken) this.owl?.gesture("dizzy", true);
    this.dragging = false;
    // The click that ends a drag, if the browser sends one, comes before this timeout.
    this.dragged = true;
    setTimeout(() => { this.dragged = false; }, 0);
    const vp = this.viewport();
    const previousSpot = this.spot;
    const size = avatarSize(vp);
    this.spot = nearHome(this.pos, homePosition(vp, this.obstacles(), size)) ? null : toSpot(this.pos, vp, size);
    // Dropped on a row, it's about that row, and it's ready to listen.
    const under = this.spot ? this.underAvatar() : null;
    // The drop is newer than an earlier highlight, which stays only when it's inside what he dropped it on.
    if (under && this.highlight && !under.text.includes(this.highlight.text)) this.highlight = null;
    if (under && !this.sitting) this.returnSpot = previousSpot;
    this.setFocus(under);
    if (under) {
      if (this.reactionTimer) clearTimeout(this.reactionTimer);
      this.reaction = null;
      void this.updateComplete.then(() => { this.owl?.gesture("nod"); this.lookAtInput(); });
    } else { this.spots = { ...this.spots, [this.pane]: this.spot ?? "home" }; saveSpots(this.spots); }
    if (under && !this.open) this.show();
    else if (!this.open) this.typeArmedUntil = Date.now() + TYPE_ARM_MS;
    this.schedulePlace();
  };

  /** What's under the avatar: the row it sits on, or the text at that spot. */
  private underAvatar(): (ScreenTouch & { el: HTMLElement }) | null {
    const x = this.pos.x + this.size / 2, y = this.pos.y + this.size / 2;
    for (const el of document.elementsFromPoint(x, y)) {
      if (!(el instanceof HTMLElement) || this.contains(el)) continue;
      const row = el.closest<HTMLElement>("[data-row-key]");
      if (row) return { key: row.dataset.rowKey ?? null, text: textOf(row, 400), el: row, ...(Number(row.dataset.manaThread) > 0 ? { thread: Number(row.dataset.manaThread) } : {}) };
      const block = el.closest<HTMLElement>(TEXT_BLOCKS);
      const text = block ? textOf(block, MAX_FOCUS) : "";
      return block && text.length >= 2 ? { key: null, text, el: block } : null;
    }
    return null;
  }

  private setFocus(f: (ScreenTouch & { el: HTMLElement }) | null): void {
    const identity = (source: ScreenTouch | null) => source ? `${source.key ?? source.text}:${source.thread ?? ""}` : "";
    if (f && identity(f) !== identity(this.sitting)) {
      // A new subject starts a clean exchange; old proposals never follow the owl.
      for (const line of this.lines) {
        if (line.kind === "draft") void postJson("/api/companion/draft/discard", { id: line.draft.id });
        if (line.kind === "confirm") void postJson("/api/companion/confirm/discard", { id: line.confirm.id });
      }
      this.mine = ""; this.clearReply(); this.lines = [];
      this.stopConversation();
    }
    this.sitting?.el?.classList.remove("mana-companion-focus");
    this.focusView = null;
    if (f) {
      const { pane, tab, week, summary, note } = this.view();
      this.focusView = { pane, tab, week, summary, note };
      if (f.key?.startsWith("message:")) this.focusView = { pane: "inbox", summary: "Inbox message", note: null };
      if (f.key?.startsWith("chat:")) this.focusView = { pane: "workshop", summary: "Workshop conversation", note: null };
    }
    this.sitting = f;
    f?.el.classList.add("mana-companion-focus");
  }

  /** After it changes a row that's on screen, it walks over to it, then goes back. */
  private async visit(refs: RowRef[] | undefined): Promise<void> {
    const ref = refs?.[0];
    if (!ref || this.pointing || this.dragging || reducedMotion()) return;
    // The planner re-renders from the live event; give the row a moment to appear.
    const el = await waitForRow(rowKey(ref), 1500);
    if (!el || this.pointing || this.dragging || !onScreen(el, this.viewport()) || !isSeen(el)) return;
    this.endCome(false);
    this.visiting = el;
    if (this.visitTimer) clearTimeout(this.visitTimer);
    this.visitTimer = setTimeout(this.endVisitLater, VISIT_MS);
    this.flyNext = true;
    this.schedulePlace();
  }

  private endVisit(): void {
    if (this.visitTimer) clearTimeout(this.visitTimer);
    this.visitTimer = null;
    if (!this.visiting) return;
    this.visiting = null;
    this.flyNext = true;
    this.schedulePlace();
  }

  /** A visit lasts VISIT_MS once it has landed beside the row: a flight there takes a moment. */
  private endVisitLater = (): void => {
    const wait = this.trip ? VISIT_MS : this.arrivedAt + LANDING_MS + VISIT_MS - performance.now();
    if (wait > 50) this.visitTimer = setTimeout(this.endVisitLater, wait);
    else this.endVisit();
  };

  /** He called it over: it flies to him (beside his cursor on a desktop when that moved in the
   * last COME_CURSOR_MS, else the middle of the screen), stays COME_MS, then flies back. Closing
   * the bubble sends it back sooner. Never with reduced motion. */
  private comeOver(): void {
    if (reducedMotion() || this.dragging || this.pointing) return;
    const c = this.cursor;
    this.endVisit();
    this.coming = { near: c && Date.now() - c.at < COME_CURSOR_MS ? { x: c.x, y: c.y } : null };
    if (this.comeTimer) clearTimeout(this.comeTimer);
    this.comeTimer = setTimeout(this.endComeLater, COME_MS);
    this.owl?.preload();
    this.flyNext = true;
    this.schedulePlace();
  }

  /** Its time with him is up; if it's still on its way, once it has landed. */
  private endComeLater = (): void => {
    if (this.trip) { this.comeTimer = setTimeout(this.endComeLater, 500); return; }
    this.endCome();
  };

  /** It goes back to its perch (`back`), or just stops: something else is moving it now. */
  private endCome(back = true): void {
    if (this.comeTimer) clearTimeout(this.comeTimer);
    this.comeTimer = null;
    if (!this.coming) return;
    this.coming = null;
    if (!back) return;
    this.flyNext = true;
    this.schedulePlace();
  }

  // ── it flies to things ─────────────────────────────────────────────────────

  /** Flies to `to`: up off its branch, along an arc, and down onto its branch there. The box sits at
   * `to` at once and a transform carries it over; carry() each frame tells the owl, which chases it
   * and leans into the turn. False when it can't fly (reduced motion, artwork not loaded) or the
   * place is near enough to slide to. */
  private flyTo(to: Point): boolean {
    const owl = this.owl, t = this.trip;
    if (reducedMotion() || !owl?.canFly()) return false;
    if (t && t.to.x === to.x && t.to.y === to.y) return true;
    const at = { x: this.pos.x + (t?.off.x ?? 0), y: this.pos.y + (t?.off.y ?? 0) };
    const dist = Math.hypot(to.x - at.x, to.y - at.y), now = performance.now();
    if (!t && dist < FLY_MIN_PX) return false;
    const off = { x: at.x - to.x, y: at.y - to.y };
    // Already up, it heads for the new place from where it is; on its branch, it takes off first.
    const go = t ? Math.max(now, t.go) : now + (owl.airborne() ? 0 : TAKEOFF_MS);
    this.trip = { to, from: off, off, lift: Math.min(140, dist * 0.35), go, ms: Math.max(CRUISE_MS[0], Math.min(CRUISE_MS[1], dist / CRUISE_PX_S * 1000)), raf: t?.raf ?? 0 };
    if (!t) { owl.hold(true, true); this.avatarEl?.setAttribute("data-flying", ""); }
    this.pos = { x: to.x, y: to.y };
    this.applyTrip();
    if (!this.trip.raf) this.trip.raf = requestAnimationFrame(this.tripStep);
    return true;
  }

  private tripStep = (now: number): void => {
    const t = this.trip;
    if (!t) return;
    t.raf = 0;
    if (now >= t.go) {
      // Eased along the way, on an arc that rises over the middle of it.
      const u = Math.min(1, (now - t.go) / t.ms), e = 0.5 - 0.5 * Math.cos(Math.PI * u), was = t.off;
      t.off = { x: t.from.x * (1 - e), y: t.from.y * (1 - e) - t.lift * Math.sin(Math.PI * e) };
      this.owl?.carry(t.off.x - was.x, t.off.y - was.y);
      this.applyTrip();
      if (u >= 1) { this.endTrip(); return; }
    }
    t.raf = requestAnimationFrame(this.tripStep);
  };

  private applyTrip(): void {
    const t = this.trip;
    if (t && this.avatarEl) this.avatarEl.style.transform = `translate(${t.off.x}px, ${t.off.y}px)`;
  }

  /** Arrived: the owl comes down onto its branch. */
  private endTrip(): void {
    const t = this.trip;
    if (!t) return;
    if (t.raf) cancelAnimationFrame(t.raf);
    this.trip = null;
    this.arrivedAt = performance.now();
    this.avatarEl?.style.removeProperty("transform");
    this.avatarEl?.removeAttribute("data-flying");
    this.owl?.hold(false);
  }

  /** He grabbed it mid-flight, or it can't fly on: it stays where it is on screen. */
  private cancelTrip(): void {
    const t = this.trip;
    if (!t) return;
    this.pos = { x: this.pos.x + t.off.x, y: this.pos.y + t.off.y };
    this.endTrip();
  }

  // ── dictation ──────────────────────────────────────────────────────────────

  /** ⌘D or the mic: the first press listens, the second sends what he said. */
  async toggleDictation(): Promise<void> {
    if (this.reviewTake) { await this.send(this.reviewTake, true); return; }
    if (this.dictation === "writing") return;
    if (this.dictation === "listening") return this.finishDictation(true);
    if (this.micOpening) return this.cancelDictation();
    if (this.sending) return;
    const generation = ++this.takeGeneration;
    this.typing = false;
    this.historyOpen = false;
    this.input?.blur();
    if (isEditable(document.activeElement)) (document.activeElement as HTMLElement).blur();
    this.revealAll();
    this.stopConversation();
    this.lines = this.lines.filter(l => l.kind !== "error");
    this.micOpening = true;
    if (!this.open) this.show();
    try {
      await this.recorder.start({
        level: level => this.avatarEl?.style.setProperty("--mc-level", String(level)),
        pause: () => { if (generation === this.takeGeneration) void this.finishDictation(true); },
      });
    } catch {
      if (generation === this.takeGeneration) {
        this.lines = [...this.lines, { kind: "error", text: "I can't hear you: the mic is blocked or unavailable. You can type instead." }];
        this.playAnimation("surprised");
      }
      return;
    } finally {
      if (generation === this.takeGeneration) this.micOpening = false;
    }
    if (generation !== this.takeGeneration || !this.recorder.active) return;
    this.dictation = "listening";
    if (this.pointerType !== "mouse") buzz(10);
    this.touch();
    this.takeTimer = setTimeout(() => void this.finishDictation(), MAX_TAKE_MS);
  }

  /** Transcribe without putting words in the editor. A capped take needs explicit review. */
  private async finishDictation(send = false): Promise<void> {
    if (this.dictation !== "listening") return;
    const generation = this.takeGeneration;
    if (this.takeTimer) clearTimeout(this.takeTimer);
    this.takeTimer = null;
    this.dictation = "writing";
    this.avatarEl?.style.removeProperty("--mc-level");
    const abort = this.sttAbort = new AbortController();
    let heard = "";
    try {
      const take = await this.recorder.stop();
      if (generation !== this.takeGeneration) return;
      if (take && "silent" in take) {
        this.lines = [...this.lines, { kind: "error", text: silenceNote(take.mic) }];
        this.playAnimation("surprised");
        return;
      }
      heard = take ? await transcribe(take.wav, abort.signal) : "";
      if (generation !== this.takeGeneration) return;
      if (!heard) this.lines = [...this.lines, { kind: "notice", text: "I didn't catch that. Tap to try again." }];
      else if (!send) this.reviewTake = heard;
    } catch {
      if (generation === this.takeGeneration) {
        this.lines = [...this.lines, { kind: "error", text: "Couldn't hear that clearly. Try again." }];
        this.playAnimation("surprised");
      }
    } finally {
      if (generation === this.takeGeneration) {
        this.sttAbort = null;
        this.dictation = "off";
        this.touch();
      }
    }
    if (generation === this.takeGeneration && send && heard) void this.send(heard, true);
  }

  private async cancelDictation(): Promise<void> {
    if (this.tapTimer) clearTimeout(this.tapTimer);
    this.tapTimer = null;
    this.lastTap = null;
    this.takeGeneration++;
    if (this.takeTimer) clearTimeout(this.takeTimer);
    this.takeTimer = null;
    this.sttAbort?.abort();
    this.sttAbort = null;
    this.micOpening = false;
    this.dictation = "off";
    this.avatarEl?.style.removeProperty("--mc-level");
    await this.recorder.cancel();
  }

  // ── render ─────────────────────────────────────────────────────────────────

  private renderDraft(l: Extract<Line, { kind: "draft" }>) {
    const SAYS = { del: "Removed: ", add: "Added: ", same: "", gap: "" } as const;
    return html`<div class="mc-draft">
      <p class="mc-draft-label">${l.draft.label}</p>
      <div class="mc-diff">${l.draft.lines.map(d => d.kind === "gap"
        ? html`<p class="mc-diff-gap" aria-hidden="true">…</p>`
        : html`<p class="mc-diff-line" data-kind=${d.kind}><span class="mc-sr">${SAYS[d.kind]}</span>${d.text || "\u00a0"}</p>`)}</div>
      <p class="mc-draft-actions">
        <button type="button" class="mc-apply" ?disabled=${!!l.busy} @click=${() => void this.applyDraft(l.draft.id)}>Apply</button>
        <button type="button" class="mc-undo" ?disabled=${!!l.busy} @click=${() => void this.discardDraft(l.draft.id)}>Not now</button>
      </p>
    </div>`;
  }

  private renderNotes(l: Extract<Line, { kind: "notes" }>) {
    const q = l.found.query;
    return html`<div class="mc-draft" data-kind="notes">
      <p class="mc-draft-label">${l.found.partial ? `Nothing has all of “${q}”. These come close:` : `Notes for “${q}”:`}</p>
      <div class="mc-picks">${l.found.hits.map(h => html`<button type="button" class="mc-pick" ?disabled=${!!l.busy} @click=${() => void this.pickNote(l.found, h)}>${h.title}</button>`)}</div>
    </div>`;
  }

  private renderConfirm(l: Extract<Line, { kind: "confirm" }>) {
    const c = l.confirm;
    return html`<div class="mc-draft" data-kind="confirm">
      <p class="mc-draft-label">${c.label}</p>
      <p class="mc-confirm-text">${c.text}</p>
      <p class="mc-draft-actions">
        <button type="button" class="mc-apply" ?disabled=${!!l.busy} @click=${() => void this.confirmNote(c.id)}>${l.busy ? (c.kind === "publish" ? "Publishing…" : "Unpublishing…") : c.button}</button>
        <button type="button" class="mc-undo" ?disabled=${!!l.busy} @click=${() => void this.discardConfirm(c.id)}>Not now</button>
      </p>
    </div>`;
  }

  private renderLine(l: Line) {
    if (l.kind === "draft") return this.renderDraft(l);
    if (l.kind === "notes") return this.renderNotes(l);
    if (l.kind === "confirm") return this.renderConfirm(l);
    if (l.kind !== "action") return html`<p class="mc-line" data-kind=${l.kind}><span>${rich(l.text)}</span></p>`;
    const chip = l.action.ok && l.action.undoable && !l.undone && l.until > Date.now();
    const link = l.action.ok && !l.undone && l.action.url && /^https:\/\//.test(l.action.url) ? l.action.url : null;
    return html`<p class="mc-line" data-kind=${l.action.ok ? "action" : "error"}>
      <span>${l.undone ?? l.action.note}${link ? html` <a class="mc-link" href=${link} target="_blank" rel="noopener noreferrer">View post</a>` : nothing}</span>
      ${chip ? html`<button type="button" class="mc-undo" @click=${() => void this.undo(l)}>Undo</button>` : nothing}
    </p>`;
  }

  override render() {
    if (!this.owner || this.owlHidden) return nothing;
    const state = this.sending ? "thinking" : this.justActed ? "done" : this.pointing ? "pointing" : "idle";
    const hl = this.highlight && Date.now() - this.highlight.at < HIGHLIGHT_MS ? this.highlight : null;
    const owlState = resolveOwlState({ override: this.animationState, dictation: this.dictation, sending: this.sending && !this.readingReply,
      reaction: this.reaction, curious: this.rest === "idle" && !!(this.pointing || this.visiting || this.sitting || hl || this.dragging), open: this.open, rest: this.rest });
    // Only name a source when it is offscreen. The item under the owl needs no caption.
    const about = this.pointing && !this.pointing.el
      ? html`<p class="mc-source">${this.pointing.title}</p>` : nothing;
    return html`
      ${this.open || this.pointing ? html`
        <div class="mc-bubble" role="dialog" aria-label="Mana" ?data-dragging=${this.dragging} style="left:${this.bubble.x}px;top:${this.bubble.y}px;width:${bubbleWidth(this.viewport())}px;max-height:${Math.max(80, this.viewport().height - 2 * MARGIN)}px;${this.open ? "" : "display:none"}"
          @pointerdown=${this.onBubbleDown} @pointermove=${this.onPointerMove} @pointerup=${this.onPointerUp} @pointercancel=${this.onPointerUp} @keydown=${this.touch}>
          ${this.mine && !this.spoken && !this.historyOpen ? html`<p class="mc-mine">${this.mine}</p>` : nothing}
          ${about}
          ${this.shown && !this.historyOpen ? html`<p class="mc-reply" aria-live="polite">${rich(this.reply.slice(0, this.shown).trim(), this.shown < this.reply.length)}</p>` : nothing}
          ${this.sending && !this.reply && !this.slow ? html`<p class="mc-status" role="status">${this.status}<span class="mc-dots"></span></p>` : nothing}
          ${this.slow ? html`<p class="mc-line" data-kind="error"><span>${UNREACHABLE}</span></p>` : nothing}
          ${this.lines.map(l => this.renderLine(l))}
          ${this.micOpening || this.dictation !== "off" || this.reviewTake ? html`<div class="mc-voice">
            <span role="status">${this.micOpening ? "Opening mic…" : this.dictation === "listening" ? "Listening…" : this.reviewTake ? "Ready to send" : "Thinking…"}</span>
          </div>` : nothing}
          ${this.historyOpen ? html`<section class="mc-history" aria-label="Chat history">
            ${[...this.exchanges, ...(this.mine ? [{ mine: this.mine, reply: this.reply }] : [])].map(ex => html`<div class="mc-exchange"><p class="mc-mine">${ex.mine}</p><p>${ex.reply}</p></div>`)}
          </section>` : nothing}
          <form class="mc-form" @submit=${this.onSubmit}>
            <textarea class="mc-input" rows="1" enterkeyhint="send" autocomplete="off" maxlength="2000" aria-label="Say something to Mana"
              placeholder="Say something to Mana"
              @input=${this.onInput} @keydown=${this.onInputKey}></textarea>
            <div class="mc-field-actions">
              <button type="submit" class="mc-send" aria-label="Send message" ?disabled=${this.sending}>${RETURN}</button>
              <button type="button" class="mc-tool mc-mic" data-state=${this.dictation} aria-label=${this.dictation === "listening" ? "Stop and send" : this.reviewTake ? "Send recording" : "Talk to Mana"}
              ?disabled=${this.dictation === "writing" || this.micOpening || this.sending} @click=${() => void this.toggleDictation()}>${MIC}</button>
            </div>
          </form>
        </div>` : nothing}
      <button type="button" class="mc-avatar" data-state=${state} data-animation=${owlState} data-voice=${this.micOpening ? "opening" : this.dictation} ?data-dragging=${this.dragging} aria-label=${this.dictation === "listening" ? "Stop and send" : this.micOpening ? "Cancel recording" : "Type to Mana"} aria-expanded=${this.open ? "true" : "false"}
        style=${styleMap({ left: `${this.pos.x}px`, top: `${this.pos.y}px`, "--mc-size": `${this.size}px` })} @click=${this.toggle} @contextmenu=${this.onContextMenu}
        @pointerdown=${this.onPointerDown} @pointermove=${this.onPointerMove} @pointerup=${this.onPointerUp} @pointercancel=${this.onPointerUp}
        @pointerenter=${this.onHover}>
        <mana-owl .state=${owlState} .trigger=${this.reactionTrigger}></mana-owl>
      </button>
    `;
  }
}

/** A shown proposal's exact wording ("So: *Ship reporting*?") in italics; everything else as text.
 * While the reply is still appearing, an opened proposal is italic before its closing star arrives. */
function rich(text: string, partial = false) {
  const parts = (partial && (text.match(/\*/g)?.length ?? 0) % 2 ? `${text}*` : text).split(/\*([^*\n]+)\*/g);
  return parts.map((p, i) => (i % 2 ? html`<em>${p}</em>` : p));
}

/** The row's element, once the planner has rendered it (it may be switching tabs). */
function waitForRow(key: string, ms: number): Promise<HTMLElement | null> {
  const find = () => {
    const el = document.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`);
    return el && el.getClientRects().length ? el : null;
  };
  return new Promise(resolve => {
    const start = performance.now();
    const tick = () => {
      const el = find();
      if (el || performance.now() - start > ms) resolve(el);
      else requestAnimationFrame(tick);
    };
    tick();
  });
}

/** The Goals pane's tab he has open (it keeps it in localStorage); Weekly when unknown. */
function plannerTab(): PlannerTab {
  try { const t = localStorage.getItem(PLANNER_TAB_KEY); return t === "ideas" || t === "goals" ? t : "week"; } catch { return "week"; }
}

/** The Shopping pane's list he has open: Grocery or To buy. */
function shoppingList(): "grocery" | "buy" {
  try { return localStorage.getItem("cockpit.shopping_tab") === "buy" ? "buy" : "grocery"; } catch { return "grocery"; }
}

/** Tells the server what the fast lane did, for the day's conversation and the turn log. Fire and
 * forget: a failure here never holds up the bubble. */
function recordFast(body: { kind: FastMatch["kind"] | "undo"; note: string; matched: string; ms: number; message?: string }): void {
  void postJson("/api/companion/fast", { ...body, ms: Math.round(body.ms) });
}

/** A JSON call that gives up after SLOW_MS: the parsed answer, or null on any failure. Never throws. */
async function request<T = unknown>(method: "POST" | "DELETE", url: string, body?: unknown): Promise<T | null> {
  try {
    const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), signal: AbortSignal.timeout?.(SLOW_MS) });
    return res.ok ? ((await res.json().catch(() => ({}))) as T) : null;
  } catch { return null; }
}

/** Before a change to one of his notes lands: the notes pane saves what he
 * just typed, and says when its writes are in (at most 3 s). Without a notes
 * pane nobody answers, and it goes ahead at once. */
async function settleNotes(): Promise<void> {
  const waits: Array<Promise<unknown>> = [];
  window.dispatchEvent(new CustomEvent("mana:notes-settle", { detail: { wait: (p: Promise<unknown>) => { waits.push(p); } } }));
  if (waits.length) await Promise.race([Promise.allSettled(waits), new Promise(r => setTimeout(r, 3000))]);
}

/** Opens a pane the way the sidebar does: the shell's route, which on a phone also
 * switches from Chat to Tools; with no shell listening (the browser test), the
 * store. The Goals pane opens on `tab`: a planner that mounts reads his saved
 * tab, and one already on screen gets that tab pressed, as he would press it. */
function openPane(origin: HTMLElement, pane: RightPaneMode, tab: PlannerTab | null = null): void {
  if (tab) {
    try { localStorage.setItem(PLANNER_TAB_KEY, tab); } catch { /* storage blocked: a planner that mounts keeps its tab */ }
    document.querySelector<HTMLElement>(`planner-tabs [data-planner-tab="${tab}"]`)?.click();
  }
  origin.dispatchEvent(new CustomEvent("notif-navigate", { detail: { mode: pane }, bubbles: true, composed: true }));
  const s = manaStore.getState();
  if (s.rightPaneMode !== pane) s.setRightPaneMode(pane);
}

/** Opens one of his notes in the notes pane. Elsewhere, it switches to the
 * notes pane first and asks again until the pane answers: it mounts on
 * demand. False when nothing answered in 4 s. */
async function openNote(file: string, origin: HTMLElement): Promise<boolean> {
  const ask = () => {
    let heard = false;
    window.dispatchEvent(new CustomEvent("mana:open-note", { detail: { file, ack: () => { heard = true; } } }));
    return heard;
  };
  openPane(origin, "canvas");
  if (ask()) return true;
  const start = performance.now();
  return new Promise(resolve => {
    const tick = () => { if (ask()) resolve(true); else if (performance.now() - start > 4000) resolve(false); else setTimeout(tick, 100); };
    setTimeout(tick, 50);
  });
}

/** A note changed under the notes pane: it shows the change now, not at its next poll. */
function noteChanged(file: string, change?: ActionNote["noteChange"]): void {
  window.dispatchEvent(new CustomEvent("mana:note-changed", { detail: { file, change } }));
}

/** An element's visible text on one line, cut to `max`. */
function textOf(el: HTMLElement, max: number): string {
  return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** He's typing somewhere already: an input, a text area, the notes editor. */
function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

/** The element's box when it's rendered and at least partly on screen. */
function onScreen(el: HTMLElement | null | undefined, vp: Viewport): DOMRect | null {
  if (!el?.isConnected || !el.getClientRects().length) return null;
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < vp.height ? r : null;
}

function reducedMotion(): boolean {
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** A short buzz on phones that have one (Android); iPhones and desktops ignore it. */
function buzz(pattern: number | number[]): void {
  try { navigator.vibrate?.(pattern); } catch { /* not allowed here: it just doesn't buzz */ }
}

/** Its perch per pane: a spot, or "home" for the corner. "*" is the single spot kept before perches
 * were per pane; it stands for every pane he hasn't placed it on since. */
type Spots = Record<string, Spot | "home">;

function loadSpots(): Spots {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SPOT_KEY) || "null");
    if (!raw || typeof raw !== "object") return {};
    const isSpot = (v: unknown): v is Spot => !!v && Number.isFinite((v as Spot).xr) && Number.isFinite((v as Spot).yr);
    if (isSpot(raw)) return { "*": { xr: raw.xr, yr: raw.yr } };
    const out: Spots = {};
    for (const [pane, v] of Object.entries(raw)) if (v === "home" || isSpot(v)) out[pane] = v === "home" ? v : { xr: v.xr, yr: v.yr };
    return out;
  } catch { return {}; }
}

function spotFor(spots: Spots, pane: string): Spot | null {
  const s = spots[pane] ?? spots["*"];
  return s && s !== "home" ? s : null;
}

function saveSpots(spots: Spots): void {
  try { localStorage.setItem(SPOT_KEY, JSON.stringify(spots)); }
  catch { /* storage blocked: it just won't remember its perches */ }
}

declare global {
  interface HTMLElementTagNameMap {
    "mana-companion": ManaCompanion;
  }
}

/** Shopping mounts on demand. Its listener applies tab/display changes and
 * refreshes once, so a successful action and Undo are visible immediately. */
async function shoppingChanged(view: NonNullable<ActionNote["shopping"]>, origin: HTMLElement): Promise<void> {
  // Reuse the shell's direct-tool navigation so the list is visible on phones.
  origin.dispatchEvent(new CustomEvent("notif-navigate", { detail: { mode: "grocery" }, bubbles: true, composed: true }));
  const ask = () => {
    let heard = false;
    window.dispatchEvent(new CustomEvent("mana:shopping-changed", { detail: { ...view, ack: () => { heard = true; } } }));
    return heard;
  };
  if (ask()) return;
  const state = manaStore.getState();
  if (state.rightPaneMode !== "grocery") state.setRightPaneMode("grocery");
  const start = performance.now();
  await new Promise<void>(resolve => {
    const tick = () => { if (ask() || performance.now() - start > 4000) resolve(); else setTimeout(tick, 100); };
    setTimeout(tick, 50);
  });
}
