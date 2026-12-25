import { html, nothing, render } from "lit";
import { customElement, state } from "lit/decorators.js";
import { styleMap } from "lit/directives/style-map.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { QURAN_RECITERS, QURAN_TRANSLATIONS, type QuranAyah, type QuranTranslation, type QuranTranslationId, type QuranBookmarkState, type QuranFoundAyah, type QuranListen, type QuranLayout, type QuranNote, type QuranOverview, type QuranReciter, type QuranRecording, type QuranSurah, type QuranSurahMeta, type QuranTajweed } from "@shared/types";
import "./quran.css";
import type { QuranQcfLine, QuranQcfPage } from "@shared/types";
import { RecitationPlayer, type Clip } from "./recitation-player";
import { choiceId, covers, pickRecitation, type RecitationChoice } from "./recitation-choice";
import { nowPlaying } from "./now-playing";
import { searchQuran } from "./quran-search";
import { logUsage } from "../../lib/usage-log";
import { Recorder } from "../companion/recorder";
import { encodeMuLawWav, silenceNote } from "../companion/dictation";
import { ScIcon } from "../ui/sc-icon";
import { openBookmarkHistory } from "./bookmark-history";
import { hearsKeys, watchFront } from "@/lib/desktop";

ScIcon.register("qr-bookmark", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4-7 4z"/></svg>`);

// The owner's own Quran reader. The text is Tanzil's (served a surah at a time,
// cached for a year per version) in the King Fahd Complex Hafs script, read
// page by page as in the Madani mushaf or ayah by ayah with the translation.
// Notes and the reading spot are private per member, recitations stream from
// EveryAyah straight to the browser, and Ask Mana hands the ayah to the chat.

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const arabicNumber = (n: number) => String(n).replace(/\d/g, d => AR_DIGITS[Number(d)]!);
// The ayah's number in a small gold medallion, as a printed mushaf shows it.
const ayahMarker = (n: number) => html`<span class=${n >= 100 ? "qr-end is-long" : "qr-end"} aria-hidden="true">${arabicNumber(n)}</span>`;
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/['`’-]/g, "").toLocaleLowerCase();
const pad = (n: number) => String(n).padStart(3, "0");
const reciterOf = (id: QuranReciter) => QURAN_RECITERS.find(r => r.id === id) ?? QURAN_RECITERS[0];
// EveryAyah's reciters cover the whole Quran; one of his favourite recordings
// only its own ayahs, served from the cockpit, or on the public site as plain
// files beside the app (2026-12-06).
const audioUrl = (choice: RecitationChoice, surah: number, ayah: number) => typeof choice === "string"
  ? `https://everyayah.com/data/${reciterOf(choice).folder}/${pad(surah)}${pad(ayah)}.mp3`
  : import.meta.env.VITE_DEMO
    ? `${import.meta.env.BASE_URL}quran-recordings/${choice.id}/${pad(surah)}${pad(ayah)}.mp3?v=${choice.version}`
    : `/api/quran/recording/${choice.id}/${pad(surah)}${pad(ayah)}.mp3?v=${choice.version}`;
const rangeOf = (r: QuranRecording) => r.from === r.to ? `${r.surah}:${r.from}` : `${r.surah}:${r.from}–${r.to}`;
// Nor a speech service to hear a recitation with.
const CAN_LISTEN = !import.meta.env.VITE_DEMO;
/** A take stops itself here: plenty for a few words, and 16 KB a second to upload from Malaysia. */
const LISTEN_MAX_MS = 12_000;
// Follow along: once a take lands on its ayah, the mic stays open and every
// few seconds the last few seconds go up, matched only against where he is
// and just after (lib/quran-find.ts follow). The highlight runs 2 to 3 s
// behind his voice: a round trip to the Pro from Malaysia.
const FOLLOW_CLIP_S = 6;
const FOLLOW_EVERY_MS = 3_500;
/** Quiet this long and following stops by itself. */
const FOLLOW_QUIET_MS = 15_000;
/** Clips in a row that don't hold his place before one is found afresh, and the score that holds it. */
const FOLLOW_LOST = 2;
const FOLLOW_SURE = 0.6;
const FOLLOW_MAX_MS = 30 * 60_000;
/** Each browser hides the microphone switch in its own place. */
function micBlockedNote(): string {
  const safari = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);
  return safari
    ? "Safari is blocking the microphone. Open Safari › Settings for This Website, set Microphone to Allow, then tap the mic again."
    : "The browser is blocking the microphone. Click the icon left of the address, set Microphone to Allow, then click the mic again.";
}

interface Ref { s: number; a: number }
interface Recited { ref: Ref; bismillah: boolean; choice: RecitationChoice }
const keyOf = (s: number, a: number) => `${s}:${a}`;
const RECITATION_HISTORY_KEY = "quran.recitationHistory";
function loadRecitationHistory(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECITATION_HISTORY_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}
const before = (x: Ref, y: [number, number]) => x.s < y[0] || (x.s === y[0] && x.a < y[1]);

// Page: one page of the Madani mushaf at a time, its Arabic running on like
// print; tapping an ayah shows its translation, note and actions underneath.
// Ayah: one surah, each ayah with its translation. Kept per device.
type QuranView = "page" | "ayah";
const VIEW_KEY = "quran.view";
// Wide screens can fold the list away to give the page the room; kept per device.
const LIST_KEY = "quran.list";
function loadListHidden(): boolean {
  try { return localStorage.getItem(LIST_KEY) === "hidden"; } catch { return false; }
}
// A surah's right-click menu lists this many of his notes in it; more open the notes column.
const SURAH_MENU_NOTES = 5;
// The page in Arabic, or the whole page in one translation; kept per device.
// The Arabic page's verse panel shows the translation he last picked.
type TextMode = "ar" | QuranTranslationId;
const TEXT_KEY = "quran.text";
const TRANSLATION_KEY = "quran.translation";
const isTranslation = (v: unknown): v is QuranTranslationId => QURAN_TRANSLATIONS.some(t => t.id === v);
function loadTextMode(): TextMode {
  try { const v = localStorage.getItem(TEXT_KEY); return isTranslation(v) ? v : "ar"; } catch { return "ar"; }
}
function loadTranslation(): QuranTranslationId {
  try { const v = localStorage.getItem(TRANSLATION_KEY) ?? localStorage.getItem(TEXT_KEY); return isTranslation(v) ? v : "en"; } catch { return "en"; }
}
function loadView(): QuranView {
  try { return localStorage.getItem(VIEW_KEY) === "ayah" ? "ayah" : "page"; } catch { return "page"; }
}

// Tanzil's text opens each surah's first ayah with the bismillah (except
// Al-Fatiha, where it is ayah 1, and At-Tawba, which has none). It shows as
// the surah's heading, as on tanzil.net; the words themselves are untouched.
const hasBismillahHeading = (surah: number) => surah !== 1 && surah !== 9;

// The script on mushaf pages, kept per device: Mana's (Tanzil's text in the
// Hafs font, its lines following the screen) or the printed mushaf's (the King
// Fahd Complex's QCF fonts, one per page, fifteen lines broken as in print).
const SCRIPT_KEY = "quran.script";
type QuranScript = "uthmani" | "printed";
function loadScript(): QuranScript {
  try { return localStorage.getItem(SCRIPT_KEY) === "printed" ? "printed" : "uthmani"; } catch { return "uthmani"; }
}
// A printed line is about 14.9em wide at most; every line is set this wide, so
// the page keeps one shape. Lines sit this far apart, as in print.
const QCF_LINE_EM = 15.4;
const QCF_LINE_H = 1.65;
/** Al-Fatiha's first ayah as Tanzil has it: the bismillah line of a printed page. */
const BISMILLAH = "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ";
// Each printed page's font loads once per visit; the browser keeps it a year.
const qcfFonts = new Map<number, Promise<void>>();
function qcfFont(page: number, version: string): Promise<void> {
  let loading = qcfFonts.get(page);
  if (!loading) {
    const face = new FontFace(`QCF P${page}`, `url(/api/quran/qcf/${page}.woff2?v=${version})`, { display: "block" });
    loading = face.load().then(f => { document.fonts.add(f); });
    qcfFonts.set(page, loading);
    loading.catch(() => qcfFonts.delete(page));
  }
  return loading;
}

// Tajweed colours, on unless he turns them off; kept per device.
const TAJWEED_KEY = "quran.tajweed";
function loadTajweedOn(): boolean {
  try { return localStorage.getItem(TAJWEED_KEY) !== "off"; } catch { return true; }
}
type TajweedSpan = [start: number, end: number, rule: number];
/** One surah's spans by ayah number. */
type TajweedIndex = Map<number, TajweedSpan[]>;
/** The settings legend: one row per colour (several rules share the grey and the flexible madd). */
const TAJWEED_LEGEND: Array<[rule: string, label: string]> = [
  ["madd_2", "Madd, 2 counts"], ["madd_246", "Madd jaiz, 2 to 6 counts"], ["madd_muttasil", "Madd muttasil, 4 or 5 counts"], ["madd_6", "Madd lazim, 6 counts"],
  ["ghunnah", "Ghunnah"], ["ikhfa", "Ikhfa"], ["ikhfa_shafawi", "Ikhfa shafawi"], ["iqlab", "Iqlab"],
  ["idghaam_ghunnah", "Idghaam with ghunnah"], ["idghaam_no_ghunnah", "Idghaam without ghunnah"], ["idghaam_shafawi", "Idghaam shafawi"],
  ["qalqalah", "Qalqalah"], ["silent", "Not pronounced"],
];
// Cuts text[from, to) into runs by tajweed rule. Where spans overlap, the
// shortest (most specific) one colours the letters.
function tajweedRuns(text: string, spans: readonly TajweedSpan[], from: number, to: number): Array<{ text: string; rule: number | null }> {
  const cuts = new Set([from, to]);
  for (const [a, b] of spans) { if (a > from && a < to) cuts.add(a); if (b > from && b < to) cuts.add(b); }
  const points = [...cuts].sort((x, y) => x - y);
  const runs: Array<{ text: string; rule: number | null }> = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!, b = points[i + 1]!;
    let best: TajweedSpan | null = null;
    for (const sp of spans) if (sp[0] <= a && sp[1] >= b && (!best || sp[1] - sp[0] < best[1] - best[0])) best = sp;
    const rule = best ? best[2] : null, last = runs[runs.length - 1];
    if (last && last.rule === rule) last.text += text.slice(a, b); else runs.push({ text: text.slice(a, b), rule });
  }
  return runs;
}
// The mushaf's fullest pages, as [letters, surah headings, paragraphs]: for
// each count of headings and surahs on a page, the page with the most text
// (pages 552, 77, 575, 591, 596 and 601). Worked out from the Tanzil text and
// page table; a heading is its title and bismillah.
const FULLEST_PAGES: [number, number, number][] = [[1503, 0, 1], [1393, 1, 1], [1211, 1, 2], [1087, 2, 2], [879, 2, 3], [758, 3, 3]];
function splitBismillah(surah: number, ayah: QuranAyah): { heading: string; rest: string } | null {
  if (ayah.n !== 1 || !hasBismillahHeading(surah)) return null;
  const words = ayah.ar.split(" ");
  return words.length > 4 ? { heading: words.slice(0, 4).join(" "), rest: words.slice(4).join(" ") } : null;
}

async function request<T>(url: string, method = "GET", body?: unknown, keepalive = false): Promise<T> {
  const response = await fetch(url, { method, keepalive, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Could not reach Mana. Try again.");
  return data as T;
}

// Resolves once the Hafs font is in (or after 3 seconds, so a font that never
// arrives can't hold the reader back).
function arabicFontReady(): Promise<void> {
  if (!document.fonts?.load) return Promise.resolve();
  const loaded = document.fonts.load('30px "KFGQPC Hafs"', "بسم").then(() => document.fonts.ready).then(() => undefined, () => undefined);
  return Promise.race([loaded, new Promise<void>(resolve => setTimeout(resolve, 3000))]);
}

// Text and layout read this visit open without a round trip; the browser's
// year-long cache of the versioned URLs covers later visits.
const cache = new Map<string, Promise<unknown>>();
function cached<T>(url: string): Promise<T> {
  let pending = cache.get(url) as Promise<T> | undefined;
  if (!pending) {
    pending = request<T>(url);
    cache.set(url, pending);
    pending.catch(() => cache.delete(url));
  }
  return pending;
}

// The recitation outlives the reader: Mana drops the Quran view when he opens
// another tool, and the verses play on. The reader on screen (or the last one,
// while he is elsewhere) follows it.
const recitation: { player?: RecitationPlayer<Recited>; reader?: QuranSection } = {};

// The usage log gets one line per surah listened to, not one per verse: which
// surah, from which verse to which, minutes heard (pauses left out), reciter,
// and whether it reached the surah's last verse. Read on demand by Mana chat
// and the weekly report ("which surahs do I listen to, do I finish them?").
interface Listening { surah: number; ayahs: number; from: number; to: number; verses: number; reciter: string; ms: number; since: number | null }
let listening: Listening | null = null;
function listenClose(): void {
  const l = listening; listening = null;
  if (!l || !l.verses) return;
  const ms = l.ms + (l.since ? Date.now() - l.since : 0);
  logUsage({ app: "quran", action: "listened", item: l.surah, value: Math.round(ms / 1000),
    // Finished: reached the last verse having heard most of the way there (a jump to the end isn't a finish).
    meta: { from: l.from, to: l.to, verses: l.verses, reciter: l.reciter, finished: l.to >= l.ayahs && l.verses >= 0.8 * (l.ayahs - l.from + 1) } });
}
function listenVerse(surah: number, ayah: number, ayahs: number, reciter: string): void {
  if (listening && (listening.surah !== surah || listening.reciter !== reciter)) listenClose();
  if (!listening) {
    listening = { surah, ayahs, from: ayah, to: ayah, verses: 0, reciter, ms: 0, since: Date.now() };
    if (typeof window !== "undefined") window.addEventListener("pagehide", listenClose, { once: true });
  }
  listening.to = ayah; listening.verses++;
  if (listening.since === null) listening.since = Date.now();
}
function listenPaused(paused: boolean): void {
  if (!listening) return;
  if (paused && listening.since) { listening.ms += Date.now() - listening.since; listening.since = null; }
  else if (!paused && !listening.since) listening.since = Date.now();
}

@customElement("quran-section")
export class QuranSection extends TailwindElement {
  @state() private overview: QuranOverview | null = null;
  @state() private layout: QuranLayout | null = null;
  @state() private loading = true;
  @state() private error = "";
  @state() private view: QuranView = loadView();
  /** The page on screen in the page view, the surah in the ayah view. */
  @state() private page = 1;
  @state() private surahNo = 1;
  @state() private texts = new Map<number, QuranSurah>();
  @state() private opening = false;
  /** All his notes, keyed "surah:ayah". */
  @state() private notes = new Map<string, string>();
  @state() private editing: string | null = null;
  @state() private draft = "";
  @state() private query = "";
  @state() private notesOpen = false;
  @state() private noteQuery = "";
  @state() private listHidden = loadListHidden();
  @state() private pageInput = "";
  @state() private noteToast = "";
  private noteToastTimer?: ReturnType<typeof setTimeout>;
  // Phones show the list or the reader; wide screens show both.
  @state() private showList = false;
  @state() private playing: Ref | null = null;
  @state() private paused = false;
  private seekTimer?: ReturnType<typeof setInterval>;
  private seekDrag = new WeakMap<HTMLInputElement, Recited>();

  // The ayah tapped in the page view, shown with its translation below.
  @state() private selected: string | null = null;
  @state() private settingsOpen = false;
  @state() private textMode: TextMode = loadTextMode();
  @state() private translationId: QuranTranslationId = loadTranslation();
  /** Turkish and German, one surah at a time (`tr:2`); English comes with each surah. */
  @state() private translations = new Map<string, string[]>();
  private translationLoading = new Set<string>();
  @state() private langMenu: { left: number; top: number } | null = null;
  @state() private tajweedOn = loadTajweedOn();
  @state() private script: QuranScript = loadScript();
  /** Printed pages whose lines and font are in. */
  @state() private qcf = new Map<number, QuranQcfPage>();
  @state() private qcfFailed = false;
  @state() private tajweed = new Map<number, TajweedIndex>();
  private tajweedRules: string[] = [];
  private tajweedLoading = new Set<number>();
  private tajweedFailed = new Set<number>();
  // One tooltip for every icon button, shown at once on hover.
  @state() private tip: { text: string; left: number; top: number; below: boolean } | null = null;
  private bismillahPlaying = false;
  private get recitation(): RecitationPlayer<Recited> | undefined { return recitation.player; }
  private observer?: IntersectionObserver;
  private visible = new Set<string>();
  private spot: Ref = { s: 1, a: 1 };
  /** The surah his spot is in: the one row the list lights up, even when the
   *  page on screen holds the end of one surah and the start of the next. */
  @state() private hereSurah = 1;
  /** Recite to find: off, listening to him, or waiting for what it heard. */
  @state() private listen: "off" | "listening" | "hearing" | "following" = "off";
  @state() private listenLevel = 0;
  /** A near-tie: the ayahs he picks from, nearest his reading first. */
  @state() private choices: QuranFoundAyah[] | null = null;
  @state() private listenNote = "";
  private recorder: Recorder | null = null;
  /** The last bookmark move or removal, with its previous page for Undo. */
  @state() private bookmarkToast: { text: string; undoTo: number } | null = null;
  @state() private bookmarkSaving = false;
  private bookmarkToastTimer?: ReturnType<typeof setTimeout>;
  private closeBookmarkHistory?: () => void;
  private closeHeaderSearch?: (restoreFocus?: boolean) => void;
  private bookmarkPress?: { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> };
  private suppressBookmarkTap = false;
  private listenTimer?: ReturnType<typeof setTimeout>;
  private noteTimer?: ReturnType<typeof setTimeout>;
  /** The page's text stays hidden until the Arabic font is in, so it never
   *  shows in a stand-in font and then jumps when the real one arrives. */
  @state() private fontReady = false;
  /** What the verse panel shows: the translation or his note, one at a time,
   *  so writing a note never makes the panel taller or scroll. */
  // A verse's right-click menu: where it opens, relative to the Quran's box.
  @state() private menu: { k: string; left: number; top: number; reciters: boolean } | null = null;
  @state() private surahMenu: { s: number; left: number; top: number } | null = null;
  private get current(): Ref { return this.spot; }
  private set current(ref: Ref) { this.spot = ref; this.hereSurah = ref.s; }
  private positionTimer?: ReturnType<typeof setTimeout>;
  private lastSaved = "";
  private jumpTo: string | null = null;
  private scrollReset = false;
  // Only his own scrolling, page turning or listening moves the reading spot.
  // A resize, a rotation, a font arriving or a note opening reflows the text;
  // the ayah he was on stays put instead (`anchor`: it and its distance from the top).
  private userScrollAt = 0;
  private anchor: { key: string; offset: number } | null = null;
  private resizeObserver?: ResizeObserver;

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("keydown", this.onPageKey);
    // The microphone goes off when he leaves the reader for another window, as it does when he leaves the page.
    this.stopFront = watchFront(this, (front) => { if (!front && this.listen !== "off") this.stopListening(); });
    void arabicFontReady().then(() => { this.fontReady = true; });
    void this.load();
    // Back from another tool while the recitation plays: pick it up.
    const now = recitation.player?.active ? recitation.player.now : null;
    if (now) {
      recitation.reader = this;
      this.playing = now.ref; this.playingChoice = now.choice; this.bismillahPlaying = now.bismillah; this.paused = recitation.player!.paused;
    }
  }
  override disconnectedCallback(): void {
    clearInterval(this.seekTimer);
    this.seekTimer = undefined;
    document.removeEventListener("keydown", this.onPageKey);
    this.closeMenu();
    this.closeBookmarkHistory?.();
    this.closeHeaderSearch?.();
    this.cancelBookmarkPress();
    clearTimeout(this.bookmarkToastTimer);
    this.bookmarkToast = null;
    this.observer?.disconnect();
    this.resizeObserver?.disconnect();
    this.stopFront?.();
    this.stopListening();
    clearTimeout(this.noteToastTimer);
    this.noteToast = "";
    if (this.positionTimer) { clearTimeout(this.positionTimer); this.savePosition(true); }
    if (this.editing !== null) {
      const [s, a] = this.editing.split(":"), text = this.draft.trim();
      if (text !== (this.notes.get(this.editing) ?? "")) void request(`/api/quran/notes/${s}/${a}`, "PUT", { notes: text }, true).catch(() => {});
    }
    super.disconnectedCallback();
  }

  private meta(s: number): QuranSurahMeta | undefined { return this.overview?.surahs[s - 1]; }
  /** His reciter in settings. */
  private get reciter(): QuranReciter { return this.overview?.reciter ?? QURAN_RECITERS[0].id; }
  @state() private playingChoice: RecitationChoice | null = null;
  private recitationHistory = loadRecitationHistory();
  private unavailableRecordings = new Set<string>();
  private get recordings(): readonly QuranRecording[] { return this.overview?.recordings ?? []; }
  private preferredRecitation(ref: Ref): RecitationChoice {
    return pickRecitation(ref, this.recitationHistory, this.recordings, this.reciter, this.unavailableRecordings);
  }
  private rememberRecitation(choice: RecitationChoice): void {
    const id = choiceId(choice);
    this.recitationHistory = [id, ...this.recitationHistory.filter(previous => previous !== id)];
    try { localStorage.setItem(RECITATION_HISTORY_KEY, JSON.stringify(this.recitationHistory)); } catch { /* this visit only */ }
  }
  private ayahOf(s: number, a: number): QuranAyah | undefined { return this.texts.get(s)?.ayahs[a - 1]; }

  // ── Layout: pages ────────────────────────────────────────────────────────
  private pageOf(ref: Ref): number {
    const pages = this.layout?.pages;
    if (!pages) return 1;
    let p = 1;
    while (p < 604 && !before(ref, pages[p]!)) p++;
    return p;
  }
  /** The surahs on a page, each with the ayahs it shows there. */
  private segments(p: number): { s: number; from: number; to: number }[] {
    const pages = this.layout?.pages, overview = this.overview;
    if (!pages || !overview) return [];
    const [s0, a0] = pages[p - 1]!, [s1, a1] = pages[p]!;
    const out: { s: number; from: number; to: number }[] = [];
    for (let s = s0; s <= Math.min(s1, 114); s++) {
      const from = s === s0 ? a0 : 1, to = s === s1 ? a1 - 1 : overview.surahs[s - 1]!.ayahs;
      if (to >= from) out.push({ s, from, to });
    }
    return out;
  }
  private async ensureTexts(surahs: number[]): Promise<void> {
    const version = this.overview!.version;
    const missing = surahs.filter(s => !this.texts.has(s));
    if (!missing.length) return;
    const loaded = await Promise.all(missing.map(s => cached<QuranSurah>(`/api/quran/surah/${s}?v=${version}`)));
    const texts = new Map(this.texts);
    loaded.forEach(t => texts.set(t.surah, t));
    this.texts = texts;
  }

  // ── Loading and moving around ────────────────────────────────────────────
  private async load(): Promise<void> {
    this.loading = true; this.error = "";
    try {
      const overview = await request<QuranOverview>("/api/quran");
      const [layout, notes] = await Promise.all([
        cached<QuranLayout>(`/api/quran/layout?v=${overview.version}`),
        request<{ notes: QuranNote[] }>("/api/quran/notes"),
      ]);
      this.overview = overview; this.layout = layout;
      this.notes = new Map(notes.notes.map(n => [keyOf(n.surah, n.ayah), n.notes]));
      const spot = overview.position;
      if (spot) this.lastSaved = keyOf(spot.surah, spot.ayah);
      this.showList = !spot;
      await this.goTo({ s: spot?.surah ?? 1, a: spot?.ayah ?? 1 }, { show: false });
    } catch (e) { this.error = (e as Error).message; }
    finally { this.loading = false; this.updateContext(); }
  }

  /** Opens the page (or surah) holding this ayah and brings it into view. */
  private async goTo(ref: Ref, opts: { show?: boolean; select?: boolean; save?: boolean } = {}): Promise<void> {
    if (!this.overview || !this.layout) return;
    this.commitNote();
    this.opening = true;
    try {
      if (this.view === "page") {
        const p = this.pageOf(ref);
        await this.ensureTexts(this.segments(p).map(seg => seg.s));
        this.page = p;
      } else {
        await this.ensureTexts([ref.s]);
        this.surahNo = ref.s;
      }
      this.current = ref;
      this.jumpTo = keyOf(ref.s, ref.a);
      this.scrollReset = true;
      this.selected = opts.select && this.view === "page" ? keyOf(ref.s, ref.a) : null;
      if (opts.show !== false) this.showList = false;
      if (opts.save) this.scheduleSave();
      this.error = "";
      this.updateContext();
    } catch (e) { this.error = (e as Error).message; }
    finally { this.opening = false; }
  }
  /** Turning the page is reading on: the spot moves to the new page. */
  private turn(p: number): Promise<void> {
    if (!this.layout || p < 1 || p > 604 || p === this.page) return Promise.resolve();
    const [s, a] = this.layout.pages[p - 1]!;
    return this.goTo({ s, a }, { save: true });
  }

  // On a phone the page turns by hand, as in a reading app: a sideways swipe
  // drags the page with the finger and lets it go as in an Arabic book
  // (finger to the right is the next page); a short slow one springs back.
  // Scrolling stays for reading within the page. The page moves by a
  // transform straight on it, never a re-render, so it follows the finger.
  private touch: { x: number; y: number; at: number; axis: "x" | "y" | null } | null = null;
  private phonePage(): boolean { return this.view === "page" && !this.isWide() && !this.settingsOpen; }
  private pageEl(): HTMLElement | null { return this.querySelector<HTMLElement>(".qr-reader-scroll > .qr-page"); }
  private dragPage(x: number): void {
    const el = this.pageEl();
    if (!el) return;
    el.getAnimations().forEach(a => a.cancel());
    el.style.transform = x ? `translateX(${x}px)` : "";
  }
  private settlePage(): void {
    const el = this.pageEl();
    if (!el || !el.style.transform) return;
    const from = el.style.transform;
    el.style.transform = "";
    el.animate([{ transform: from }, { transform: "none" }], { duration: 180, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  // The page leaves the way the finger sent it and the next one comes in
  // from the other side.
  private async slideTurn(to: number, way: 1 | -1): Promise<void> {
    const el = this.pageEl();
    if (!el || !this.layout || to < 1 || to > 604) { this.settlePage(); return; }
    const far = el.clientWidth, from = el.style.transform || "none";
    el.style.transform = "";
    await el.animate([{ transform: from, opacity: 1 }, { transform: `translateX(${way * far}px)`, opacity: 0 }], { duration: 150, easing: "ease-in", fill: "forwards" }).finished.catch(() => {});
    el.style.opacity = "0";
    el.getAnimations().forEach(a => a.cancel());
    await this.turn(to);
    await this.updateComplete;
    await arabicFontReady();
    await new Promise(r => requestAnimationFrame(r));
    const next = this.pageEl() ?? el;
    el.style.opacity = "";
    next.style.opacity = "";
    next.animate([{ transform: `translateX(${-way * far * .35}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 230, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  private onSwipeStart = (e: TouchEvent): void => {
    this.markUserScroll.handleEvent();
    const t = e.touches[0];
    // Near the screen's sides the phone has its own back and app gestures.
    this.touch = t && e.touches.length === 1 && this.phonePage() && t.clientX > 24 && t.clientX < window.innerWidth - 24
      ? { x: t.clientX, y: t.clientY, at: Date.now(), axis: null } : null;
  };
  private onSwipeMove = (e: TouchEvent): void => {
    const touch = this.touch, t = e.touches[0];
    if (!touch || !t || e.touches.length !== 1) return;
    const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
    if (!touch.axis && Math.hypot(dx, dy) > 10) touch.axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? "x" : "y";
    if (touch.axis !== "x") return;
    // The page follows the finger, with resistance where there is no page.
    const blocked = dx > 0 ? this.page >= 604 : this.page <= 1;
    this.dragPage(blocked ? dx / 4 : dx);
  };
  private onSwipeEnd = (e: TouchEvent): void => {
    const touch = this.touch, t = e.changedTouches[0];
    this.touch = null;
    if (!touch || touch.axis !== "x" || !t) return;
    if (e.type === "touchcancel") { this.settlePage(); return; }
    const dx = t.clientX - touch.x, fast = Date.now() - touch.at < 300, next = dx > 0 ? this.page + 1 : this.page - 1;
    if ((Math.abs(dx) > window.innerWidth * .28 || fast && Math.abs(dx) > 40) && next >= 1 && next <= 604) void this.slideTurn(next, dx > 0 ? 1 : -1);
    else this.settlePage();
  };
  // Passive, so the browser never waits on them before scrolling.
  private passive = {
    start: { handleEvent: (e: TouchEvent) => this.onSwipeStart(e), passive: true },
    move: { handleEvent: (e: TouchEvent) => this.onSwipeMove(e), passive: true },
  };
  private onPageKey = (e: KeyboardEvent): void => {
    if (this.view !== "page" || this.showList && !this.isWide() || e.metaKey || e.ctrlKey || e.altKey || !hearsKeys(this)) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable]")) return;
    // As in an Arabic book: left is the next page.
    if (e.key === "ArrowLeft") { e.preventDefault(); this.turn(this.page + 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); this.turn(this.page - 1); }
  };
  // Up and down in the list open the next or previous row (surah or note). From the search box the first press only steps into the list.
  private onListKey = (e: KeyboardEvent): void => {
    if (e.key === "Enter" && !e.isComposing && (e.target as Element).matches(".qr-search input")) {
      const page = this.querySelector<HTMLButtonElement>(".qr-page-result");
      if (page) { e.preventDefault(); page.click(); }
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const rows = [...this.querySelectorAll<HTMLButtonElement>(".qr-page-result, .qr-list .qr-surah-row, .qr-list .qr-note-row")];
    if (!rows.length) return;
    e.preventDefault();
    const at = rows.indexOf(e.target as HTMLButtonElement);
    if (at < 0) { (rows.find(r => r.classList.contains("is-active")) ?? rows[0]!).focus(); return; }
    const next = rows[at + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    next.focus();
    next.click();
  };
  private toggleList(): void {
    this.listHidden = !this.listHidden;
    this.tip = null;
    try { localStorage.setItem(LIST_KEY, this.listHidden ? "hidden" : "shown"); } catch { /* private mode: this visit only */ }
  }
  private isWide(): boolean { return (this.querySelector(".qr-root")?.clientWidth ?? 0) >= 760; }

  // One base text size per screen: the size at which the fullest pages just
  // fill the frame, from 70% up to 150%. A page that still spills over
  // shrinks a little more; a lighter one grows (below). Phones keep their
  // size and scroll.
  private fitPage(): void {
    const frame = this.querySelector<HTMLElement>(".qr-mushaf");
    if (!frame) return;
    const english = frame.querySelector<HTMLElement>(".qr-english-prose");
    if (english) { this.fitEnglishPage(frame, english); return; }
    const text = frame.querySelector<HTMLElement>(".qr-mushaf-text");
    if (!text || !this.fontReady) return;
    frame.style.removeProperty("--qr-fit");
    frame.style.removeProperty("--qr-fatiha");
    // Al-Fatiha's spread lines (below); the paragraph may be reused for the next page.
    for (const p of frame.querySelectorAll<HTMLElement>(".qr-flow")) p.style.removeProperty("line-height");
    if (this.printed) { this.fitPrinted(frame, text); return; }
    if (text.clientWidth < 480) return;
    const style = getComputedStyle(frame);
    const room = parseFloat(style.minHeight) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
    const size = `${text.clientWidth}x${Math.round(room)}`;
    let fit = this.screenFit?.size === size ? this.screenFit.fit : this.measureScreenFit(text, room, size);
    frame.style.setProperty("--qr-fit", fit.toFixed(3));
    for (let i = 0; i < 6 && text.offsetHeight > room + 0.5 && fit > 0.7; i++) {
      fit = Math.max(0.7, fit * room / text.offsetHeight);
      frame.style.setProperty("--qr-fit", fit.toFixed(3));
    }
    // A lighter page grows up to 20% past the screen's size to fill its
    // frame, so a big screen shows no empty foot; turning pages, the size
    // shifts too little to notice.
    const top = Math.min(1.5, fit * 1.2);
    while (fit < top && text.offsetHeight < room * 0.97) {
      const next = Math.min(top, fit + 0.01);
      frame.style.setProperty("--qr-fit", next.toFixed(3));
      if (text.offsetHeight > room) { frame.style.setProperty("--qr-fit", fit.toFixed(3)); break; }
      fit = next;
    }
    // The mushaf's first two pages (Al-Fatiha and Al-Baqarah's opening) fill
    // their page, as in print: the block grows until the page is full or the
    // block would be wider than the page, at most 60% larger.
    const fatiha = text.querySelector<HTMLElement>(".qr-flow.is-opening");
    if (fatiha) {
      let grow = 1;
      const fits = () => text.offsetHeight <= room && fatiha.offsetWidth >= parseFloat(getComputedStyle(fatiha).fontSize) * 10.5 - 1;
      while (grow < 1.6) {
        const next = Math.min(1.6, grow + 0.02);
        frame.style.setProperty("--qr-fatiha", next.toFixed(2));
        if (!fits()) { frame.style.setProperty("--qr-fatiha", grow.toFixed(2)); break; }
        grow = next;
      }
      // A tall page the block can't fill by size gets its lines spread out
      // instead, up to half again as far apart.
      const lineH = parseFloat(getComputedStyle(fatiha).lineHeight), lines = Math.round(fatiha.offsetHeight / lineH);
      const spare = room * 0.97 - text.offsetHeight;
      if (spare > 0 && lines > 0) fatiha.style.lineHeight = `${Math.min(lineH * 1.5, lineH + spare / lines)}px`;
    }
  }

  private fitEnglishPage(frame: HTMLElement, text: HTMLElement): void {
    const page = frame.parentElement, scroller = page?.parentElement;
    if (!page || !scroller?.clientHeight) return;
    // The page also contains its padding and, on phones, the page controls.
    const room = scroller.clientHeight - (page.offsetHeight - frame.offsetHeight) - (frame.offsetHeight - frame.clientHeight);
    text.style.removeProperty("--qr-english-size");
    const preferred = parseFloat(getComputedStyle(text).fontSize);
    // Long translations can scroll when the available space calls for smaller text.
    for (let size = preferred - 0.5; text.offsetHeight > room && size >= 15; size -= 0.5) {
      text.style.setProperty("--qr-english-size", `${size}px`);
    }
  }
  private screenFit: { size: string; fit: number } | null = null;
  // A printed page is set as large as the frame allows: fifteen lines of one
  // width, by the reader's height on a wide screen and by its width on a
  // phone (which scrolls). The frame then hugs the text, like a page.
  private fitPrinted(frame: HTMLElement, text: HTMLElement): void {
    const page = frame.parentElement!, ps = getComputedStyle(page), fs = getComputedStyle(frame), ts = getComputedStyle(text);
    const sum = (st: CSSStyleDeclaration, ...k: string[]) => k.reduce((n, key) => n + (parseFloat(st.getPropertyValue(key)) || 0), 0);
    const width = page.clientWidth - sum(ps, "padding-left", "padding-right") - sum(fs, "border-left-width", "border-right-width");
    const room = parseFloat(fs.minHeight) - sum(fs, "border-top-width", "border-bottom-width");
    // The text's padding is in em, so it counts as part of the line width and height.
    const padX = sum(ts, "padding-left", "padding-right") / (parseFloat(ts.fontSize) || 1), padY = sum(ts, "padding-top", "padding-bottom") / (parseFloat(ts.fontSize) || 1);
    const byWidth = width / (QCF_LINE_EM + padX);
    const size = width < 480 ? byWidth : Math.min(byWidth, room / (15 * QCF_LINE_H + padY));
    frame.style.setProperty("--qcf-size", `${Math.floor(size * 10) / 10}px`);
  }
  // Reads how many lines a letter takes on the page in view (at full size),
  // then finds the largest size at which each of the mushaf's fullest pages
  // would fit. Kept per screen size, so every page shares it.
  private measureScreenFit(text: HTMLElement, room: number, size: string): number {
    const flows = [...text.querySelectorAll<HTMLElement>(".qr-flow")];
    const lineH = flows[0] ? parseFloat(getComputedStyle(flows[0]).lineHeight) : 0;
    let lines = 0, chars = 0;
    for (const flow of flows) {
      lines += flow.offsetHeight / lineH - 0.5;
      for (const span of flow.querySelectorAll<HTMLElement>("[data-key]")) {
        const [s, a] = span.dataset.key!.split(":").map(Number);
        chars += this.texts.get(s!)?.ayahs[a! - 1]?.ar.length ?? 0;
      }
    }
    if (!lineH || chars < 200) return 1;
    const padding = getComputedStyle(text), pad = parseFloat(padding.paddingTop) + parseFloat(padding.paddingBottom), perChar = lines / chars;
    // A surah heading (title and bismillah) measured at full size and at 70%.
    const probe = document.createElement("div");
    probe.style.cssText = "display: flow-root; position: absolute; visibility: hidden; inset: 0 0 auto";
    probe.innerHTML = '<header class="qr-surah-head"><p lang="ar" dir="rtl">سورة</p></header><p class="qr-bismillah" lang="ar" dir="rtl">بِسْمِ</p>';
    text.append(probe);
    const head1 = probe.offsetHeight;
    text.parentElement!.style.setProperty("--qr-fit", "0.7");
    const head07 = probe.offsetHeight;
    text.parentElement!.style.removeProperty("--qr-fit");
    probe.remove();
    const head = (f: number) => head07 + (head1 - head07) * (f - 0.7) / 0.3;
    const needs = (f: number) => FULLEST_PAGES.every(([c, heads, paras]) =>
      pad + (c * perChar * f + paras * 0.5) * lineH * f * Math.min(1, 1 - (1 - f) * 1.2 / 2.15) + heads * head(f) <= room * 0.98);
    let fit = 1.5;
    while (fit > 0.7 && !needs(fit)) fit -= 0.01;
    fit = Math.max(0.7, fit);
    // A page with little text (the first two) reads too few lines to trust.
    if (chars >= 600) this.screenFit = { size, fit };
    return fit;
  }

  override updated(changed: Map<PropertyKey, unknown>): void {
    this.refreshSeek();
    if (this.playing && this.isConnected) {
      this.seekTimer ??= setInterval(() => this.refreshSeek(), 100);
    } else {
      clearInterval(this.seekTimer);
      this.seekTimer = undefined;
    }
    this.loadTajweed();
    this.loadTranslations();
    if (this.view === "page" && this.printed) this.loadQcf();
    if (this.view === "page" && (changed.has("page") || changed.has("view") || changed.has("texts") || changed.has("fontReady") || changed.has("textMode") || changed.has("qcf") || changed.has("script"))) this.fitPage();
    if (!(changed.has("page") || changed.has("surahNo") || changed.has("view") || changed.has("texts") || changed.has("textMode") || changed.has("qcf") || changed.has("script")) || !this.scrollReset) return;
    const scroller = this.querySelector<HTMLElement>(".qr-reader-scroll");
    if (!scroller || !this.querySelector(".qr-page [data-key]")) return;
    this.keepAnchor(scroller);
    this.scrollReset = false;
    this.observer?.disconnect();
    const jump = this.jumpTo;
    this.jumpTo = null;
    scroller.scrollTop = 0;
    // The Arabic font changes every line's height when it arrives, so the jump
    // to the ayah waits for it; until then nothing records the spot.
    void arabicFontReady().then(() => {
      this.fitPage();
      const target = jump ? this.querySelector<HTMLElement>(`.qr-page [data-key="${jump}"]`) : null;
      const first = this.querySelector<HTMLElement>(".qr-page [data-key]");
      if (target && target !== first) scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
      // Hold the verse where it landed (a turned page stays at its top, frame
      // and heading in view), not flush with the reader's top edge.
      const held = target ?? first;
      this.anchor = jump && held ? { key: held.dataset.key!, offset: held.getBoundingClientRect().top - scroller.getBoundingClientRect().top } : null;
      this.watchAyahs(scroller);
    });
  }

  private get scrolledByHim(): boolean { return Date.now() - this.userScrollAt < 1200; }
  private markUserScroll = { handleEvent: (): void => { this.userScrollAt = Date.now(); }, passive: true };
  private onReaderScroll = (e: Event): void => {
    if (this.tip) this.tip = null;
    if (!this.scrolledByHim) return;
    // Momentum carries on after the wheel or finger stops; it is still his.
    this.userScrollAt = Date.now();
    this.reanchor(e.currentTarget as HTMLElement);
  };
  private reanchor(scroller: HTMLElement): void {
    const k = keyOf(this.current.s, this.current.a);
    const el = this.querySelector<HTMLElement>(`.qr-page [data-key="${k}"]`);
    if (el) this.anchor = { key: k, offset: el.getBoundingClientRect().top - scroller.getBoundingClientRect().top };
  }
  private keepAnchor(scroller: HTMLElement): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(entries => {
      if (entries.some(entry => entry.target === scroller)) this.fitPage();
      if (this.scrolledByHim || !this.anchor) return;
      const el = this.querySelector<HTMLElement>(`.qr-page [data-key="${this.anchor.key}"]`);
      if (!el) return;
      const drift = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - this.anchor.offset;
      if (Math.abs(drift) > 1) scroller.scrollTop += drift;
    });
    this.resizeObserver.observe(scroller);
    const page = scroller.querySelector(".qr-page");
    if (page) this.resizeObserver.observe(page);
  }

  // The topmost ayah in the upper part of the reader is where he is; it saves
  // a moment after he stops scrolling, so reopening lands there.
  private watchAyahs(scroller: HTMLElement): void {
    this.observer?.disconnect();
    this.visible.clear();
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const k = (entry.target as HTMLElement).dataset.key!;
        if (entry.isIntersecting) this.visible.add(k); else this.visible.delete(k);
      }
      if (!this.visible.size || !this.scrolledByHim) return;
      const top = [...this.visible].map(k => k.split(":").map(Number) as [number, number]).sort((x, y) => x[0] - y[0] || x[1] - y[1])[0]!;
      if (top[0] === this.current.s && top[1] === this.current.a) return;
      this.current = { s: top[0], a: top[1] };
      this.updateContext();
      this.scheduleSave();
    }, { root: scroller, rootMargin: "-12px 0px -55% 0px" });
    this.querySelectorAll<HTMLElement>(".qr-page [data-key]").forEach(el => this.observer!.observe(el));
  }

  private scheduleSave(): void {
    if (this.positionTimer) clearTimeout(this.positionTimer);
    this.positionTimer = setTimeout(() => this.savePosition(), 1500);
  }
  private savePosition(keepalive = false): void {
    this.positionTimer = undefined;
    if (!this.overview) return;
    const { s, a } = this.current, k = keyOf(s, a);
    if (k === this.lastSaved) return;
    this.lastSaved = k;
    this.overview = { ...this.overview, position: { surah: s, ayah: a } };
    void request("/api/quran/reader", "PATCH", { surah: s, ayah: a }, keepalive).catch(() => { this.lastSaved = ""; });
  }

  private updateContext(): void {
    const meta = this.meta(this.current.s);
    const where = this.view === "page" ? `page ${this.page} of the mushaf, ` : "";
    manaStore.getState().setViewContext({
      tool: "quran",
      summary: meta ? `Quran: reading ${where}${meta.name} (${meta.english}), around ayah ${this.current.s}:${this.current.a}` : "Quran: list of surahs",
    });
  }

  // ── Layout switch, the tapped ayah, the settings menu and tooltips ──────
  private setView(view: QuranView): void {
    if (view === this.view) return;
    this.commitNote();
    this.selected = null;
    this.view = view;
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* private mode: this visit only */ }
    // The other layout opens on the ayah he was reading.
    void this.goTo(this.current, { show: false });
  }
  private toggleNotes(): void {
    this.commitNote();
    this.notesOpen = !this.notesOpen;
    this.noteQuery = "";
    this.tip = null;
  }
  private select(k: string): void {
    this.notesOpen = false;
    if (this.editing !== null && this.editing !== k) this.commitNote();
    this.selected = this.selected === k ? null : k;
    if (this.selected === null) return;
    // The panel takes room from the bottom; keep the tapped ayah in sight.
    void this.updateComplete.then(() => {
      const scroller = this.querySelector<HTMLElement>(".qr-reader-scroll");
      this.querySelector(`.qr-page [data-key="${k}"]`)?.scrollIntoView({ block: "nearest" });
      if (scroller) this.reanchor(scroller);
    });
  }
  /** Mushaf pages in the printed script: only in Arabic, and only where its data is built. */
  private get printed(): boolean {
    return this.script === "printed" && this.textMode === "ar" && !!this.overview?.qcf && !this.qcfFailed;
  }
  private setScript(script: QuranScript): void {
    this.script = script;
    this.scrollReset = true;
    try { localStorage.setItem(SCRIPT_KEY, script); } catch { /* private mode: this visit only */ }
  }
  // The page in view first, then the pages either side, so a turn opens at once.
  private qcfWanted = 0;
  private loadQcf(): void {
    const p = this.page;
    if (this.qcfWanted === p) return;
    this.qcfWanted = p;
    void this.ensureQcf(p).then(() => {
      for (const q of [p + 1, p - 1]) if (q >= 1 && q <= 604) void this.ensureQcf(q).catch(() => undefined);
    }, () => { if (this.qcfWanted === p) this.qcfFailed = true; });
  }
  private async ensureQcf(p: number): Promise<void> {
    const version = this.overview?.qcf;
    if (!version || this.qcf.has(p)) return;
    const [data] = await Promise.all([cached<QuranQcfPage>(`/api/quran/qcf/${p}?v=${version}`), qcfFont(p, version)]);
    this.qcf = new Map(this.qcf).set(p, data);
  }

  private setTajweed(on: boolean): void {
    this.tajweedOn = on;
    try { localStorage.setItem(TAJWEED_KEY, on ? "on" : "off"); } catch { /* private mode: this visit only */ }
  }
  // Fetches the tajweed of the surahs on screen (and Al-Fatiha's, whose first
  // verse colours every bismillah heading) once each, in the background.
  private loadTajweed(): void {
    if (!this.tajweedOn || !this.overview) return;
    const want = new Set(this.view === "page" ? this.segments(this.page).map(seg => seg.s) : [this.surahNo]);
    if ([...want].some(hasBismillahHeading)) want.add(1);
    for (const surah of want) {
      if (this.tajweed.has(surah) || this.tajweedLoading.has(surah) || this.tajweedFailed.has(surah)) continue;
      this.tajweedLoading.add(surah);
      void cached<QuranTajweed>(`/api/quran/tajweed/${surah}?v=${this.overview.version}`).then(data => {
        const index: TajweedIndex = new Map();
        for (const [a, start, end, rule] of data.spans) {
          const list = index.get(a);
          if (list) list.push([start, end, rule]); else index.set(a, [[start, end, rule]]);
        }
        this.tajweedRules = data.rules;
        this.tajweed = new Map(this.tajweed).set(surah, index);
      }).catch(() => { this.tajweedFailed.add(surah); }).finally(() => { this.tajweedLoading.delete(surah); });
    }
  }
  // An ayah's Arabic from offset `from`, in tajweed colours when they're on.
  private arabic(s: number, ayah: QuranAyah, from = 0) {
    const spans = this.tajweedOn ? this.tajweed.get(s)?.get(ayah.n) : undefined;
    return spans ? this.paint(ayah.ar, spans, from) : ayah.ar.slice(from);
  }
  private paint(text: string, spans: readonly TajweedSpan[], from = 0) {
    return tajweedRuns(text, spans, from, text.length).map(run => run.rule === null ? run.text
      : html`<span class="tj tj-${this.tajweedRules[run.rule] ?? ""}">${run.text}</span>`);
  }
  // The bismillah heading takes Al-Fatiha's first verse's colours; At-Tin and
  // Al-Qadr's carry a shadda after the ba, one letter more.
  private bismillah(heading: string) {
    const spans = this.tajweedOn ? this.tajweed.get(1)?.get(1) : undefined;
    if (!spans) return heading;
    const shift = heading.charAt(1) === "\u0651" ? 1 : 0;
    return this.paint(heading, shift ? spans.map(([a, b, r]): TajweedSpan => [a >= 1 ? a + 1 : a, b >= 1 ? b + 1 : b, r]) : spans);
  }
  // Fetches the picked translation of the surahs on screen, and of the
  // selected verse's, once each, in the background.
  private loadTranslations(): void {
    const id = this.translationId;
    if (!this.overview) return;
    // Al-Fatiha's first verse is the translator's own bismillah, shown under
    // the Arabic one; English verses otherwise come with each surah.
    const want = new Set<number>(this.textMode === "ar" ? [] : [1]);
    if (id !== "en") {
      for (const seg of this.view === "page" ? this.segments(this.page) : [{ s: this.surahNo }]) want.add(seg.s);
      if (this.selected) want.add(Number(this.selected.split(":")[0]));
    }
    for (const surah of want) {
      const key = `${id}:${surah}`;
      if (this.translations.has(key) || this.translationLoading.has(key)) continue;
      this.translationLoading.add(key);
      void cached<QuranTranslation>(`/api/quran/translation/${id}/${surah}?v=${this.overview.version}`).then(data => {
        this.translations = new Map(this.translations).set(key, data.texts);
      }).catch(() => { this.error = "Could not load the translation. Pick it again to retry."; })
        .finally(() => { this.translationLoading.delete(key); });
    }
  }
  /** An ayah in the picked translation; empty while it loads. */
  private meaning(s: number, ayah: QuranAyah): string {
    return this.translationId === "en" ? ayah.en : this.translations.get(`${this.translationId}:${s}`)?.[ayah.n - 1] ?? "";
  }
  /** Diyanet translates some runs of verses as one sentence and repeats it on
   *  each; the run an ayah belongs to, so it shows once. */
  private meaningRun(s: number, n: number): { from: number; to: number } {
    const texts = this.translationId === "en" ? null : this.translations.get(`${this.translationId}:${s}`);
    if (!texts) return { from: n, to: n };
    let from = n, to = n;
    while (from > 1 && texts[from - 2] === texts[n - 1]) from--;
    while (to < texts.length && texts[to] === texts[n - 1]) to++;
    return { from, to };
  }
  private translationMeta() { return QURAN_TRANSLATIONS.find(t => t.id === this.translationId)!; }
  private openLangMenu(e: MouseEvent): void {
    const root = this.querySelector<HTMLElement>(".qr-root");
    if (!root) return;
    e.stopPropagation();
    const wasOpen = this.langMenu !== null;
    this.closeMenu();
    if (wasOpen) return;
    this.tip = null;
    const box = root.getBoundingClientRect(), target = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const w = 260, h = 4 * 44 + 12;
    let left = target.left - box.left, top = target.bottom - box.top + 4;
    if (left + w > box.width - 8) left = Math.max(8, box.width - 8 - w);
    if (top + h > box.height - 8) top = Math.max(8, target.top - box.top - 4 - h);
    this.langMenu = { left, top };
    document.addEventListener("pointerdown", this.closeMenuOutside, true);
    document.addEventListener("keydown", this.closeMenuOnKey, true);
    window.addEventListener("blur", this.closeMenu);
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(".qr-lang-menu [aria-checked=true]")?.focus({ preventScroll: true }));
  }
  private langMenuView() {
    const m = this.langMenu;
    if (!m) return nothing;
    const item = (mode: TextMode, badge: unknown, label: string, detail: string) => html`<button role="menuitemradio" aria-checked=${this.textMode === mode ? "true" : "false"}
      @click=${() => { this.closeMenu(); this.setTextMode(mode); }}><span class="qr-lang-badge">${badge}</span>
      <span class="qr-lang-name"><span>${label}</span><span class="qr-lang-detail">${detail}</span></span>
      <sc-icon name="lucide-check" class=${this.textMode === mode ? "" : "qr-unchecked"}></sc-icon></button>`;
    return html`<div class="qr-menu qr-lang-menu" role="menu" aria-label="Text language" style=${styleMap({ left: `${m.left}px`, top: `${m.top}px` })}>
      ${item("ar", html`<span lang="ar">ع</span>`, "Arabic", "Quran text")}
      ${QURAN_TRANSLATIONS.map(t => item(t.id, t.label, t.language, t.name))}
    </div>`;
  }
  private setTextMode(mode: TextMode): void {
    if (mode !== "ar" && mode !== this.translationId) {
      this.translationId = mode;
      try { localStorage.setItem(TRANSLATION_KEY, mode); } catch { /* private mode: this visit only */ }
    }
    if (mode === this.textMode) return;
    this.commitNote();
    // Keep the ayah when the other language lays out the same page differently.
    this.selected = null;
    this.jumpTo = keyOf(this.current.s, this.current.a);
    this.scrollReset = true;
    this.textMode = mode;
    try { localStorage.setItem(TEXT_KEY, mode); } catch { /* private mode: this visit only */ }
  }
  /** Moving or removing the bookmark offers Undo for 5 seconds. */
  private async setBookmark(page: number | null, undoable = true): Promise<boolean> {
    if (!this.overview || this.bookmarkSaving) return false;
    const before = this.overview.pinnedPage;
    if (before === page) return true;
    this.bookmarkSaving = true;
    this.overview = { ...this.overview, pinnedPage: page };
    try {
      const saved = await request<QuranBookmarkState>("/api/quran/pin", "PUT", { page });
      if (this.overview) this.overview = { ...this.overview, ...saved };
      if (this.isConnected && undoable && before !== null) this.showBookmarkToast(page === null ? `Bookmark removed from page ${before}` : `Bookmark moved to page ${page}`, before);
      else {
        clearTimeout(this.bookmarkToastTimer);
        this.bookmarkToast = null;
      }
      return true;
    } catch (e) {
      if (this.overview) this.overview = { ...this.overview, pinnedPage: before };
      this.error = (e as Error).message;
      return false;
    } finally {
      this.bookmarkSaving = false;
    }
  }
  private showBookmarkToast(text: string, undoTo: number): void {
    clearTimeout(this.bookmarkToastTimer);
    this.bookmarkToast = { text, undoTo };
    this.bookmarkToastTimer = setTimeout(() => { this.bookmarkToast = null; }, 5000);
  }
  private bookmarkToastView() {
    const t = this.bookmarkToast;
    if (!t) return nothing;
    return html`<div class="qr-toast" role="status"><span>${t.text}</span>
      <button type="button" aria-disabled=${this.bookmarkSaving} @click=${() => void this.setBookmark(t.undoTo, false)}>Undo</button></div>`;
  }

  private beginBookmarkPress(event: PointerEvent): void {
    if (!event.isPrimary) return;
    this.suppressBookmarkTap = false;
    if (event.pointerType !== "touch" || this.bookmarkSaving) return;
    const anchor = event.currentTarget as HTMLButtonElement;
    const timer = setTimeout(() => {
      this.bookmarkPress = undefined;
      this.suppressBookmarkTap = true;
      this.showBookmarkHistory(anchor);
    }, 500);
    this.bookmarkPress = { id: event.pointerId, x: event.clientX, y: event.clientY, timer };
  }

  private cancelBookmarkPress(event?: PointerEvent): void {
    const press = this.bookmarkPress;
    if (!press || (event && event.pointerId !== press.id)) return;
    clearTimeout(press.timer);
    this.bookmarkPress = undefined;
  }

  private showBookmarkHistory(anchor: HTMLButtonElement): void {
    if (!this.overview || this.bookmarkSaving || this.closeBookmarkHistory || !anchor.isConnected) return;
    this.tip = null;
    this.closeBookmarkHistory = openBookmarkHistory(anchor, this.overview,
      async page => { if (await this.setBookmark(page) && this.isConnected) this.goToPage(page); },
      () => { this.closeBookmarkHistory = undefined; });
  }

  private goToPage(p: number): void {
    const start = this.layout?.pages[p - 1];
    if (start) void this.goTo({ s: start[0], a: start[1] }, { save: true });
  }
  // ── Right-click on a verse ───────────────────────────────────────────────
  // Play, note, bookmark, ask and copy without hunting for the buttons. The verse
  // gets selected, so its translation shows beside it while the menu is open.
  private openMenu(e: MouseEvent, k: string, reciters = false): void {
    const root = this.querySelector<HTMLElement>(".qr-root");
    if (!root) return;
    e.preventDefault();
    e.stopPropagation();
    this.closeMenu();
    if (this.editing !== null && this.editing !== k) this.commitNote();
    this.selected = k;
    this.tip = null;
    const box = root.getBoundingClientRect(), w = reciters ? 270 : 220, h = reciters ? Math.min(300, box.height - 16) : 6 * 36 + 12;
    const target = (e.currentTarget as HTMLElement).getBoundingClientRect();
    let left = (e.clientX || target.left) - box.left, top = (e.clientY || target.bottom) - box.top;
    if (left + w > box.width - 8) left = Math.max(8, left - w);
    if (top + h > box.height - 8) top = Math.max(8, top - h);
    this.menu = { k, left, top, reciters };
    document.addEventListener("pointerdown", this.closeMenuOutside, true);
    document.addEventListener("keydown", this.closeMenuOnKey, true);
    window.addEventListener("blur", this.closeMenu);
    this.querySelector(".qr-reader-scroll")?.addEventListener("scroll", this.closeMenu, { once: true });
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(".qr-menu button")?.focus({ preventScroll: true }));
  }
  // Right-click on a surah in the list: play, ask Mana about it, and
  // his notes in it, a tap from the verse.
  private openSurahMenu(e: MouseEvent, s: number): void {
    const root = this.querySelector<HTMLElement>(".qr-root");
    if (!root) return;
    e.preventDefault();
    this.closeMenu();
    this.tip = null;
    const notes = Math.min(this.surahNotes(s).length, SURAH_MENU_NOTES);
    const box = root.getBoundingClientRect(), w = 280, h = 2 * 36 + 12 + (notes ? 30 + notes * 44 + (this.surahNotes(s).length > notes ? 36 : 0) : 0);
    let left = e.clientX - box.left, top = e.clientY - box.top;
    if (left + w > box.width - 8) left = Math.max(8, left - w);
    if (top + h > box.height - 8) top = Math.max(8, box.height - 8 - h);
    this.surahMenu = { s, left, top };
    document.addEventListener("pointerdown", this.closeMenuOutside, true);
    document.addEventListener("keydown", this.closeMenuOnKey, true);
    window.addEventListener("blur", this.closeMenu);
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(".qr-menu button")?.focus());
  }
  private surahNotes(s: number) {
    return [...this.notes].map(([k, text]) => ({ k, a: Number(k.split(":")[1]), text })).filter(n => n.k.startsWith(`${s}:`)).sort((x, y) => x.a - y.a);
  }
  private askSurah(s: number): void {
    const meta = this.meta(s);
    if (!meta) return;
    document.dispatchEvent(new CustomEvent("mana-reveal-chat"));
    const detail = { topic: `quran:${s}`, from: `the Quran, surah ${meta.name} (${s})`, text: `Surah ${meta.name} (${meta.arabic}), "${meta.english}": ${meta.ayahs} verses, ${meta.type}.` };
    requestAnimationFrame(() => document.dispatchEvent(new CustomEvent("mana-chat-quote", { detail })));
  }
  private surahMenuView() {
    const m = this.surahMenu, meta = m ? this.meta(m.s) : undefined;
    if (!m || !meta) return nothing;
    const s = m.s, notes = this.surahNotes(s), shown = notes.slice(0, SURAH_MENU_NOTES);
    const item = (icon: string, label: string, run: () => void) => html`<button role="menuitem" @click=${() => { this.closeMenu(); run(); }}><sc-icon name=${icon}></sc-icon><span>${label}</span></button>`;
    return html`<div class="qr-menu qr-surah-menu" role="menu" aria-label=${`Surah ${meta.name}`} style=${styleMap({ left: `${m.left}px`, top: `${m.top}px` })}>
      ${item("lucide-play", "Play this surah", () => this.play({ s, a: 1 }))}
      ${item("lucide-message-circle", "Ask about this surah", () => this.askSurah(s))}
      ${shown.length ? html`<div class="qr-menu-label" role="presentation">Your notes</div>
        ${shown.map(n => html`<button role="menuitem" class="qr-menu-note" @click=${() => { this.closeMenu(); this.notesOpen = false; void this.goTo({ s, a: n.a }, { select: true }); }}>
          <span class="qr-menu-note-ref">${n.k}</span><span class="qr-menu-note-text">${n.text}</span></button>`)}
        ${notes.length > shown.length ? item("lucide-file-text", `All ${notes.length} notes`, () => { this.notesOpen = true; this.noteQuery = meta.name; }) : nothing}` : nothing}
    </div>`;
  }
  private closeMenu = (): void => {
    this.menu = null;
    this.surahMenu = null;
    this.langMenu = null;
    document.removeEventListener("pointerdown", this.closeMenuOutside, true);
    document.removeEventListener("keydown", this.closeMenuOnKey, true);
    window.removeEventListener("blur", this.closeMenu);
    this.querySelector(".qr-reader-scroll")?.removeEventListener("scroll", this.closeMenu);
  };
  private closeMenuOutside = (e: PointerEvent): void => {
    const target = e.target as Element;
    // The language button toggles its own menu on click.
    if (!target.closest?.(".qr-menu") && !(this.langMenu && target.closest?.(".qr-lang"))) this.closeMenu();
  };
  private closeMenuOnKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.stopPropagation(); this.closeMenu(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...this.querySelectorAll<HTMLElement>(".qr-menu button")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };
  private verseMenu() {
    const m = this.menu;
    if (!m) return nothing;
    const [s, a] = m.k.split(":").map(Number) as [number, number];
    const ref = { s, a };
    if (m.reciters) return this.reciterMenu(ref, m);
    const ayah = this.ayahOf(s, a), page = this.pageOf({ s, a }), pinned = this.overview?.pinnedPage === page;
    const hasNote = this.notes.has(m.k);
    const item = (icon: string, label: string, run: () => void) => html`<button role="menuitem" @click=${() => { this.closeMenu(); run(); }}><sc-icon name=${icon}></sc-icon><span>${label}</span></button>`;
    return html`<div class="qr-menu" role="menu" aria-label=${`Verse ${m.k}`} style=${styleMap({ left: `${m.left}px`, top: `${m.top}px` })}>
      ${item("lucide-play", "Play from here", () => this.play(ref))}
      <button role="menuitem" @click=${() => {
        const root = this.querySelector<HTMLElement>(".qr-root")!;
        this.menu = { ...m, reciters: true, left: Math.min(m.left, Math.max(8, root.clientWidth - 278)), top: Math.min(m.top, Math.max(8, root.clientHeight - 308)) };
        void this.updateComplete.then(() => this.querySelector<HTMLElement>(".qr-reciter-menu button")?.focus({ preventScroll: true }));
      }}><sc-icon name="lucide-headphones"></sc-icon><span>Play with reciter…</span></button>
      ${item(hasNote ? "lucide-pencil" : "lucide-file-text", hasNote ? "Edit note" : "Add note", () => {
        this.selected = m.k;
        this.startNote(m.k);
      })}
      ${item("qr-bookmark", pinned ? "Remove bookmark" : "Bookmark this page", () => void this.setBookmark(pinned ? null : page))}
      ${ayah ? item("lucide-message-circle", "Ask Mana", () => this.ask(s, ayah)) : nothing}
      ${ayah ? item("lucide-copy", "Copy verse", () => {
        const text = `${splitBismillah(s, ayah)?.rest ?? ayah.ar}\n${this.meaning(s, ayah) || ayah.en}\n(${this.meta(s)?.name ?? ""} ${m.k})`;
        void navigator.clipboard?.writeText(text);
      }) : nothing}
    </div>`;
  }
  private reciterMenu(ref: Ref, { left, top }: { left: number; top: number }) {
    const active = this.playingChoice && this.playing?.s === ref.s && this.playing.a === ref.a
      ? this.playingChoice : this.preferredRecitation(ref);
    const recordings = this.recordings.filter(recording => covers(recording, ref));
    const option = (choice: RecitationChoice, label: string, range?: string) => {
      const checked = choiceId(choice) === choiceId(active);
      return html`<button role="menuitemradio" aria-checked=${checked} @click=${() => {
        this.closeMenu();
        this.notesOpen = false;
        this.rememberRecitation(choice);
        this.play(ref, true, choice);
      }}><sc-icon name=${checked ? "lucide-check" : "lucide-play"}></sc-icon><span>${label}</span>${range ? html`<small>${range}</small>` : nothing}</button>`;
    };
    return html`<div class="qr-menu qr-reciter-menu" role="menu" aria-label=${`Reciters for ${ref.s}:${ref.a}`} style=${styleMap({ left: `${left}px`, top: `${top}px` })}>
      ${recordings.length ? html`<div class="qr-menu-label" role="presentation">Favourite recordings</div>
        ${recordings.map(recording => option(recording, recording.reciter, rangeOf(recording)))}` : nothing}
      <div class="qr-menu-label" role="presentation">Full Quran</div>
      ${QURAN_RECITERS.map(reciter => option(reciter.id, reciter.name))}
    </div>`;
  }
  private showTip(el: HTMLElement): void {
    const root = this.querySelector<HTMLElement>(".qr-root");
    if (!root || !el.dataset.tip) return;
    const r = el.getBoundingClientRect(), box = root.getBoundingClientRect();
    const below = r.top - box.top < 48;
    this.tip = {
      text: el.dataset.tip,
      left: Math.min(Math.max(r.left - box.left + r.width / 2, 64), box.width - 64),
      top: below ? r.bottom - box.top + 10 : r.top - box.top - 10,
      below,
    };
  }
  private onTipOver = (e: PointerEvent): void => {
    if (e.pointerType !== "mouse") return;
    const el = (e.target as Element).closest<HTMLElement>("[data-tip]");
    if (el) this.showTip(el); else if (this.tip) this.tip = null;
  };
  private onTipOut = (e: PointerEvent): void => {
    const from = (e.target as Element).closest("[data-tip]");
    if (from && !from.contains(e.relatedTarget as Node)) this.tip = null;
  };
  private onTipFocus = (e: FocusEvent): void => {
    const el = (e.target as Element).closest<HTMLElement>("[data-tip]");
    if (el?.matches(":focus-visible")) this.showTip(el);
  };

  // ── Notes ────────────────────────────────────────────────────────────────
  private startNote(k: string): void {
    this.commitNote();
    this.editing = k;
    this.draft = this.notes.get(k) ?? "";
    void this.updateComplete.then(() => {
      const input = this.querySelector<HTMLTextAreaElement>(".qr-note-editor");
      if (!input) return;
      this.grow(input);
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }
  private grow(input: HTMLTextAreaElement): void {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  }
  private commitNote(): void {
    const k = this.editing;
    if (k === null) return;
    this.editing = null;
    const text = this.draft.trim();
    if (text === (this.notes.get(k) ?? "")) return;
    void this.saveNote(k, text);
  }
  private async saveNote(k: string, text: string): Promise<void> {
    const [s, a] = k.split(":");
    try {
      const { note } = await request<{ note: QuranNote | null }>(`/api/quran/notes/${s}/${a}`, "PUT", { notes: text });
      const notes = new Map(this.notes);
      if (note) notes.set(k, note.notes); else notes.delete(k);
      this.notes = notes;
      this.error = "";
      if (this.isConnected) {
        clearTimeout(this.noteToastTimer);
        this.noteToast = note ? "Note saved" : "Note removed";
        this.noteToastTimer = setTimeout(() => { this.noteToast = ""; }, 3000);
      }
    } catch (e) {
      this.error = `Note on ${k} not saved. ${(e as Error).message}`;
      if (this.editing === null) { this.editing = k; this.draft = text; }
    }
  }
  private noteCount(s: number): number {
    let n = 0;
    for (const k of this.notes.keys()) if (k.startsWith(`${s}:`)) n++;
    return n;
  }

  // ── Recitation ───────────────────────────────────────────────────────────
  private player(): RecitationPlayer<Recited> {
    recitation.reader = this;
    if (recitation.player) return recitation.player;
    const reader = () => recitation.reader!;
    recitation.player = new RecitationPlayer<Recited>({
      next: ({ ref, bismillah, choice }) => {
        const r = reader();
        if (bismillah) return r.clip(ref, false, choice);
        const after = r.next(ref);
        if (!after) return null;
        const nextChoice = typeof choice === "string" || covers(choice, after) ? choice : r.preferredRecitation(after);
        return r.clip(after, true, nextChoice);
      },
      started: tag => void reader().recited(tag),
      ended: () => { listenClose(); const r = reader(); r.playingChoice = null; r.playing = null; r.paused = false; r.bismillahPlaying = false; nowPlaying.set(null); },
      missing: ({ ref, choice }) => {
        if (typeof choice === "string") return null;
        const r = reader();
        r.unavailableRecordings.add(choice.id);
        return r.clip(ref, true, r.preferredRecitation(ref));
      },
      failed: () => {
        listenClose();
        const r = reader();
        r.error = "Couldn't play this recitation. Check your connection and try again.";
        r.playingChoice = null; r.playing = null; r.paused = false; r.bismillahPlaying = false;
        nowPlaying.set(null);
      },
      changed: () => {
        const paused = recitation.player?.paused ?? false, now = nowPlaying.get();
        listenPaused(paused);
        reader().paused = paused;
        if (now) nowPlaying.set({ ...now, paused });
      },
    });
    // The row outside the Quran pauses, resumes and stops it too.
    nowPlaying.set(null, {
      toggle: () => { const p = recitation.player; if (p?.paused) p.resume(); else p?.pause(); },
      stop: () => reader().stop(),
    });
    if ("mediaSession" in navigator) {
      navigator.mediaSession.setActionHandler("play", () => recitation.player?.resume());
      navigator.mediaSession.setActionHandler("pause", () => recitation.player?.pause());
      navigator.mediaSession.setActionHandler("nexttrack", () => { const r = reader(); if (r.playing) r.play(r.next(r.playing), false); });
      navigator.mediaSession.setActionHandler("previoustrack", () => { const r = reader(); if (r.playing && r.playing.a > 1) r.play({ s: r.playing.s, a: r.playing.a - 1 }); });
    }
    return recitation.player;
  }
  /** A verse's file, or the bismillah before a surah's first verse (not for Al-Fatiha or At-Tawba). */
  private clip(ref: Ref, withBismillah: boolean, choice: RecitationChoice): Clip<Recited> {
    const bismillah = typeof choice === "string" && withBismillah && ref.a === 1 && hasBismillahHeading(ref.s);
    const url = bismillah ? audioUrl(choice, 1, 1) : audioUrl(choice, ref.s, ref.a);
    return { url, tag: { ref, bismillah, choice } };
  }
  /** The ayah after this one, into the next surah; null after An-Nas. */
  private next(ref: Ref): Ref | null {
    const count = this.meta(ref.s)?.ayahs ?? 0;
    if (ref.a < count) return { s: ref.s, a: ref.a + 1 };
    return ref.s < 114 ? { s: ref.s + 1, a: 1 } : null;
  }
  private play(ref: Ref | null, withBismillah = true, choice?: RecitationChoice): void {
    if (!ref || !this.overview) { this.stop(); return; }
    this.unavailableRecordings.clear();
    choice ??= this.preferredRecitation(ref);
    this.playingChoice = choice;
    this.playing = ref; this.paused = false; this.error = "";
    // The sidebar row shows at once, before the first verse has loaded.
    const meta = this.meta(ref.s);
    this.player().start(this.clip(ref, withBismillah, choice));
    nowPlaying.set({ label: meta ? `${meta.name} ${ref.s}:${ref.a}` : `${ref.s}:${ref.a}`, paused: false });
  }
  // A verse (or its surah's bismillah) starts sounding.
  private async recited({ ref, bismillah, choice }: Recited): Promise<void> {
    this.playingChoice = choice;
    this.bismillahPlaying = bismillah;
    if (!bismillah) listenVerse(ref.s, ref.a, this.meta(ref.s)?.ayahs ?? ref.a, choiceId(choice));
    this.playing = ref; this.paused = false;
    const meta = this.meta(ref.s);
    nowPlaying.set({ label: meta ? `${meta.name} ${ref.s}:${ref.a}` : `${ref.s}:${ref.a}`, paused: recitation.player?.paused ?? false });
    if ("mediaSession" in navigator && meta && typeof MediaMetadata !== "undefined") {
      navigator.mediaSession.metadata = new MediaMetadata({ title: `${meta.name} ${ref.s}:${ref.a}`, artist: typeof choice === "string" ? reciterOf(choice).name : choice.reciter, album: "Quran" });
    }
    // Off in another tool, the reading spot still follows the recitation.
    if (!this.isConnected) { this.current = ref; this.scheduleSave(); return; }
    // The recitation turns the page (or opens the next surah) when it gets there.
    const off = this.view === "page" ? this.pageOf(ref) !== this.page : ref.s !== this.surahNo;
    if (off) await this.goTo(ref, { show: false, select: this.selected !== null });
    // Listening along moves the reading spot with the recitation.
    this.current = ref;
    const k = keyOf(ref.s, ref.a);
    this.anchor = { key: k, offset: 0 };
    // An open ayah panel follows the recitation, unless he's writing a note.
    if (this.selected !== null && this.editing === null) this.selected = k;
    this.updateContext(); this.scheduleSave();
    if (off) return; // goTo already positions the ayah on the new page.
    if (this.phonePage() && this.selected !== null && !this.notesOpen) {
      await this.updateComplete;
      if (this.playing === ref && this.isConnected) this.followRecitationAboveTranslation(k);
    } else {
      this.querySelector(`.qr-page [data-key="${k}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }

  private followRecitationAboveTranslation(key: string): void {
    const scroller = this.querySelector<HTMLElement>(".qr-reader-scroll");
    if (!scroller?.clientHeight) return;
    const parts = scroller.querySelectorAll(`.qr-page [data-key="${key}"]`);
    const first = parts[0], last = parts[parts.length - 1];
    if (!first || !last) return;
    // In the printed script an ayah spans separate words, sometimes over several lines.
    const top = first.getBoundingClientRect().top, bottom = last.getBoundingClientRect().bottom;
    const viewport = scroller.getBoundingClientRect();
    const inset = Math.min(16, viewport.height / 16);
    const triggerGap = Math.min(56, viewport.height / 5);
    const targetGap = Math.min(96, viewport.height / 3);
    if (top < viewport.top || bottom > viewport.bottom - triggerGap) {
      // Leave room below for the next ayah. If this ayah is taller than the
      // reading area, keep its opening visible above the translation.
      const offset = Math.min(top - viewport.top - inset, Math.max(0, bottom - viewport.bottom + targetGap));
      scroller.scrollTop += offset;
    }
    this.reanchor(scroller);
  }
  private toggle(ref: Ref): void {
    const p = this.playing, player = this.recitation;
    if (p && p.s === ref.s && p.a === ref.a && player?.active) {
      if (player.paused) player.resume(); else player.pause();
      return;
    }
    this.play(ref);
  }
  private stop(): void {
    listenClose();
    this.playingChoice = null;
    this.recitation?.stop();
    this.playing = null; this.paused = false; this.bismillahPlaying = false;
    nowPlaying.set(null);
  }
  // ── Recite to find ───────────────────────────────────────────────────────
  // The mic records one take (it stops at his pause, at 12 s, or on a second
  // tap), the Pro's Quran-trained Whisper hears it and matches it to the
  // ayahs (POST /api/quran/listen), and the reader goes there, or offers a
  // short list when the words fit several ayahs about equally.
  private toggleListening(): void {
    this.tip = null;
    if (this.listen === "listening") { void this.finishListening(); return; }
    if (this.listen === "following") { this.stopListening(); this.say("Stopped following."); return; }
    if (this.listen === "hearing") return;
    void this.startListening();
  }
  private async startListening(): Promise<void> {
    this.choices = null; this.say("");
    const recorder = this.recorder = new Recorder();
    this.listen = "listening";
    try {
      await recorder.start({ level: level => { this.listenLevel = level; }, pause: () => void this.finishListening(), keepSeconds: LISTEN_MAX_MS / 1000 + 2 });
    } catch (e) {
      this.recorder = null; this.listen = "off";
      console.warn("[quran] the microphone wouldn't open", e);
      const name = (e as Error).name;
      this.say(name === "NotAllowedError" || name === "SecurityError" ? micBlockedNote()
        : name === "NotFoundError" ? "No microphone found. Connect one and try again."
        : `The microphone wouldn't open${name ? ` (${name})` : ""}. Try again.`, 0);
      return;
    }
    if (this.recorder !== recorder) return;
    this.listenTimer = setTimeout(() => void this.finishListening(), LISTEN_MAX_MS);
  }
  private async finishListening(): Promise<void> {
    const recorder = this.recorder;
    if (this.listen !== "listening" || !recorder) return;
    clearTimeout(this.listenTimer);
    // The mic stays open while the take is placed: a straight find follows on from there.
    this.listen = "hearing"; this.listenLevel = 0;
    let follow = false;
    try {
      const take = recorder.snapshot(LISTEN_MAX_MS / 1000 + 2, encodeMuLawWav);
      if (!take) return this.say("That was too short. Tap the mic and recite a few words.");
      if ("silent" in take) return this.say(silenceNote(take.mic), 0);
      const near = this.current;
      const res = await fetch(`/api/quran/listen?near=${near.s}:${near.a}`, { method: "POST", headers: { "content-type": "audio/wav" }, body: take.wav });
      const data = await res.json().catch(() => ({})) as Partial<QuranListen> & { error?: string };
      if (!res.ok || !data.status) return this.say(data.error ?? "Recite to find didn't answer. Try again.");
      if (this.listen !== "hearing") return;
      if (data.status === "short") return this.say("Recite a few more words, from the start of the ayah.");
      // What it heard tells him whether the mic or the match missed.
      if (data.status === "none") return this.say(`Couldn't place that. It heard: ${data.heard?.trim() || "nothing"}. Try a little longer, from the start of the ayah.`, 12000);
      const matches = data.matches!;
      if (data.status === "found") {
        await this.goToFound(matches[0]!);
        follow = this.recorder === recorder && this.listen === "hearing";
        return;
      }
      await this.ensureTexts([...new Set(matches.map(m => m.surah))]);
      this.choices = matches;
    } catch (e) {
      this.say((e as Error).message || "Recite to find didn't answer. Try again.");
    } finally {
      if (follow) void this.follow(recorder);
      else {
        if (this.recorder === recorder) { void recorder.cancel(); this.recorder = null; }
        if (this.listen === "hearing") this.listen = "off";
      }
    }
  }
  /** Follow along: moves the highlight (and the page) with him as he recites on. */
  private async follow(recorder: Recorder): Promise<void> {
    this.listen = "following";
    this.say("Following along. Tap the mic to stop.", 4000);
    const began = Date.now();
    let voiced = Date.now();
    // Clips in a row that didn't hold his place: he restarted, repeated or
    // stumbled. Two of them and the next clip is found afresh in the surah.
    let lost = 0;
    const on = () => this.recorder === recorder && this.listen === "following";
    while (on() && Date.now() - began < FOLLOW_MAX_MS) {
      const sent = Date.now();
      const take = recorder.snapshot(FOLLOW_CLIP_S, encodeMuLawWav);
      if (take && !("silent" in take)) {
        voiced = sent;
        const at = this.current;
        try {
          const refind = lost >= FOLLOW_LOST;
          const res = await fetch(`/api/quran/listen?${refind ? "near" : "follow"}=${at.s}:${at.a}`, { method: "POST", headers: { "content-type": "audio/wav" }, body: take.wav });
          const data = await res.json().catch(() => ({})) as Partial<QuranListen> & { error?: string };
          if (!on()) break;
          if (!res.ok) { this.say(data.error ?? "Following stopped: the speech service didn't answer.", 0); break; }
          let m = data.status === "found" ? data.matches?.[0] : undefined;
          if (refind) { if (m?.surah !== at.s) m = undefined; if (m) lost = 0; }
          else lost = m && m.score >= FOLLOW_SURE ? 0 : lost + 1;
          // Only from where it last put him: a page he turned to himself wins.
          const now = this.current;
          if (m && now.s === at.s && now.a === at.a && (m.surah !== at.s || m.ayah !== at.a)) await this.goToFound(m);
        } catch { /* A dropped request: the next one tries again. */ }
      } else if (sent - voiced > FOLLOW_QUIET_MS) { this.say("Stopped following: it went quiet."); break; }
      await new Promise(r => setTimeout(r, Math.max(0, FOLLOW_EVERY_MS - (Date.now() - sent))));
    }
    if (this.recorder === recorder) this.stopListening();
  }
  private stopFront?: () => void;
  private stopListening(): void {
    clearTimeout(this.listenTimer);
    void this.recorder?.cancel();
    this.recorder = null; this.listen = "off"; this.listenLevel = 0;
  }
  private async goToFound(m: QuranFoundAyah): Promise<void> {
    this.choices = null;
    await this.goTo({ s: m.surah, a: m.ayah }, { select: true });
    this.savePosition();
  }
  /** A short line under the header; it clears itself after a while unless `ms` is 0. */
  private say(text: string, ms = 6000): void {
    clearTimeout(this.noteTimer);
    this.listenNote = text;
    if (text && ms) this.noteTimer = setTimeout(() => { this.listenNote = ""; }, ms);
  }
  private listenPanel() {
    if (this.choices) {
      return html`<div class="qr-found" role="dialog" aria-label="Which ayah?">
        <div class="qr-found-head"><span>Which ayah?</span>
          <button class="qr-icon-button" aria-label="Close" data-tip="Close" @click=${() => { this.choices = null; }}><sc-icon name="lucide-x"></sc-icon></button></div>
        ${this.choices.map(m => {
          const ayah = this.ayahOf(m.surah, m.ayah), words = ayah ? (splitBismillah(m.surah, ayah)?.rest ?? ayah.ar).split(" ").slice(0, 7).join(" ") : "";
          return html`<button class="qr-found-row" @click=${() => void this.goToFound(m)}>
            <span class="qr-found-ref">${this.meta(m.surah)?.name ?? m.surah} ${m.surah}:${m.ayah}</span>
            <span class="qr-found-ar" lang="ar" dir="rtl">${words}…</span></button>`;
        })}
      </div>`;
    }
    if (this.listenNote) {
      return html`<div class="qr-found is-note" role="status"><span>${this.listenNote}</span>
        <button class="qr-icon-button" aria-label="Dismiss" data-tip="Dismiss" @click=${() => this.say("")}><sc-icon name="lucide-x"></sc-icon></button></div>`;
    }
    return nothing;
  }

  private setReciter(id: QuranReciter): void {
    if (!this.overview) return;
    this.rememberRecitation(id);
    if (id !== this.reciter) {
      this.overview = { ...this.overview, reciter: id };
      void request("/api/quran/reader", "PATCH", { reciter: id }).catch(e => { this.error = (e as Error).message; });
    }
    if (this.playing && this.playingChoice !== id) this.play(this.playing, false, id);
  }

  // ── Ask Mana ─────────────────────────────────────────────────────────────
  // Opens the chat with the ayah attached as a quote; he types the question.
  private ask(s: number, ayah: QuranAyah): void {
    const meta = this.meta(s);
    if (!meta) return;
    document.dispatchEvent(new CustomEvent("mana-reveal-chat"));
    // Ayah 1 quotes what the reader shows under the bismillah heading.
    const arabic = splitBismillah(s, ayah)?.rest ?? ayah.ar;
    const detail = { from: `the Quran, ${meta.name} ${s}:${ayah.n}`, text: `${arabic}\n${this.meaning(s, ayah) || ayah.en} (${this.meaning(s, ayah) ? this.translationMeta().name : "Saheeh International"})`, topic: `quran:${s}` };
    requestAnimationFrame(() => document.dispatchEvent(new CustomEvent("mana-chat-quote", { detail })));
  }

  // ── Rendering: the list ──────────────────────────────────────────────────
  private list() {
    const overview = this.overview!;
    // The list is the surahs; the button beside the search folds it away (the
    // reader header then carries the button that brings it back). His notes
    // open in the verse column, from the notes button by settings.
    return html`<div class="qr-list-head qr-search-row">
        <button type="button" class="qr-icon-button qr-back qr-list-back" aria-label="Back to reading"
          data-tip="Back to reading" @click=${() => {
            this.showList = false;
            void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>(".qr-reader-head .qr-back")?.focus({ preventScroll: true }));
          }}><sc-icon name="lucide-arrow-left"></sc-icon></button>
        ${this.searchField(this.query, query => { this.query = query; })}
        ${this.listToggle()}</div>
      <div class="qr-list qr-scroll">${this.surahList(overview, this.query.trim())}</div>`;
  }

  private searchField(query: string, onInput: (query: string) => void) {
    return html`<label class="qr-search"><sc-icon name="lucide-search"></sc-icon>
      <input type="search" aria-label="Search" placeholder="Search" .value=${query}
        @input=${(event: Event) => onInput((event.target as HTMLInputElement).value)}></label>`;
  }

  private openHeaderSearch(anchor: HTMLButtonElement): void {
    const overview = this.overview;
    if (!overview) return;
    if (this.closeHeaderSearch) { this.closeHeaderSearch(true); return; }
    this.closeMenu();
    this.tip = null;
    const panel = document.createElement("div");
    panel.className = "qr-search-popover";
    panel.id = "qr-header-search";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Search Quran");
    document.body.append(panel);
    anchor.setAttribute("aria-expanded", "true");
    anchor.setAttribute("aria-controls", panel.id);

    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const close = (restoreFocus = false) => {
      listeners.abort();
      this.closeHeaderSearch = undefined;
      render(nothing, panel);
      panel.remove();
      anchor.setAttribute("aria-expanded", "false");
      anchor.removeAttribute("aria-controls");
      if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
    };
    this.closeHeaderSearch = close;

    const position = () => {
      if (!anchor.getClientRects().length) { close(); return; }
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight;
      panel.style.width = `${Math.min(320, width - 16)}px`;
      panel.style.maxHeight = `${height - 16}px`;
      const trigger = anchor.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
      const y = trigger.bottom + 6 + bounds.height <= top + height - 8 ? trigger.bottom + 6 : trigger.top - bounds.height - 6;
      panel.style.left = `${Math.max(left + 8, Math.min(trigger.left, left + width - bounds.width - 8))}px`;
      panel.style.top = `${Math.max(top + 8, Math.min(y, top + height - bounds.height - 8))}px`;
    };
    const paint = (query: string) => {
      render(html`${this.searchField(query, paint)}${this.surahList(overview, query.trim(), () => close(true))}`, panel);
      position();
    };
    paint("");
    panel.querySelector("input")?.focus({ preventScroll: true });

    document.addEventListener("pointerdown", event => {
      if (!event.composedPath().includes(panel) && !event.composedPath().includes(anchor)) close();
    }, options);
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }, options);
    panel.addEventListener("keydown", event => {
      if (!(event.target instanceof HTMLInputElement) || event.isComposing) return;
      const suggestion = panel.querySelector("button");
      if (!suggestion || (event.key !== "Enter" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      if (event.key === "Enter") suggestion.click(); else suggestion.focus();
    }, options);
    panel.addEventListener("focusout", event => {
      if (event.relatedTarget instanceof Node && !panel.contains(event.relatedTarget) && event.relatedTarget !== anchor) close();
    }, options);
    window.addEventListener("scroll", event => {
      if (!(event.target instanceof Node) || !panel.contains(event.target)) close();
    }, options);
    window.addEventListener("resize", position, options);
    window.visualViewport?.addEventListener("resize", position, options);
    window.visualViewport?.addEventListener("scroll", position, options);
  }

  private listToggle() {
    const label = this.listHidden ? "Show the list" : "Hide the list";
    return html`<button class="qr-icon-button qr-list-toggle" aria-label=${label} aria-expanded=${this.listHidden ? "false" : "true"} data-tip=${label} @click=${() => this.toggleList()}><sc-icon name="lucide-panel-left"></sc-icon></button>`;
  }

  private surahList(overview: QuranOverview, q: string, onSelect?: () => void) {
    if (onSelect && !q) return nothing;
    const found = searchQuran(q, overview.surahs);
    const jumpMeta = found.ref ? overview.surahs[found.ref.s - 1] : undefined;
    const jumpAyah = found.ref?.a ?? 0;
    const jumpPage = found.page;
    const verseResult = jumpMeta && jumpAyah >= 1 && jumpAyah <= jumpMeta.ayahs;
    const rows = onSelect ? found.surahs.slice(0, verseResult || jumpPage !== null ? 0 : 1) : found.surahs;
    const activateJump = onSelect ?? (() => { this.query = ""; });
    const here = this.view === "page" ? this.hereSurah : this.surahNo;
    return html`${verseResult ? html`<button class="qr-continue" @click=${() => { activateJump(); void this.goTo({ s: jumpMeta.n, a: jumpAyah }, { select: true }); }}>
          <sc-icon name="lucide-arrow-right"></sc-icon><span>Go to <strong>${jumpMeta.name} ${jumpMeta.n}:${jumpAyah}</strong></span></button>`
        : jumpPage === null ? nothing
        : jumpPage < 1 || jumpPage > 604 ? html`<p class="qr-empty">Enter a page from 1 to 604.</p>`
        : this.layout ? html`<button class="qr-continue qr-page-result" @click=${() => { activateJump(); this.goToPage(jumpPage); }}>
          <sc-icon name="lucide-arrow-right"></sc-icon><span>Go to <strong>page ${jumpPage}</strong></span></button>` : nothing}
      ${rows.map(s => {
        const count = this.noteCount(s.n), active = s.n === here;
        return html`<button class="qr-surah-row ${active ? "is-active" : ""}" aria-current=${active ? "true" : nothing}
          @click=${() => { onSelect?.(); void this.goTo({ s: s.n, a: 1 }); }}
          @contextmenu=${onSelect ? nothing : (event: MouseEvent) => this.openSurahMenu(event, s.n)}>
          <span class="qr-num">${s.n}</span>
          <span class="qr-names" title=${`${s.n}. ${s.name}: ${s.english}`}><span class="qr-name">${s.name}</span><span class="qr-meaning">${s.english}</span></span>
          ${count ? html`<span class="qr-count" title=${`${count} ${count === 1 ? "note" : "notes"}`}>${count}</span>` : nothing}
          <span class="qr-arabic-name" lang="ar" dir="rtl">${s.arabic}</span></button>`;
      })}
      ${!rows.length && !jumpMeta && jumpPage === null ? html`<p class="qr-empty">No surah matches “${q}”.</p>` : nothing}`;
  }

  // A favourite recording plays from its first ayah whatever reciter is set; tapped while it plays, it pauses.
  private playRecording(r: QuranRecording): void {
    const player = this.recitation;
    this.rememberRecitation(r);
    if (this.playingChoice && choiceId(this.playingChoice) === r.id && this.playing && player?.active) {
      if (player.paused) player.resume(); else player.pause();
      return;
    }
    const ref = { s: r.surah, a: r.from };
    void this.goTo(ref).then(() => this.play(ref, true, r));
  }

  // Every note he wrote and every favourite recording he kept, in mushaf order: one tap away.
  private noteList(overview: QuranOverview, q: string, fq: string) {
    const all = [
      ...[...this.notes].map(([k, text]) => { const [s, a] = k.split(":").map(Number) as [number, number]; return { k, s, a, text, rec: null }; }),
      ...this.recordings.map(rec => ({ k: rangeOf(rec), s: rec.surah, a: rec.from, text: rec.reciter, rec })),
    ].sort((x, y) => x.s - y.s || x.a - y.a || (x.rec ? 1 : 0) - (y.rec ? 1 : 0));
    if (!all.length) return html`<p class="qr-empty">No notes yet.</p>`;
    const rows = all.filter(n => !q || n.k.startsWith(q) || fold(`${overview.surahs[n.s - 1]?.name ?? ""} ${n.text}${n.rec ? " recording" : ""}`).includes(fq));
    if (!rows.length) return html`<p class="qr-empty">No note matches “${q}”.</p>`;
    return rows.map(n => n.rec ? this.recordingRow(overview, n.rec) : html`<button class="qr-note-row ${this.selected === n.k || this.editing === n.k ? "is-active" : ""}" @click=${() => { this.notesOpen = false; void this.goTo({ s: n.s, a: n.a }, { select: true }); }}>
      <span class="qr-note-ref">${overview.surahs[n.s - 1]?.name} <span>${n.k}</span></span>
      <span class="qr-note-text">${n.text}</span></button>`);
  }
  private recordingRow(overview: QuranOverview, r: QuranRecording) {
    const on = this.playingChoice !== null && choiceId(this.playingChoice) === r.id && !!this.playing, paused = on && this.paused;
    return html`<button class="qr-note-row qr-rec-row ${on ? "is-active" : ""}" aria-label=${`${on && !paused ? "Pause" : "Play"} ${r.reciter}, ${overview.surahs[r.surah - 1]?.name} ${rangeOf(r)}`} @click=${() => this.playRecording(r)}>
      <span class="qr-note-ref">${overview.surahs[r.surah - 1]?.name} <span>${rangeOf(r)}</span></span>
      <span class="qr-rec-who"><sc-icon name="lucide-headphones"></sc-icon>${r.reciter}</span>
      <sc-icon class="qr-rec-play" name=${on && !paused ? "lucide-pause" : "lucide-play"}></sc-icon></button>`;
  }

  // ── Rendering: ayahs ─────────────────────────────────────────────────────
  // A note under the ayah: the editor while writing, otherwise the note itself.
  private noteBlock(k: string) {
    const note = this.notes.get(k);
    if (this.editing === k) {
      return html`<textarea class="qr-note-editor" aria-label=${`Note on ${k}`} rows="2" maxlength="30000" placeholder="Write a note" .value=${this.draft}
        @input=${(e: Event) => { const t = e.target as HTMLTextAreaElement; this.draft = t.value; this.grow(t); }}
        @blur=${() => this.commitNote()}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.editing = null; }
          else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); }
        }}></textarea>`;
    }
    return note ? html`<button class="qr-note" aria-label=${`Edit your note on ${k}`} @click=${() => this.startNote(k)}>${note}</button>` : nothing;
  }

  // Icon buttons; the shared tooltip names each one.
  private actions(s: number, ayah: QuranAyah, closable = false, notePen = true) {
    const k = keyOf(s, ayah.n);
    const isPlaying = this.playing?.s === s && this.playing.a === ayah.n, pausable = isPlaying && !this.paused;
    const hasNote = this.notes.has(k) || this.editing === k;
    return html`<div class="qr-actions">
      <button class="qr-action ${isPlaying ? "is-on" : ""}" aria-label=${pausable ? `Pause ${k}` : `Play from ${k}`} data-tip=${pausable ? "Pause" : "Play from here"} @click=${() => this.toggle({ s, a: ayah.n })} @contextmenu=${(e: MouseEvent) => this.openMenu(e, k, true)}>
        <sc-icon name=${pausable ? "lucide-pause" : "lucide-play"}></sc-icon></button>
      ${isPlaying ? this.audioSeek({ s, a: ayah.n }) : nothing}
      ${hasNote || !notePen ? nothing : html`<button class="qr-action" aria-label=${`Add a note on ${k}`} data-tip="Add a note" @click=${() => this.startNote(k)}><sc-icon name="lucide-square-pen"></sc-icon></button>`}
      <button class="qr-action" aria-label=${`Ask Mana about ${k}`} data-tip="Ask Mana" @click=${() => this.ask(s, ayah)}><sc-icon name="lucide-message-circle"></sc-icon></button>
      ${closable ? html`<button class="qr-action qr-close" aria-label="Close" data-tip="Close" @click=${() => { this.commitNote(); this.selected = null; }}><sc-icon name="lucide-x"></sc-icon></button>` : nothing}
    </div>`;
  }

  private surahOpening(s: number) {
    const meta = this.meta(s), first = this.ayahOf(s, 1);
    const split = first ? splitBismillah(s, first) : null;
    const lang = this.textMode === "ar" ? null : this.textMode;
    return html`<header class="qr-surah-head"><p lang="ar" dir="rtl">سورة ${meta?.arabic}</p></header>
      ${lang && meta ? html`<p class="qr-surah-meaning" lang=${lang}>${lang === "tr" ? `${meta.name} Suresi` : lang === "de" ? `Sure ${meta.name}` : meta.english.toLowerCase() === meta.name.toLowerCase() ? `Surah ${meta.name}` : `Surah ${meta.name} · ${meta.english}`}</p>` : nothing}
      ${split ? html`<p class="qr-bismillah" lang="ar" dir="rtl">${this.bismillah(split.heading)}</p>` : nothing}
      ${split && lang ? html`<p class="qr-bismillah-meaning" lang=${lang}>${this.translations.get(`${lang}:1`)?.[0] ?? ""}</p>` : nothing}`;
  }

  private ayahCard(s: number, ayah: QuranAyah) {
    const k = keyOf(s, ayah.n), split = splitBismillah(s, ayah);
    const isPlaying = this.playing?.s === s && this.playing.a === ayah.n;
    return html`<article class="qr-ayah ${isPlaying ? "is-playing" : ""}" data-key=${k} aria-label=${`Verse ${k}`} @contextmenu=${(e: MouseEvent) => this.openMenu(e, k)}>
      ${this.textMode === "ar" ? html`<p class="qr-ar" lang="ar" dir="rtl">${this.arabic(s, ayah, split ? split.heading.length + 1 : 0)} ${ayahMarker(ayah.n)}</p>` : nothing}
      ${this.meaningLine(s, ayah)}
      ${this.noteBlock(k)}
      ${this.actions(s, ayah)}
    </article>`;
  }

  // The translation under a verse card or in the verse panel; a verse Diyanet
  // joins to the one before says so instead of repeating the sentence.
  private meaningLine(s: number, ayah: QuranAyah, ref = true) {
    const run = this.meaningRun(s, ayah.n), lang = this.translationId;
    const tag = ref ? html`<span class="qr-ref">${s}:${run.from === run.to ? ayah.n : `${run.from}–${run.to}`}</span>` : nothing;
    if (ref && run.from < ayah.n) return html`<p class="qr-en qr-en-joined" lang=${lang}>${tag}Translated with ${s}:${run.from}.</p>`;
    return html`<p class="qr-en" lang=${lang}>${tag}${this.meaning(s, ayah) || html`<span class="qr-en-loading">…</span>`}</p>`;
  }
  private flowAyah(s: number, ayah: QuranAyah) {
    const k = keyOf(s, ayah.n), split = splitBismillah(s, ayah);
    const isPlaying = this.playing?.s === s && this.playing.a === ayah.n;
    const state = `${isPlaying ? " is-playing" : ""}${this.selected === k ? " is-selected" : ""}${this.notes.has(k) ? " has-note" : ""}`;
    return html`<span class="qr-flow-ayah${state}" data-key=${k} role="button" tabindex="0" aria-expanded=${this.selected === k ? "true" : "false"}
      @click=${() => this.select(k)} @contextmenu=${(e: MouseEvent) => this.openMenu(e, k)} @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.select(k); } }}
      >${this.textMode !== "ar" ? this.flowMeaning(s, ayah)
        : html`${this.arabic(s, ayah, split ? split.heading.length + 1 : 0)} ${ayahMarker(ayah.n)}`}</span> `;
  }

  // A translated verse in the page: a run Diyanet joins shows once, numbered
  // "1–6", and the verses after its first keep an empty anchor for scrolling.
  private flowMeaning(s: number, ayah: QuranAyah) {
    const run = this.meaningRun(s, ayah.n);
    if (run.from < ayah.n) return nothing;
    return html`<span class="qr-en-num">${run.from === run.to ? ayah.n : `${run.from}–${run.to}`}</span><span>${this.meaning(s, ayah) || "…"}</span>`;
  }
  private mushafPage() {
    return html`${this.textMode !== "ar" ? this.englishPage() : this.printed ? this.printedPage() : this.flowingPage()}
      <div class="qr-page-foot">${this.controls(c => c.lang)}${this.pager()}${this.bookmarkControl()}</div>`;
  }

  private englishPage() {
    return html`<div class="qr-mushaf">
      ${this.ribbon()}
      <div class="reading-prose qr-english-prose" lang=${this.translationId} dir="ltr">
        ${this.segments(this.page).map(seg => html`${seg.from === 1 ? this.surahOpening(seg.s) : nothing}
          <div class="qr-english-verses">${this.texts.get(seg.s)?.ayahs.slice(seg.from - 1, seg.to).map(ayah => html`<p class=${this.meaningRun(seg.s, ayah.n).from < ayah.n ? "is-joined" : ""}>${this.flowAyah(seg.s, ayah)}</p>`)}</div>`)}
      </div>
    </div>`;
  }

  // One page of the mushaf in its tazhib frame, every page the same height as
  // in print; a surah starting on it gets its heading and bismillah.
  private flowingPage() {
    return html`<div class="qr-mushaf ${this.fontReady ? "" : "is-waiting"}">
        ${this.ribbon()}
        <div class="qr-mushaf-text">
          ${this.segments(this.page).map(seg => {
            const text = this.texts.get(seg.s);
            if (!text) return nothing;
            return html`${seg.from === 1 ? this.surahOpening(seg.s) : nothing}
              <p class="qr-flow ${seg.s === 1 ? "is-opening is-fatiha" : seg.s === 2 && seg.from === 1 ? "is-opening" : ""}" lang="ar" dir="rtl">${text.ayahs.slice(seg.from - 1, seg.to).map(ayah => this.flowAyah(seg.s, ayah))}</p>`;
          })}
        </div>
      </div>`;
  }

  private ribbon() {
    return this.overview?.pinnedPage === this.page ? html`<span class="qr-ribbon" role="img" aria-label="Bookmarked page" data-tip="Bookmarked page"></span>` : nothing;
  }

  // The page as printed: fifteen lines in the page's own King Fahd font, each
  // word a glyph, broken exactly as in the Madani mushaf, with the surah titles
  // and bismillahs in their print places. A tap on any word selects its ayah.
  private printedPage() {
    const p = this.page, data = this.qcf.get(p);
    const last = new Map<string, string>();
    data?.lines.forEach((line, li) => {
      if (!Array.isArray(line)) line.w.forEach(([s, a, g], si) => last.set(keyOf(s, a), `${li}:${si}:${g.split(" ").length - 1}`));
    });
    const word = (k: string, glyph: string, at: string) => {
      const isPlaying = this.playing !== null && keyOf(this.playing.s, this.playing.a) === k;
      const state = `${isPlaying ? " is-playing" : ""}${this.selected === k ? " is-selected" : ""}${last.get(k) === at && this.notes.has(k) ? " has-note" : ""}`;
      return html`<span class="qr-qcf-w${state}" data-key=${k}>${glyph}</span>`;
    };
    const line = (l: QuranQcfLine, li: number) => {
      if (Array.isArray(l)) {
        return l[0] === "s"
          ? html`<div class="qr-qcf-line is-head"><header class="qr-surah-head"><p lang="ar" dir="rtl">سورة ${this.meta(l[1])?.arabic}</p></header></div>`
          : html`<div class="qr-qcf-line is-head"><p class="qr-bismillah" lang="ar" dir="rtl">${BISMILLAH}</p></div>`;
      }
      return html`<div class="qr-qcf-line ${l.c ? "is-centred" : ""}" lang="ar" dir="rtl">${l.w.map(([s, a, glyphs], si) =>
        glyphs.split(" ").map((g, wi) => word(keyOf(s, a), g, `${li}:${si}:${wi}`)))}</div>`;
    };
    return html`<div class="qr-mushaf is-printed ${data && this.fontReady ? "" : "is-waiting"}">
        ${this.ribbon()}
        <div class="qr-mushaf-text qr-qcf" style=${styleMap({ "--qcf-font": `"QCF P${p}"` })} @click=${this.onPrintedClick} @contextmenu=${this.onPrintedMenu}>
          ${data ? data.lines.map(line) : nothing}
        </div>
      </div>`;
  }
  private onPrintedClick = (e: MouseEvent): void => {
    const k = (e.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key;
    if (k) this.select(k);
  };
  private onPrintedMenu = (e: MouseEvent): void => {
    const k = (e.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key;
    if (k) this.openMenu(e, k);
  };

  // Page arrows as in an Arabic book: the left one turns to the next page.
  private pager(extra = "") {
    const p = this.page;
    return html`<div class="qr-pager ${extra}">
      <button class="qr-icon-button" aria-label="Next page" data-tip="Next page" ?disabled=${p >= 604} @click=${() => this.turn(p + 1)}><sc-icon name="lucide-chevron-left"></sc-icon></button>
      <input class="qr-page-input" inputmode="numeric" aria-label="Page" .value=${this.pageInput || String(p)}
        @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
        @input=${(e: Event) => { this.pageInput = (e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 3); }}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        @blur=${() => { const n = Number(this.pageInput); this.pageInput = ""; if (n >= 1 && n <= 604) this.turn(n); }} />
      <button class="qr-icon-button" aria-label="Previous page" data-tip="Previous page" ?disabled=${p <= 1} @click=${() => this.turn(p - 1)}><sc-icon name="lucide-chevron-right"></sc-icon></button>
    </div>`;
  }

  // The tapped ayah's translation, note and actions: under the page on a
  // narrow reader, in a column beside it on a wide one. The column stays when
  // nothing is tapped, so tapping a verse never moves the page.
  private sheet() {
    if (this.view !== "page") return nothing;
    if (this.notesOpen) return this.notesPanel();
    const empty = html`<section class="qr-sheet is-empty" aria-label="Verse panel"></section>`;
    if (this.selected === null) return empty;
    const [s, a] = this.selected.split(":").map(Number) as [number, number];
    const ayah = this.ayahOf(s, a);
    if (!ayah) return empty;
    const k = this.selected, en = this.textMode !== "ar";
    // One stack, no tabs: the verse's meaning first (the Arabic when the page
    // shows English), then his note under a line, or a quiet invitation.
    return html`<section class="qr-sheet" aria-label=${`Verse ${k}`}><div class="qr-sheet-inner">
      <div class="qr-sheet-bar"><span class="qr-ref qr-sheet-bar-ref">${this.meta(s)?.name} ${k}</span>${this.actions(s, ayah, true, false)}</div>
      <div class="qr-sheet-text qr-scroll">
        <p class="qr-ref qr-sheet-ref">${this.meta(s)?.name} ${k}</p>
        ${en ? html`<p class="qr-sheet-ar" lang="ar" dir="rtl">${this.arabic(s, ayah, (splitBismillah(s, ayah)?.heading.length ?? -1) + 1)} ${ayahMarker(a)}</p>`
          : this.meaningLine(s, ayah, this.meaningRun(s, a).from !== this.meaningRun(s, a).to)}
        <div class="qr-sheet-verse-actions">${this.actions(s, ayah, false, false)}</div>
        <div class="qr-sheet-note">${this.editing === k || this.notes.has(k) ? this.noteBlock(k)
          : html`<button class="qr-note is-empty" @click=${() => this.startNote(k)}><sc-icon name="lucide-square-pen"></sc-icon>Add a note</button>`}</div>
      </div>
    </div></section>`;
  }

  // Every note he wrote, in the verse column: a tap opens that verse with its
  // note there, and the notes button brings the list back.
  private notesPanel() {
    const overview = this.overview!, q = this.noteQuery.trim();
    return html`<section class="qr-sheet qr-notes-panel" aria-label="Your notes"><div class="qr-sheet-inner">
      <div class="qr-notes-head"><label class="qr-search"><sc-icon name="lucide-search"></sc-icon>
        <input type="search" aria-label="Search your notes" placeholder="Search your notes" .value=${this.noteQuery} @input=${(e: Event) => { this.noteQuery = (e.target as HTMLInputElement).value; }}></label>
        <button class="qr-action qr-close" aria-label="Close your notes" data-tip="Close" @click=${() => { this.notesOpen = false; }}><sc-icon name="lucide-x"></sc-icon></button></div>
      <div class="qr-sheet-text qr-scroll">${this.noteList(overview, q, fold(q))}</div>
    </div></section>`;
  }

  // Reading settings as a page over the reader; the page underneath keeps its
  // place. Choices apply at once; Done and the cross go back.
  private settingsPage() {
    const option = (on: boolean, label: string, pick: () => void) => html`<button type="button" class="qr-option" role="radio" aria-checked=${on ? "true" : "false"} @click=${pick}>
      ${label}<sc-icon name="lucide-check" class=${on ? "" : "qr-unchecked"}></sc-icon></button>`;
    const close = () => { this.settingsOpen = false; };
    return html`<section class="qr-settings qr-scroll" aria-label="Reading settings"><div class="qr-settings-inner">
      <div class="qr-settings-head"><h3>Reading settings</h3>
        <button class="qr-icon-button" aria-label="Close settings" data-tip="Close" @click=${close}><sc-icon name="lucide-x"></sc-icon></button></div>
      <div class="qr-settings-group" role="radiogroup" aria-label="Layout"><h4>Layout</h4>
        ${option(this.view === "page", "Mushaf pages", () => this.setView("page"))}
        ${option(this.view === "ayah", "Verse by verse", () => this.setView("ayah"))}</div>
      ${this.overview?.qcf ? html`<div class="qr-settings-group" role="radiogroup" aria-label="Script on mushaf pages"><h4>Script on mushaf pages</h4>
        ${option(this.script === "uthmani", "Mana's script, lines fit the screen", () => this.setScript("uthmani"))}
        ${option(this.script === "printed", "Printed mushaf, 15 lines as in print", () => this.setScript("printed"))}</div>` : nothing}
      <div class="qr-settings-group" role="radiogroup" aria-label="Reciter"><h4>Reciter</h4>
        ${QURAN_RECITERS.map(r => option(this.reciter === r.id, r.name, () => this.setReciter(r.id)))}</div>
      <div class="qr-settings-group"><h4>Tajweed</h4>
        <button type="button" class="qr-option" role="switch" aria-checked=${this.tajweedOn ? "true" : "false"} @click=${() => this.setTajweed(!this.tajweedOn)}>
          Colour the tajweed<sc-icon name="lucide-check" class=${this.tajweedOn ? "" : "qr-unchecked"}></sc-icon></button>
        ${this.script === "printed" && this.overview?.qcf ? html`<p class="qr-settings-note">The colours show in Mana's script; the printed mushaf's words are whole glyphs.</p>` : nothing}
        ${this.tajweedOn ? html`<ul class="qr-legend">${TAJWEED_LEGEND.map(([rule, label]) => html`<li><span class="qr-swatch tj-${rule}"></span>${label}</li>`)}</ul>` : nothing}</div>
      <div class="qr-settings-group"><h4>Credits</h4>${this.credits()}</div>
      <div class="qr-settings-foot"><button type="button" class="qr-done" @click=${close}>Done</button></div>
    </div></section>`;
  }

  private refreshSeek(): void {
    const progress = this.recitation?.progress;
    for (const input of this.querySelectorAll<HTMLInputElement>(".qr-seek")) {
      if (!progress || input.dataset.seekAyah !== keyOf(progress.tag.ref.s, progress.tag.ref.a)) {
        input.disabled = true;
        continue;
      }
      input.disabled = false;
      if (this.seekDrag.has(input)) continue;
      input.max = String(progress.duration);
      input.value = String(progress.elapsed);
      this.paintSeek(input);
    }
  }

  private paintSeek(input: HTMLInputElement): void {
    const seconds = input.valueAsNumber;
    const whole = Math.floor(seconds);
    input.style.setProperty("--qr-progress", `${100 * seconds / Number(input.max)}%`);
    input.setAttribute("aria-valuetext", `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`);
  }

  private audioSeek(ref: Ref) {
    const getInput = (e: Event) => e.currentTarget as HTMLInputElement;
    return html`<input class="qr-seek" type="range" min="0" max="1" step="any" value="0" dir="ltr"
      aria-label=${`Recitation position for ${keyOf(ref.s, ref.a)}`} data-seek-ayah=${keyOf(ref.s, ref.a)}
      @contextmenu=${(e: Event) => e.stopPropagation()}
      @pointerdown=${(e: Event) => {
        const tag = this.recitation?.now;
        if (tag) this.seekDrag.set(getInput(e), tag);
      }}
      @pointercancel=${(e: Event) => { this.seekDrag.delete(getInput(e)); this.refreshSeek(); }}
      @pointerup=${(e: Event) => {
        const input = getInput(e);
        setTimeout(() => { this.seekDrag.delete(input); this.refreshSeek(); }, 0);
      }}
      @input=${(e: Event) => this.paintSeek(getInput(e))}
      @change=${(e: Event) => {
        const input = getInput(e), tag = this.seekDrag.get(input) ?? this.recitation?.now;
        this.seekDrag.delete(input);
        if (tag && keyOf(tag.ref.s, tag.ref.a) === input.dataset.seekAyah) this.recitation?.seek(tag, input.valueAsNumber);
        this.refreshSeek();
      }} />`;
  }

  // The reader's controls: page turner, Arabic/English, bookmark, play, settings.
  // ع / EN sits before the surah name and play after it, since both act on
  // the page; the page turner and bookmark by the page's top right; settings at
  // the far right, over the verse column when it shows. `lay` arranges them for the place.
  private controls(lay: (c: { pager: unknown; lang: unknown; bookmark: unknown; play: unknown; mic: unknown; notes: unknown; gear: unknown }) => unknown) {
    const isPage = this.view === "page";
    const playingNow = this.playing !== null && !this.paused;
    // Play starts at the selected verse, or else at the top of the page in
    // view; with neither changed it pauses and resumes what is playing.
    const sel = this.selected ? this.selected.split(":").map(Number) : null;
    const from: Ref = sel ? { s: sel[0]!, a: sel[1]! } : isPage && this.layout ? { s: this.layout.pages[this.page - 1]![0], a: this.layout.pages[this.page - 1]![1] } : this.current;
    const p = this.playing;
    // With a different ayah selected, the pane plays that ayah and the header
    // keeps control of the recitation already in progress.
    const headerSeek = p !== null && sel !== null && (p.s !== from.s || p.a !== from.a);
    const resumes = p !== null && (sel !== null || !isPage || this.pageOf(p) === this.page);
    const playLabel = resumes ? (playingNow ? "Pause recitation" : "Resume recitation") : sel ? `Play from ${from.s}:${from.a}` : isPage ? "Play this page" : "Play recitation";
    const current = QURAN_TRANSLATIONS.find(t => t.id === this.textMode);
    const langLabel = `${current ? `${current.language}, ${current.name}` : "Arabic"}. Change language`;
    return lay({
      pager: isPage ? this.pager() : nothing,
      lang: html`<button type="button" class="qr-icon-button qr-lang ${this.langMenu ? "is-open" : ""}" aria-haspopup="menu" aria-expanded=${this.langMenu ? "true" : "false"}
        aria-label=${langLabel} data-tip="Language"
        @click=${(e: MouseEvent) => this.openLangMenu(e)}><span lang=${current ? current.id : "ar"}>${current ? current.label : "ع"}</span><sc-icon name="lucide-chevron-down"></sc-icon></button>`,
      bookmark: isPage ? this.bookmarkControl() : nothing,
      play: html`<button class="qr-icon-button qr-play ${this.playing !== null ? "is-on" : ""}" aria-label=${playLabel} data-tip=${playLabel}
        @contextmenu=${(e: MouseEvent) => { const ref = resumes && p ? p : from; this.openMenu(e, keyOf(ref.s, ref.a), true); }} @click=${() => {
        if (resumes) this.toggle(p); else this.play(from);
      }}><sc-icon name=${resumes && playingNow ? "lucide-pause" : "lucide-play"}></sc-icon></button>
      ${headerSeek ? html`<span class="qr-playing-ref" aria-label=${`Playing ayah ${keyOf(p.s, p.a)}`}>${keyOf(p.s, p.a)}</span>${this.audioSeek(p)}` : nothing}`,
      mic: CAN_LISTEN ? this.micButton() : nothing,
      notes: isPage ? html`<button class="qr-icon-button qr-notes-toggle ${this.notesOpen ? "is-on" : ""}" aria-pressed=${this.notesOpen ? "true" : "false"} aria-label="Your notes" data-tip="Your notes" @click=${() => this.toggleNotes()}><sc-icon name="lucide-file-text"></sc-icon></button>` : nothing,
      gear: html`<button class="qr-icon-button ${this.settingsOpen ? "is-open" : ""}" aria-label="Reading settings" aria-expanded=${this.settingsOpen ? "true" : "false"} data-tip="Reading settings" @click=${() => { this.settingsOpen = !this.settingsOpen; this.tip = null; }}><sc-icon name="lucide-settings"></sc-icon></button>`,
    });
  }

  private micButton() {
    const label = this.listen === "listening" ? "Stop and find" : this.listen === "hearing" ? "Finding the ayah…" : this.listen === "following" ? "Stop following" : "Recite to find";
    return html`<button class="qr-icon-button qr-mic ${this.listen !== "off" ? `is-${this.listen}` : ""}" aria-pressed=${this.listen === "listening" || this.listen === "following" ? "true" : "false"}
      aria-label=${label} data-tip=${this.listen === "off" ? label : nothing} style=${styleMap({ "--level": String(this.listenLevel) })} @click=${() => this.toggleListening()}><sc-icon name="lucide-mic"></sc-icon></button>`;
  }

  // The bookmarked page number is a shortcut back to that page.
  private bookmarkControl() {
    const pinned = this.overview?.pinnedPage ?? null, here = pinned === this.page;
    const label = here ? "Remove bookmark" : "Bookmark this page";
    return html`<div class="qr-bookmark-group ${pinned && !here ? "has-bookmark" : ""}">
      <button class="qr-icon-button qr-bookmark ${here ? "is-on" : ""}" aria-disabled=${this.bookmarkSaving} aria-pressed=${here ? "true" : "false"} aria-label=${label}
        aria-description="Press Shift+F10 for bookmark history" aria-expanded="false" data-tip=${label}
        @pointerdown=${this.beginBookmarkPress} @pointerup=${this.cancelBookmarkPress} @pointercancel=${this.cancelBookmarkPress}
        @pointermove=${(event: PointerEvent) => {
          const press = this.bookmarkPress;
          if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) this.cancelBookmarkPress(event);
        }}
        @contextmenu=${(event: PointerEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (this.bookmarkPress || event.pointerType === "touch") this.suppressBookmarkTap = true;
          this.cancelBookmarkPress();
          this.showBookmarkHistory(event.currentTarget as HTMLButtonElement);
        }}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          this.showBookmarkHistory(event.currentTarget as HTMLButtonElement);
        }}
        @click=${(event: MouseEvent) => {
          if (this.suppressBookmarkTap && event.detail !== 0) { this.suppressBookmarkTap = false; return; }
          this.closeBookmarkHistory?.();
          void this.setBookmark(here ? null : this.page);
        }}><sc-icon name="qr-bookmark"></sc-icon></button>
      ${pinned && !here ? html`<button class="qr-bookmark-go" aria-label=${`Go to bookmarked page, ${pinned}`} data-tip="Go to bookmarked page" @click=${() => this.goToPage(pinned)}>${pinned}</button>` : nothing}
    </div>`;
  }

  // Tanzil's terms ask for its name and a link wherever the text is shown;
  // they sit at the foot of the reading settings.
  private credits() {
    return html`<div class="qr-credits">
      <span>Text: <a href="https://tanzil.net" target="_blank" rel="noopener">Tanzil Project</a>, <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noopener">CC BY 3.0</a></span>
      <span>Translations via <a href="https://tanzil.net/trans/" target="_blank" rel="noopener">Tanzil</a>: Saheeh International (English), Diyanet İşleri (Turkish), A. S. F. Bubenheim and N. Elyas (German)</span>
      <span>Recitation: <a href="https://everyayah.com" target="_blank" rel="noopener">EveryAyah</a></span>
      <span>Script: KFGQPC Hafs, King Fahd Complex</span>
      <span>Printed mushaf: QCF page fonts, King Fahd Complex, via <a href="https://quran.foundation" target="_blank" rel="noopener">Quran Foundation</a></span>
      <span>Tajweed: <a href="https://github.com/cpfair/quran-tajweed" target="_blank" rel="noopener">quran-tajweed by Collin Fair</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a></span>
    </div>`;
  }

  private reader() {
    const overview = this.overview!;
    const isPage = this.view === "page";
    const segs = isPage ? this.segments(this.page) : [];
    const ready = isPage ? segs.length > 0 && segs.every(seg => this.texts.has(seg.s)) : this.texts.has(this.surahNo);
    if (!ready) return html`<div class="qr-loading" role="status">${this.opening ? "Opening…" : "Choose a surah."}</div>`;
    // A page holding several surahs names one: the surah he is reading on it
    // (it follows his scrolling), or else the one the page starts in.
    const names = isPage ? segs.map(seg => overview.surahs[seg.s - 1]!.name) : [];
    const shownNo = (segs.find(seg => seg.s === this.hereSurah) ?? segs[0])?.s, shown = shownNo ? overview.surahs[shownNo - 1]!.name : "";
    const meta = this.meta(this.surahNo)!;
    const prev = overview.surahs[this.surahNo - 2], next = overview.surahs[this.surahNo];
    return html`<div class="qr-reader-head">
        <button class="qr-icon-button qr-back" aria-label="Browse" data-tip="Browse" @click=${() => { this.commitNote(); this.showList = true; }}><sc-icon name="lucide-arrow-left"></sc-icon></button>
        ${this.listHidden ? this.listToggle() : nothing}
        <div class="qr-reader-title">${this.controls(c => c.lang)}
          <h2 title=${isPage ? names.join(", ") : nothing}><button type="button" class="qr-title-search" aria-haspopup="dialog"
            aria-expanded="false" @click=${(event: MouseEvent) => this.openHeaderSearch(event.currentTarget as HTMLButtonElement)}>
            ${isPage ? shown : `${meta.n}. ${meta.name}`}</button></h2>
          ${isPage ? nothing : html`<span>· ${meta.english} · ${meta.type}</span>`}${this.controls(c => c.play)}
        </div>
        ${this.controls(c => html`${c.pager}${c.bookmark}<div class="qr-head-controls">${c.mic}${c.notes}${c.gear}</div>`)}
      </div>
      <div class="qr-reader-main">
      <div class="qr-reader-scroll qr-scroll" @wheel=${this.markUserScroll} @touchstart=${this.passive.start} @touchmove=${this.passive.move} @touchend=${this.onSwipeEnd} @touchcancel=${this.onSwipeEnd} @pointerdown=${this.markUserScroll} @keydown=${this.markUserScroll} @scroll=${this.onReaderScroll}>
        <div class="qr-page ${isPage ? "is-mushaf" : ""}">
          ${isPage ? this.mushafPage() : html`${this.surahOpening(this.surahNo)}
            ${this.texts.get(this.surahNo)!.ayahs.map(ayah => this.ayahCard(this.surahNo, ayah))}
            <nav class="qr-next" aria-label="Other surahs">
              ${prev ? html`<button @click=${() => void this.goTo({ s: prev.n, a: 1 })}><sc-icon name="lucide-arrow-left"></sc-icon><span>${prev.n}. ${prev.name}</span></button>` : html`<span></span>`}
              ${next ? html`<button @click=${() => void this.goTo({ s: next.n, a: 1 })}><span>${next.n}. ${next.name}</span><sc-icon name="lucide-arrow-right"></sc-icon></button>` : nothing}
            </nav>`}
        </div>
      </div>
      ${this.sheet()}
      ${this.settingsOpen ? this.settingsPage() : nothing}
      ${this.listenPanel()}
      </div>`;
  }

  override render() {
    const view = this.showList ? "list" : "reader";
    const tip = this.tip;
    return html`<div class="qr-root" @pointerover=${this.onTipOver} @pointerout=${this.onTipOut} @pointerdown=${() => { if (this.tip) this.tip = null; }}
        @focusin=${this.onTipFocus} @focusout=${() => { if (this.tip) this.tip = null; }}>
      ${this.error ? html`<div class="qr-message" role="alert"><span>${this.error}</span>
        ${this.overview ? html`<button aria-label="Dismiss" @click=${() => { this.error = ""; }}><sc-icon name="lucide-x"></sc-icon></button>` : html`<button @click=${() => void this.load()}>Retry</button>`}</div>` : nothing}
      ${this.loading && !this.overview ? html`<div class="qr-loading" role="status">Opening the Quran…</div>`
        : this.overview ? html`<div class="qr-body" data-view=${view} data-list=${this.listHidden ? "hidden" : "shown"}>
          <div class="qr-list-pane" @keydown=${this.onListKey}>${this.list()}</div>
          <div class="qr-divider" aria-hidden="true"></div>
          <div class="qr-reader" @keydown=${(e: KeyboardEvent) => {
            if (e.key !== "Escape" || this.editing !== null) return;
            if (this.listen === "listening" || this.listen === "following") this.stopListening(); else if (this.choices) this.choices = null; else if (this.settingsOpen) this.settingsOpen = false; else if (this.notesOpen) this.notesOpen = false; else if (this.selected !== null) this.selected = null;
          }}>${this.reader()}</div>
        </div>` : nothing}
      ${this.verseMenu()}${this.surahMenuView()}${this.langMenuView()}
      <div class="qr-toasts">${this.bookmarkToastView()}
        <div role="status">${this.noteToast ? html`<div class="qr-toast">${this.noteToast}</div>` : nothing}</div>
      </div>
      ${tip ? html`<div class="qr-tip ${tip.below ? "is-below" : ""}" role="tooltip" style=${styleMap({ left: `${tip.left}px`, top: `${tip.top}px` })}>${tip.text}</div>` : nothing}
    </div>`;
  }
}
