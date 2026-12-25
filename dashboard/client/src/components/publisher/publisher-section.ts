// Publisher right-pane panel (owner only). LinkedIn content with TOPICS
// (stored as "verticals": own audience, voice, language, weekly target).
// Layout follows Notes: a sidebar (pipeline stages, topics, library,
// settings) beside the list when the pane is wide; sidebar, then list with a
// back button when it's narrow. Each draft goes through an edit/approve gate,
// then the posting leg (n8n webhook → LinkedIn, or copy and post by hand).
//
// Drafts generate server-side (publisher-fill.ts, claude -p + WebSearch) only
// when the owner asks; the 5s poll picks them up. There is no auto-drafting.

import { html, nothing } from "lit";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { DragReorderController } from "@/lib/drag-reorder-controller";
import "./publisher-editor";
import "@/components/finance/finance-chart";
import type { ChartConfiguration } from "chart.js";
import { manaStore } from "@/store/mana-store";
import "@/components/ui/sc-dialog";
import { PILLAR_LABEL as FORMAT_LABEL } from "./publisher-editor";
import { HEADLINE_KEY } from "./linkedin-preview";
import { toast, confirmDialog, type ToastDetail, type ConfirmRequest } from "./publisher-ui";

const SAVED_COPY_KEY = "mana.publisher.copy";
interface SavedCopy {
  login: string;
  data: { verticals?: PublisherVertical[]; drafts?: PublisherDraft[]; webhookConfigured?: boolean; linkedinConfigured?: boolean; linkedin?: PublisherSection["linkedin"] };
}
import type { TopicInsights } from "@shared/lib/publisher-insights";
import { nextFreeSlot, ownerWeekStart } from "@shared/lib/publisher-week";
import { PICKED_TEXT } from "@/components/ui/picked-text";

const WIDE_MIN = 640;
const NAV_MIN = 176;
const NAV_MAX = 400;
const NAV_DEFAULT = 224;
const icon = (n: string, cls = "w-4 h-4") => html`<sc-icon name="lucide-${n}" class=${cls}></sc-icon>`;

// Publisher's sidebar is its stages across every topic (2026-12-06): Drafts (with what's scheduled at its
// top, only when something is) and Published, then Results. Topics are a filter over those lists, shown once there are
// two, and their settings sit behind a gear and on the Topics page. Drafts is the home.
type DraftColumn = "Title" | "Date" | "Topic";
type Stage = "draft" | "scheduled" | "posted";
const STAGES: Array<{ key: Stage; label: string; icon: string }> = [
  { key: "draft", label: "Drafts", icon: "file-text" },
  { key: "scheduled", label: "Scheduled", icon: "clock" },
  { key: "posted", label: "Published", icon: "send" },
];

/** Which pipeline stage a draft shows under. Scheduled = approved with a time,
 * or going out right now ('posting'). Approved without a time (a post Mana
 * couldn't send, to copy by hand) sits in Drafts. */
function stageOf(d: { status: string; scheduled_at: number | null }): Stage | null {
  if (d.status === "posting") return "scheduled";
  if (d.status === "approved") return d.scheduled_at ? "scheduled" : "draft";
  return d.status === "draft" || d.status === "posted" ? d.status : null;
}

const nowSec = () => Math.floor(Date.now() / 1000);
const fmtWhen = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });


interface PublisherVertical {
  id: number;
  name: string;
  audience: string | null;
  offer: string | null;
  voice_samples: string | null;
  proofs: string | null;
  opinions: string | null;
  language: string;
  formality: string;
  cta: string | null;
  extra: string | null;
  goal: string | null;
  image_enabled: number;
  image_style: string | null;
  image_dna: string | null;
  image_ref_url: string | null;
  posts_per_week: number;
  draft_hour: number;
  draft_days: string | null;
  enabled: number;
}

interface PublisherDraft {
  id: number;
  vertical_id: number | null;
  pillar: "proof" | "teach" | "take" | "story";
  format: string | null; // null/'post' = LinkedIn post; 'yt_script' = YouTube script
  body: string;
  source_url: string | null;
  source_note: string | null;
  status: "draft" | "approved" | "posting" | "posted" | "discarded";
  research: string | null;
  hooks: string | null; // JSON array of alternate opening lines
  proof_ids: string | null; // JSON array of proof ids the post stands on
  claim_check: string | null; // JSON verdict of the claims judge
  scheduled_at: number | null; // unix seconds; posts itself then
  posting_started_at: number | null; // set while LinkedIn has it
  first_comment: string | null; // posted as a comment right after the post
  hook_used: string | null; // the first line as it went out
  image_prompt: string | null;
  image_url: string | null;
  post_url: string | null;
  post_urn: string | null;
  metrics_synced_at: number | null; // set when metrics came from LinkedIn's API, not by hand
  impressions: number | null;
  reactions: number | null;
  comments: number | null;
  leads: number | null;
  created_at: number;
  posted_at: number | null;
}

// The three numbers that matter (2026-12-06), read off LinkedIn by the clipper. Leads aren't shown any more.
const METRIC_KEYS = ["impressions", "reactions", "comments"] as const;
type MetricKey = (typeof METRIC_KEYS)[number];

interface ResearchTrail {
  queries?: string[];
  items?: Array<{ title?: string; url?: string; note?: string }>;
}

const PILLAR_LABEL: Record<PublisherDraft["pillar"], string> = {
  proof: "Case study",
  teach: "How-to",
  take: "Opinion",
  story: "Story",
};

const PILLAR_CLS: Record<PublisherDraft["pillar"], string> = {
  proof: "bg-emerald-500/10 text-emerald-600",
  teach: "bg-sky-500/10 text-sky-600",
  take: "bg-amber-500/10 text-amber-600",
  story: "bg-pink-500/10 text-pink-600",
};

// YouTube scripts get their own chip instead of the pillar's — the format is
// the thing you need to see at a glance in a mixed queue.
const isScript = (d: PublisherDraft): boolean => d.format === "yt_script";
const SCRIPT_CLS = "bg-violet-500/10 text-violet-600";

// Wizard steps — one question per screen (Learn-intake pattern). Name first
// (it's the tab label); voice samples get the strong push because they're
// the anti-slop lever.
// A new topic asks three things, then language. The rest (what readers get,
// views, call to action, notes) lives under "More" in the topic's settings.
const WIZARD_STEPS = [
  { key: "name", q: "Name this topic.", hint: "Shows in the sidebar, e.g. \"Voice agents\" or \"EDU APAC\"", required: true },
  { key: "audience", q: "Who are you writing for?", hint: "People, interests or roles, e.g. clinic owners in DACH who still book by phone", required: true },
  { key: "goal", q: "What should posting about this get you?", hint: "One concrete outcome, e.g. \"2 demo calls a month\"", required: false },
] as const;
type WizardKey = "name" | "goal" | "audience" | "offer" | "opinions" | "cta" | "extra";
const EMPTY_WIZARD: Record<WizardKey, string> = { name: "", goal: "", audience: "", offer: "", opinions: "", cta: "", extra: "" };

// Image styles. Each one's recipe lives on the server (IMAGE_PRESETS in
// lib/publisher-images.ts, from the 2026-10-20 research). The topic picks the
// default; the image row can pick another for one image. The topic's "style
// DNA" is brand notes (palette, motifs) added to every image prompt. The older
// free styles (pixel art, cartoon, isometric, 3D, flat, infographic) were
// replaced on 2026-10-20; a topic still set to one keeps it until changed.
// A tiny sketch of each style for the picker, so the names mean something.
/** LinkedIn's way (2026-12-06): "5h", then "1d" to "7d", then the date; the year only when it isn't this one. */
function ago(sec: number, now = Date.now()): string {
  const h = Math.floor((now - sec * 1000) / 3_600_000);
  if (h < 1) return "now";
  if (h < 24) return `${h}h`;
  if (h < 8 * 24) return `${Math.floor(h / 24)}d`;
  const at = new Date(sec * 1000);
  return at.toLocaleDateString(undefined, at.getFullYear() === new Date(now).getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

const MAX_REFS = 4;
/** A topic's reference images from the stored value: one URL (older topics) or a JSON list. */
function refList(stored: string | null | undefined): string[] {
  if (!stored) return [];
  if (!stored.trim().startsWith("[")) return [stored];
  try { const l = JSON.parse(stored) as unknown; return Array.isArray(l) ? l.filter((u): u is string => typeof u === "string") : []; } catch { return []; }
}

@customElement("publisher-section")
export class PublisherSection extends TailwindElement {
  /** The app hugs the pane divider while chat is visible; full-width mode centres it. */
  @property({ type: Boolean }) chatOpen = false;
  @state() private verticals: PublisherVertical[] = [];
  @state() private drafts: PublisherDraft[] = [];
  @state() private webhookConfigured = false;
  @state() private linkedinConfigured = false; // Member Post Analytics token is set → auto-sync available
  @state() private loading = true;
  // Painted from the copy this browser saved last time; the server hasn't
  // answered yet. Drafts open only once it has, so stale text is never edited.
  @state() private fromCopy = false;
  // null = all topics. Stored as "0" so a cleared filter survives reloads.
  @state() private activeVerticalId: number | null = ((): number | null => {
    try {
      const v = Number(localStorage.getItem("cockpit.publisher_vertical"));
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch { return null; }
  })();
  // Not remembered: Publisher opens on Drafts. "scheduled" is never a list of its own; it sits atop Drafts.
  @state() private draftSort: { column: DraftColumn; descending: boolean } | null = null;
  @state() private stage: Stage = "draft";
  @state() private view: "queue" | "wizard" | "settings" | "editor" | "results" | "post" | "topics" = "queue";
  @state() private postId: number | null = null; // the published post open in the page
  private wizardFrom: "queue" | "topics" = "queue"; // where Back from topic settings goes
  @state() private wide = true;
  @state() private navOpen = false; // narrow pane only: sidebar shown instead of the list
  // Sidebar: width (drag its edge), hidden (wide panes only), collapsed groups.
  @state() private navWidth = ((): number => {
    try { const w = Number(localStorage.getItem("cockpit.publisher_nav_width")); return w >= NAV_MIN && w <= NAV_MAX ? w : NAV_DEFAULT; } catch { return NAV_DEFAULT; }
  })();
  @state() private navHidden = ((): boolean => { try { return localStorage.getItem("cockpit.publisher_nav_hidden") === "1"; } catch { return false; } })();
  @state() private wizardEditId: number | null = null; // null = creating a new vertical
  @state() private wizardStep = 0;
  @state() private wizard: Record<WizardKey, string> = { ...EMPTY_WIZARD };
  @state() private wizardLang = "de";
  @state() private wizardFormality = "du";
  @state() private langOther = false;
  @state() private editPostsPerWeek = 4;
  @state() private editImageDna = "";
  @state() private editImageRefs: string[] = []; // the topic's style reference images (stored as a JSON list)
  @state() private imaging: number[] = []; // drafts with an image being generated (server truth)
  @state() private improving: number[] = []; // drafts with an Improve it pass running, the editor's or chat's (server truth)
  @state() private imageErrors: Record<number, string> = {};
  private toldImageErrors = new Set<string>(); // errors already shown as a toast
  private started = false; // the first poll only notes old errors, it doesn't toast them
  @state() private imagePromptFor: Record<number, string> = {}; // the image row's own prompt, per draft (empty: Mana picks)
  @state() private describingFor: number | null = null; // the draft whose "Describe the image" pop-up is open
  @state() private libraryFor: number | null = null; // media library open, picking an image for this draft
  @state() private saving = false;
  @state() private editingId: number | null = null;
  @state() private editBody = "";
  @state() private composing = false; // the editor is open on a new, unsaved post
  @state() private editorId: number | null = null; // draft open in the editor
  private createdId: number | null = null; // a post the editor just created, before the list has it
  @state() private twoCol = true; // editor: text and preview side by side
  @state() private aiTopicId: number | null = null; // topic of the draft Mana is writing for New post
  @state() private aiStartedAt: number | null = null; // a requested draft opens in the editor when it lands
  @state() private aiError = ""; // why the last requested draft failed, from the server
  @state() private generating = false;
  @state() private genStartedAt: number | null = null;
  private genTicker: ReturnType<typeof setInterval> | null = null; // 1s re-render for the elapsed counter
  @state() private webhookUrl = "";
  @state() private webhookSecret = "";
  @state() private linkedinToken = "";
  @state() private linkedin: { hasApp: boolean; connected: boolean; name: string | null; expiresAt: number | null; redirectUrl: string } | null = null;
  @state() private liClientId = "";
  @state() private liClientSecret = "";
  @state() private liSaving = false;
  @state() private showLegacy = false;
  @state() private postUrlForId: number | null = null; // posted draft with the "paste post URL" input open
  @state() private postUrlDraft = "";
  @state() private syncingId: number | null = null;
  @state() private copiedId: number | null = null;
  @state() private researchOpenId: number | null = null; // draft whose research trail is expanded
  @state() private toastMsg: ToastDetail | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  @state() private ask: ConfirmRequest | null = null; // the open confirm dialog
  @state() private insights: TopicInsights[] | null = null; // per topic, from /api/publisher/insights
  @state() private resultsRange: "30" | "90" | "all" = "all"; // Results' period, top right
  @state() private postPreviewMode: "mobile" | "desktop" = "desktop"; // the published post page's preview
  @state() private metricsForId: number | null = null; // posted draft with the metrics editor open
  @state() private metricsDraft: Record<MetricKey, string> = { impressions: "", reactions: "", comments: "" };

  private poll: ReturnType<typeof setInterval> | null = null;
  private resizeObs?: ResizeObserver;
  private topicDrag = new DragReorderController(this, {
    type: "text/x-publisher-topic",
    onReorder: (id, index) => this.reorderTopic(id, index),
  });
  // Fields the user has typed into since opening the edit form. The live
  // merge (chat-driven set-vertical → form) never overwrites these.
  private dirtyFields = new Set<string>();

  override connectedCallback(): void {
    super.connectedCallback();
    this.paintSavedCopy();
    void this.refresh();
    this.resizeObs = new ResizeObserver(() => {
      const wide = this.clientWidth >= WIDE_MIN;
      if (wide !== this.wide) this.wide = wide;
      const twoCol = this.clientWidth >= 1100;
      if (twoCol !== this.twoCol) this.twoCol = twoCol;
    });
    this.resizeObs.observe(this);
    this.addEventListener("publisher-toast", this.onToast);
    this.addEventListener("publisher-confirm", this.onConfirm);
    this.viewKey = ""; // a fresh mount reports what's open again
    this.addEventListener("publisher-refresh", this.onRefreshRequest);
    document.addEventListener("notif-navigate", this.onNotifNavigate);
    // Chat changed a draft: its ops arrive in this tab as ops-event, a background
    // pass (chat's improve) as publisher-live. Either way, refetch now; the
    // poll sleeps while the editor is open.
    document.addEventListener("ops-event", this.onOutsideChange);
    document.addEventListener("publisher-live", this.onOutsideChange);
    this.poll = setInterval(() => {
      const queueIdle = this.view === "queue" && this.editingId === null && this.metricsForId === null && this.postUrlForId === null
        && !this.composing && !this.topicDrag.active;
      // The edit form also stays live — chat-side set-vertical lands in it.
      const editingVertical = this.view === "wizard" && this.wizardEditId != null;
      const waitingForAi = this.aiStartedAt !== null;
      const waitingForImage = this.imaging.length > 0 || this.improving.length > 0;
      if (queueIdle || editingVertical || waitingForAi || waitingForImage) void this.refresh();
    }, 5000);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    void this.flushTopicSave();
    if (this.poll) clearInterval(this.poll);
    if (this.genTicker) clearInterval(this.genTicker);
    this.resizeObs?.disconnect();
    this.removeEventListener("publisher-toast", this.onToast);
    this.removeEventListener("publisher-confirm", this.onConfirm);
    this.removeEventListener("publisher-refresh", this.onRefreshRequest);
    document.removeEventListener("notif-navigate", this.onNotifNavigate);
    document.removeEventListener("ops-event", this.onOutsideChange);
    document.removeEventListener("publisher-live", this.onOutsideChange);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.ask?.resolve(false);
  }

  private onToast = (e: Event): void => {
    e.stopPropagation();
    this.toastMsg = (e as CustomEvent<ToastDetail>).detail;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toastMsg = null; }, this.toastMsg.action ? 8000 : 5000);
  };

  private onConfirm = (e: Event): void => {
    e.stopPropagation();
    const req = (e as CustomEvent<ConfirmRequest>).detail;
    req.handled = true;
    this.ask?.resolve(false);
    this.ask = req;
    void this.updateComplete.then(() => requestAnimationFrame(() => this.querySelector<HTMLButtonElement>("[data-dialog-default]")?.focus()));
  };

  // A Publisher notification tapped while the pane is already open (the
  // numbers reminder): to Results, where the posts waiting for numbers are
  // listed first. Never pulls him out of a draft or a form.
  private onNotifNavigate = (e: Event): void => {
    if ((e as CustomEvent<{ mode?: string }>).detail?.mode !== "publisher") return;
    if (this.view === "editor" || this.view === "wizard") return;
    this.openResults();
  };

  private onOutsideChange = (): void => { void this.refresh(); };

  // An Undo from a toast: refresh, and show the stage the post went back to.
  private onRefreshRequest = (e: Event): void => {
    const stage = (e as CustomEvent<{ stage?: Stage }>).detail?.stage;
    if (stage && this.view === "queue") this.setStage(stage);
    void this.refresh();
  };

  private answer(ok: boolean): void {
    const req = this.ask;
    this.ask = null;
    req?.resolve(ok);
  }

  private renderToast() {
    const t = this.toastMsg;
    if (!t) return nothing;
    return html`
      <div class="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100%-2rem)] flex items-center gap-3 px-4 py-2 rounded-xl ${t.tone === "error" ? "bg-red-600" : "bg-ink"} text-surface text-sm shadow-lg" role="status">
        <span class="min-w-0">${t.text}</span>
        ${t.action ? html`<button type="button" class="shrink-0 font-semibold hover:underline"
          @click=${() => { const run = t.action!.run; this.toastMsg = null; run(); }}>${t.action.label}</button>` : nothing}
      </div>`;
  }

  // Rendered only while asking, so a dialog closed by Escape never lingers half-open.
  private renderDialog() {
    const a = this.ask;
    if (!a) return nothing;
    const tone = a.tone === "danger" ? "bg-red-600" : a.tone === "warning" ? "bg-amber-500" : "bg-accent";
    return html`
      <sc-dialog open label=${a.title}
        @sc-hide=${() => this.answer(false)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape") { e.preventDefault(); this.answer(false); }
          else if (e.key === "Enter" && a.confirm && !(e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); this.answer(true); }
        }}>
        ${a.body ? html`<p class="text-sm text-muted leading-snug">${a.body}</p>` : nothing}
        ${a.items?.length ? html`<ul class="mt-2 space-y-1 text-sm text-ink list-disc pl-5">${a.items.map((i) => html`<li>${i}</li>`)}</ul>` : nothing}
        <div slot="footer" class="flex items-center justify-end gap-2">
          <button type="button" class="px-3 py-1.5 text-sm rounded-lg text-muted hover:text-ink hover:bg-hover" ?data-dialog-default=${!a.confirm}
            @click=${() => this.answer(false)}>${a.cancel ?? (a.confirm ? "Cancel" : "Close")}</button>
          ${a.confirm ? html`<button type="button" data-dialog-default class="px-3 py-1.5 text-sm rounded-lg font-semibold text-white hover:opacity-90 ${tone}"
            @click=${() => this.answer(true)}>${a.confirm}</button>` : nothing}
        </div>
      </sc-dialog>`;
  }

  private setVertical(id: number | null): void {
    this.activeVerticalId = id;
    this.composing = false;
    this.editingId = null;
    this.view = "queue";
    this.navOpen = false;
    try { localStorage.setItem("cockpit.publisher_vertical", String(id ?? 0)); } catch {}
  }

  private setStage(s: Stage): void {
    this.stage = s === "scheduled" ? "draft" : s;
    this.postId = null;
    this.metricsForId = null;
    this.view = "queue";
    this.navOpen = false;
  }

  /** A published post, open in the page; Back returns to Published. */
  private openPost(id: number): void {
    this.postId = id;
    this.metricsForId = null;
    this.view = "post";
    this.navOpen = false;
  }

  // The filter only means something with two topics: with one (or a deleted pick) it falls back to all.
  override willUpdate(changed: Map<string, unknown>): void {
    super.willUpdate(changed);
    if (this.activeVerticalId === null) return;
    if (this.verticals.length < 2 || !this.verticals.some((v) => v.id === this.activeVerticalId)) this.activeVerticalId = null;
  }

  /** Times already taken by a scheduled post, any topic. */
  private takenTimes(exceptId?: number): number[] {
    return this.drafts.filter((d) => (d.status === "approved" || d.status === "posting") && d.scheduled_at && d.id !== exceptId).map((d) => d.scheduled_at!);
  }

  private postedThisWeek(v: PublisherVertical): number {
    const since = ownerWeekStart(nowSec()); // the owner's ISO week, like Results and weekly_review
    return this.drafts.filter((d) => d.vertical_id === v.id && d.status === "posted" && (d.posted_at ?? 0) >= since).length;
  }

  // Drop a topic at `index` in the sidebar: reorder at once, then save.
  private async reorderTopic(id: number, index: number): Promise<void> {
    const from = this.verticals.findIndex((v) => v.id === id);
    if (from < 0) return;
    const next = [...this.verticals];
    const [moved] = next.splice(from, 1);
    next.splice(from < index ? index - 1 : index, 0, moved!);
    if (next.every((v, i) => v.id === this.verticals[i]?.id)) return;
    this.verticals = next;
    await fetch("/api/publisher/verticals/order", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: next.map((v) => v.id) }),
    });
  }

  private async deleteTopic(v: PublisherVertical): Promise<void> {
    const n = this.drafts.filter((d) => d.vertical_id === v.id).length;
    const ok = await confirmDialog(this, {
      title: `Delete ${v.name}?`,
      body: `${n ? `Its ${n} post${n === 1 ? "" : "s"} go with it. ` : ""}This can't be undone. Anything already on LinkedIn stays there, and its proof and voice samples stay as general items.`,
      confirm: "Delete topic", tone: "danger",
    });
    if (!ok) return;
    const r = await fetch(`/api/publisher/verticals/${v.id}?drafts=delete`, { method: "DELETE" });
    if (!r.ok) { toast(this, "Couldn't delete the topic. Try again.", { tone: "error" }); return; }
    if (this.activeVerticalId === v.id) this.setVertical(null);
    await this.refresh();
    toast(this, `Deleted ${v.name}`);
  }

  private openCompose(): void {
    this.navOpen = false;
    this.editorId = null;
    this.composing = true;
    if (this.aiStartedAt === null) this.aiError = "";
    this.view = "editor";
  }

  private openEditor(id: number): void {
    if (this.fromCopy) { toast(this, "Still fetching the latest version of this post. Try again in a moment."); return; }
    this.navOpen = false;
    this.composing = false;
    this.editorId = id;
    this.view = "editor";
  }

  /** Back from the editor: its unsaved edits are saved first (never a
   * prompt). A failed save keeps it open once; Back again leaves. */
  private async closeEditor(): Promise<void> {
    const editor = this.querySelector("publisher-editor");
    if (editor && !(await editor.beforeClose())) {
      toast(this, "Couldn't save your last edit.", { tone: "error", action: { label: "Leave anyway", run: () => this.leaveEditor() } });
      return;
    }
    this.leaveEditor();
  }

  /** After an editor action: leave the editor and show the stage the post moved to. */
  private follow(stage: Stage): void {
    this.leaveEditor();
    this.setStage(stage);
  }

  private leaveEditor(): void {
    this.composing = false;
    this.editorId = null;
    this.createdId = null;
    this.view = "queue";
    void this.refresh();
  }

  // When the draft Mana was asked to write lands, open it in the editor
  // (still on the empty New post, or back on the list).
  private pickUpAiDraft(): void {
    if (this.aiStartedAt === null || this.generating) return;
    const since = Math.floor(this.aiStartedAt / 1000) - 5;
    const fresh = this.drafts.filter((d) => d.created_at >= since && d.vertical_id === this.aiTopicId).sort((a, b) => b.created_at - a.created_at)[0];
    if (fresh) {
      this.aiStartedAt = null;
      if ((this.view === "editor" && this.composing) || this.view === "queue") this.openEditor(fresh.id);
    } else if (Date.now() - this.aiStartedAt > 8 * 60 * 1000) {
      this.aiStartedAt = null;
    }
  }

  // The far server can take seconds to answer, or hang for a minute on a bad
  // link. Show the list as it was last time meanwhile, for the same person only.
  private paintSavedCopy(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_COPY_KEY) || "null") as SavedCopy | null;
      if (!saved || saved.login !== localStorage.getItem("mana.api.login")) return;
      this.verticals = saved.data.verticals ?? [];
      this.drafts = saved.data.drafts ?? [];
      this.webhookConfigured = saved.data.webhookConfigured ?? false;
      this.linkedinConfigured = saved.data.linkedinConfigured ?? false;
      this.linkedin = saved.data.linkedin ?? null;
      this.fromCopy = true;
      this.loading = false;
    } catch { /* no copy: wait for the server as before */ }
  }

  private async refresh(): Promise<void> {
    try {
      const r = await fetch("/api/publisher");
      if (r.ok) {
        const text = await r.text();
        try {
          const login = localStorage.getItem("mana.api.login");
          if (login && text.length < 300_000) localStorage.setItem(SAVED_COPY_KEY, JSON.stringify({ login, data: JSON.parse(text) }));
        } catch { /* storage full or blocked: the copy is a nicety */ }
        this.fromCopy = false;
        const data = JSON.parse(text) as {
          verticals: PublisherVertical[]; drafts: PublisherDraft[]; webhookConfigured: boolean; linkedinConfigured?: boolean; generating?: boolean;
          draftError?: { at: number; message: string } | null;
          imaging?: number[]; imageErrors?: Record<number, string>; improving?: number[];
          linkedin?: PublisherSection["linkedin"];
        };
        this.linkedin = data.linkedin ?? null;
        const wasImaging = this.imaging;
        this.imaging = data.imaging ?? [];
        this.improving = data.improving ?? [];
        this.imageErrors = data.imageErrors ?? {};
        // A failed image says so once, as a toast that goes away.
        for (const [id, msg] of Object.entries(this.imageErrors)) {
          const key = `${id}:${msg}`;
          if (!this.toldImageErrors.has(key)) { this.toldImageErrors.add(key); if (this.started) toast(this, `The image didn't come: ${msg}`, { tone: "error" }); }
        }
        this.started = true;
        if (wasImaging.some((id) => !this.imaging.includes(id))) void import("../notes/notes-media").then((m) => m.forgetMediaCache());
        this.verticals = data.verticals;
        this.drafts = data.drafts;
        this.webhookConfigured = data.webhookConfigured;
        this.linkedinConfigured = data.linkedinConfigured ?? false;
        this.setGenerating(data.generating ?? false);
        if (this.view === "results") void this.loadInsights();
        // The draft we asked for failed: stop waiting and say why.
        if (this.aiStartedAt !== null && data.draftError && data.draftError.at >= this.aiStartedAt && !data.generating) {
          this.aiStartedAt = null;
          this.aiError = data.draftError.message;
        }
        this.pickUpAiDraft();
        if (this.view === "wizard" && this.wizardEditId != null) {
          const v = this.verticals.find((x) => x.id === this.wizardEditId);
          if (v) this.mergeServerIntoForm(v);
        }
        this.loading = false; // stays true through a failed fetch, so a restart doesn't flash the empty state
      }
    } catch {}
  }

  // Generation progress: server truth (is a claude pass in flight?) with a
  // short local grace after clicking, so the indicator appears instantly and
  // survives until the draft actually lands.
  private setGenerating(server: boolean): void {
    const justClicked = this.genStartedAt !== null && Date.now() - this.genStartedAt < 8000;
    const next = server || justClicked;
    if (next && !this.generating) {
      if (this.genStartedAt === null) this.genStartedAt = Date.now();
      if (!this.genTicker) this.genTicker = setInterval(() => this.requestUpdate(), 1000);
    }
    if (!next && this.generating) {
      this.genStartedAt = null;
      if (this.genTicker) { clearInterval(this.genTicker); this.genTicker = null; }
    }
    this.generating = next;
  }

  private genStatusText(): string {
    const sec = this.genStartedAt ? Math.floor((Date.now() - this.genStartedAt) / 1000) : 0;
    const stage = sec < 40
      ? "searching what your buyers are talking about"
      : sec < 100
        ? "reading sources + writing the draft"
        : "still writing — long research pass";
    return `${stage}… ${sec}s (typically 60–120s)`;
  }

  // Chat (set-vertical) and the form can both write config. Fresh server
  // values flow into every field the user hasn't touched this session, so
  // "tell the agent, watch the form fill in" works without a refresh.
  private mergeServerIntoForm(v: PublisherVertical): void {
    const server: Record<WizardKey, string> = {
      name: v.name,
      goal: v.goal ?? "",
      audience: v.audience ?? "",
      offer: v.offer ?? "",
      opinions: v.opinions ?? "",
      cta: v.cta ?? "",
      extra: v.extra ?? "",
    };
    let next = this.wizard;
    let changed = false;
    for (const k of Object.keys(server) as WizardKey[]) {
      if (!this.dirtyFields.has(k) && server[k] !== next[k]) {
        if (!changed) next = { ...next };
        next[k] = server[k];
        changed = true;
      }
    }
    if (changed) this.wizard = next;
    if (!this.dirtyFields.has("language") && v.language !== this.wizardLang) this.wizardLang = v.language;
    if (!this.dirtyFields.has("formality") && v.formality !== this.wizardFormality) this.wizardFormality = v.formality;
    if (!this.dirtyFields.has("posts_per_week") && v.posts_per_week !== this.editPostsPerWeek) this.editPostsPerWeek = v.posts_per_week;
  }

  // ── wizard (create or edit a vertical) ──────────────────────────────────

  private openWizard(vertical?: PublisherVertical): void {
    void this.flushTopicSave();
    this.wizardFrom = this.view === "topics" ? "topics" : "queue";
    if (vertical) {
      this.wizardEditId = vertical.id;
      this.wizard = {
        name: vertical.name,
        goal: vertical.goal ?? "",
        audience: vertical.audience ?? "",
        offer: vertical.offer ?? "",
        opinions: vertical.opinions ?? "",
        cta: vertical.cta ?? "",
        extra: vertical.extra ?? "",
      };
      this.wizardLang = vertical.language;
      this.wizardFormality = vertical.formality;
      this.editPostsPerWeek = vertical.posts_per_week;
      this.editImageDna = vertical.image_dna || "";
      this.editImageRefs = refList(vertical.image_ref_url);
    } else {
      this.wizardEditId = null;
      this.wizard = { ...EMPTY_WIZARD };
      this.wizardLang = "de";
      this.wizardFormality = "du";
      this.editPostsPerWeek = 3;
      this.editImageDna = "";
      this.editImageRefs = [];
    }
    this.dirtyFields = new Set();
    this.wizardStep = 0;
    this.view = "wizard";
    this.navOpen = false;
    void this.updateComplete.then(() => this.renderRoot?.querySelector<HTMLTextAreaElement>(".wizard-input")?.focus());
  }

  // Topic settings save themselves: every edit schedules a save a second later
  // and confirms with a toast. Leaving the form saves anything still pending.
  private topicSaveTimer: ReturnType<typeof setTimeout> | null = null;

  override updated(changed: Map<string, unknown>): void {
    super.updated?.(changed);
    this.reportView();
    const watched = ["wizard", "wizardLang", "wizardFormality", "editPostsPerWeek", "editImageDna", "editImageRefs"];
    if (this.view !== "wizard" || this.wizardEditId == null || !this.dirtyFields.size) return;
    if (!watched.some((k) => changed.has(k))) return;
    if (this.topicSaveTimer) clearTimeout(this.topicSaveTimer);
    this.topicSaveTimer = setTimeout(() => void this.flushTopicSave(), 1000);
  }

  // What the chat sees as "here": the post open in the editor (its id, so the
  // chat loads it in full), or the list he's looking at.
  private viewKey = "";
  private reportView(): void {
    const d = this.composing ? null : this.drafts.find((x) => x.id === this.editorId) ?? null;
    const topic = (id: number | null) => this.verticals.find((v) => v.id === id)?.name ?? "no topic";
    const summary = d
      ? `Publisher · editing draft#${d.id} (${topic(d.vertical_id)})${d.source_note ? `: "${d.source_note.slice(0, 120)}"` : ""}`
      : this.composing
        ? "Publisher · writing a new post (not saved yet, no draft id)"
        : this.view === "post" && this.postId != null
          ? `Publisher · reading published post draft#${this.postId}`
          : `Publisher · ${this.view === "queue" ? `${STAGES.find((s) => s.key === this.stage)?.label ?? this.stage} list` : this.view}`;
    const key = `${summary}|${d?.id ?? ""}`;
    if (key === this.viewKey) return;
    this.viewKey = key;
    manaStore.getState().setViewContext({ tool: "publisher", summary, item: d?.id ?? null });
  }

  private async flushTopicSave(): Promise<void> {
    if (this.topicSaveTimer) { clearTimeout(this.topicSaveTimer); this.topicSaveTimer = null; }
    const id = this.wizardEditId;
    if (id == null || !this.dirtyFields.size || !this.wizard.name.trim()) return;
    const sent = new Set(this.dirtyFields);
    this.dirtyFields = new Set();
    const payload: Record<string, unknown> = {
      ...this.wizard, language: this.wizardLang.trim() || "en", formality: this.wizardFormality,
      image_dna: this.editImageDna, image_ref_url: this.editImageRefs.length ? JSON.stringify(this.editImageRefs) : null, posts_per_week: this.editPostsPerWeek,
    };
    const r = await fetch(`/api/publisher/verticals/${id}`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    }).catch(() => null);
    if (!r?.ok) {
      for (const k of sent) this.dirtyFields.add(k);
      toast(this, "Couldn't save the topic. Try again.", { tone: "error" });
      return;
    }
    toast(this, "Saved");
    void this.refresh();
  }

  private async closeEditForm(): Promise<void> {
    await this.flushTopicSave();
    this.view = this.wizardFrom;
  }

  private async saveWizard(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      const payload: Record<string, unknown> = { ...this.wizard, language: this.wizardLang, formality: this.wizardFormality };
      payload.image_dna = this.editImageDna;
      payload.image_ref_url = this.editImageRefs.length ? JSON.stringify(this.editImageRefs) : null;
      payload.posts_per_week = this.editPostsPerWeek;
      if (this.wizardEditId != null) {
        await fetch(`/api/publisher/verticals/${this.wizardEditId}`, {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
        });
      } else {
        const r = await fetch("/api/publisher/verticals", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
        });
        if (r.ok) {
          const { id } = (await r.json()) as { id: number };
          this.setVertical(id);
        }
      }
      await this.refresh();
      this.view = "queue";
    } finally {
      this.saving = false;
    }
  }

  // Editing shows everything at once — you need to SEE what's already there.
  // The one-question-per-screen wizard is only for first-time creation.
  /** Language pills plus "Other" for any language he types; Anrede pills only
   * where the language has one (German du/Sie, Turkish sen/siz). */
  private renderLangPills() {
    const known = [["en", "English"], ["tr", "Türkçe"], ["de", "Deutsch"]] as const;
    const lang = this.wizardLang === "de+en" ? "de" : this.wizardLang;
    const isOther = this.langOther || !known.some(([v]) => v === lang);
    const pill = (on: boolean, label: string, pick: () => void) => html`
      <button type="button"
        class="px-3 py-1 rounded-full text-xs border ${on ? "border-ink bg-ink text-surface" : "border-line text-muted hover:text-ink hover:border-ink/40"}"
        @click=${pick}>${label}</button>`;
    const setLang = (v: string) => { this.dirtyFields.add("language"); this.wizardLang = v; };
    const address: [string, string] | null = lang === "de" ? ["Du", "Sie"] : lang === "tr" ? ["Sen", "Siz"] : null;
    const setFormality = (v: string) => { this.dirtyFields.add("formality"); this.wizardFormality = v; };
    // One language per topic, shown as one choice (2026-12-06: "why do I have to see all the languages?").
    const sel = "h-9 px-3 text-sm bg-surface border border-line rounded-lg text-ink focus:outline-none focus:border-ink";
    return html`
      <div class="mt-1 flex flex-wrap items-center gap-2">
        <select aria-label="Language" class=${sel}
          @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v === "other") { this.langOther = true; setLang(""); } else { this.langOther = false; setLang(v); } }}>
          ${known.map(([v, label]) => html`<option value=${v} ?selected=${!isOther && lang === v}>${label}</option>`)}
          <option value="other" ?selected=${isOther}>Other…</option>
        </select>
        ${isOther ? html`<input class="w-40 h-9 px-3 text-sm bg-surface border border-line rounded-lg text-ink focus:outline-none focus:border-ink"
          placeholder="Which language?" maxlength="30" .value=${this.wizardLang}
          @input=${(e: Event) => setLang((e.target as HTMLInputElement).value)} />` : nothing}
      </div>
      ${address ? html`<div class="mt-3">Anrede<div class="mt-1 flex gap-1.5">
        ${pill(this.wizardFormality !== "sie", address[0], () => setFormality("du"))}
        ${pill(this.wizardFormality === "sie", address[1], () => setFormality("sie"))}
      </div></div>` : nothing}`;
  }

  private renderEditForm() {
    const topic = this.verticals.find((v) => v.id === this.wizardEditId);
    const area = (key: WizardKey, label: string, tall = false) => html`
      <label class="block text-xs text-muted">${label}
        <textarea class="mt-1 w-full ${tall ? "h-40" : "h-20"} px-3 py-2 text-sm bg-surface border border-line rounded-lg resize-y focus:outline-none focus:border-ink text-ink"
          .value=${this.wizard[key]}
          @input=${(e: Event) => { this.dirtyFields.add(key); this.wizard = { ...this.wizard, [key]: (e.target as HTMLTextAreaElement).value }; }}
        ></textarea></label>`;
    return html`
      <div class="flex-1 min-h-0 overflow-y-auto p-4">
        <div class="max-w-[40rem] mana-card p-4 space-y-3 mb-24">
          <label class="block text-xs text-muted">Name
            <input type="text" class="mt-1 w-full px-3 py-2 text-sm bg-surface border border-line rounded-lg focus:outline-none focus:border-ink text-ink"
              .value=${this.wizard.name}
              @input=${(e: Event) => { this.dirtyFields.add("name"); this.wizard = { ...this.wizard, name: (e.target as HTMLInputElement).value }; }} /></label>
          ${area("audience", "Who are you writing for?")}
          ${area("goal", "What should posting about this get you?")}
          <div class="flex-1 text-xs text-muted">Language${this.renderLangPills()}</div>
          ${area("extra", "Notes for Mana (optional): anything it should know or avoid", true)}
            <div class="space-y-3">
          <div>
            <label class="flex items-center gap-3 text-xs text-muted"><span class="inline-flex items-center gap-1">Posts per week
              <span class="inline-flex text-muted/70 hover:text-ink cursor-help" tabindex="0" title="Your target. Drafts and Results show this week's posts against it.">${icon("info", "w-3.5 h-3.5")}</span></span>
              <input type="number" min="1" max="7" class="w-20 px-2 py-1.5 text-sm bg-surface border border-line rounded-lg text-right"
                .value=${String(this.editPostsPerWeek)}
                @input=${(e: Event) => { this.dirtyFields.add("posts_per_week"); this.editPostsPerWeek = Number((e.target as HTMLInputElement).value) || 3; }} /></label>
          </div>
          ${this.renderImageConfig()}
            </div>
          <div class="flex items-center justify-end pt-4">
            ${topic ? html`<button type="button" class="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-red-500 hover:bg-red-500/10"
              @click=${() => void this.deleteTopic(topic)}>${icon("trash-2")} Delete topic</button>` : nothing}
          </div>
        </div>
      </div>
    `;
  }

  private renderWizard() {
    const last = this.wizardStep === WIZARD_STEPS.length; // final = language/formality screen
    const step = last ? null : WIZARD_STEPS[this.wizardStep]!;
    const canContinue = !step?.required || !!this.wizard[step.key].trim();
    const canSavePartial = !!this.wizard.name.trim();
    return html`
      <div class="flex-1 min-h-0 overflow-y-auto p-4">
        <div class="max-w-lg mana-card p-4 mt-4 mb-24">
          <div class="flex items-center gap-1.5 mb-6">
            ${[...WIZARD_STEPS, null].map((_, i) => html`<button type="button"
              class="h-2.5 flex-1 rounded-full transition-colors ${i <= this.wizardStep ? "bg-accent" : "bg-line hover:bg-muted/40"}"
              title=${i < WIZARD_STEPS.length ? WIZARD_STEPS[i]!.q : "Language & tone"}
              aria-label="Go to step ${i + 1}"
              @click=${() => { this.wizardStep = i; void this.updateComplete.then(() => this.renderRoot?.querySelector<HTMLTextAreaElement>(".wizard-input")?.focus()); }}
            ></button>`)}
            <button type="button"
              class="shrink-0 ml-1 w-6 h-6 grid place-items-center rounded-full text-muted hover:text-ink hover:bg-hover text-base leading-none"
              title=${canSavePartial ? "Save what's here and close" : "Close without saving"}
              @click=${() => { if (canSavePartial) void this.saveWizard(); else this.view = "queue"; }}
            >×</button>
          </div>
          ${step
            ? html`
              <h3 class="text-base font-semibold text-ink mb-1">${step.q}</h3>
              <p class="text-xs text-muted mb-3">${step.hint}</p>
              <textarea
                class="wizard-input w-full ${step.key === "name" ? "h-12" : "h-24"} px-3 py-2 text-sm bg-surface border border-line rounded-lg resize-none focus:outline-none focus:border-ink placeholder:text-muted/50"
                .value=${this.wizard[step.key]}
                placeholder=${step.required ? "" : "optional"}
                @input=${(e: Event) => { this.wizard = { ...this.wizard, [step.key]: (e.target as HTMLTextAreaElement).value }; }}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Escape") this.view = "queue";
                  else if (e.key === "Enter" && step.key === "name") { e.preventDefault(); if (canContinue) this.wizardStep += 1; }
                }}
              ></textarea>`
            : html`
              <h3 class="text-base font-semibold text-ink mb-1">Language & tone</h3>
              <p class="text-xs text-muted mb-3">The language this topic posts in.</p>
              <div class="flex gap-3">
                <div class="flex-1 text-xs text-muted">Language${this.renderLangPills()}</div>
              </div>`}
          <div class="flex items-center justify-between mt-4">
            <button type="button" class="text-sm text-muted hover:text-ink"
              @click=${() => { if (this.wizardStep === 0) this.view = "queue"; else this.wizardStep -= 1; }}
            >← Back</button>
            <button type="button"
              class="px-4 py-1.5 text-sm rounded-lg border border-ink text-ink hover:bg-hover ${!canContinue || this.saving ? "opacity-40 pointer-events-none" : ""}"
              @click=${() => { if (last) void this.saveWizard(); else { this.wizardStep += 1; void this.updateComplete.then(() => this.renderRoot?.querySelector<HTMLTextAreaElement>(".wizard-input")?.focus()); } }}
            >${this.saving ? "…" : last ? (this.wizardEditId != null ? "Save changes" : "Create topic") : "Continue →"}</button>
          </div>
        </div>
      </div>
    `;
  }

  // ── draft actions ───────────────────────────────────────────────────────

  /** New post, written by Mana: from kept proof and voice samples. No format
   * means the topic's next one from its results. */
  private async draftWithAi(req: { topicId: number; pillar?: PublisherDraft["pillar"]; angle?: string }): Promise<void> {
    if (this.generating || this.aiStartedAt !== null) return;
    this.aiTopicId = req.topicId;
    this.aiError = "";
    this.genStartedAt = Date.now();
    this.setGenerating(true);
    const r = await fetch("/api/publisher/draft", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ verticalId: req.topicId, pillar: req.pillar, angle: req.angle?.trim() || undefined }),
    }).catch(() => null);
    if (!r?.ok) {
      this.genStartedAt = null;
      this.setGenerating(false);
      toast(this, r?.status === 409 ? "A draft is already being written. Give it a minute." : "Couldn't start the draft. Try again.", { tone: "error" });
      return;
    }
    this.aiStartedAt = Date.now();
  }

  private async removeDraft(d: PublisherDraft): Promise<void> {
    const ok = await confirmDialog(this, {
      title: "Delete this post for good?",
      body: "It leaves the archive and its numbers leave Results. The post on LinkedIn stays.",
      confirm: "Delete", tone: "danger",
    });
    if (!ok) return;
    await fetch(`/api/publisher/drafts/${d.id}`, { method: "DELETE" });
    await this.refresh();
  }

  private async act(d: PublisherDraft, action: "approve" | "discard" | "reopen" | "mark-posted" | "unpost", body?: string): Promise<void> {
    if (action === "discard") {
      const ok = await confirmDialog(this, {
        title: "Discard this draft?",
        body: "It will leave Drafts.",
        confirm: "Discard draft", tone: "danger",
      });
      if (!ok) return;
    }
    await fetch(`/api/publisher/drafts/${d.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ...(body !== undefined ? { body } : {}) }),
    });
    await this.refresh();
  }

  private startEdit(d: PublisherDraft): void {
    this.editingId = d.id;
    this.editBody = d.body;
  }

  // Swap an alternate hook into the opening line. Drops the draft into the
  // editor with the first non-empty line replaced — nothing is saved until the
  // owner hits Save, so the original hook is one Escape away.
  private swapHook(d: PublisherDraft, hook: string): void {
    const src = this.editingId === d.id ? this.editBody : d.body;
    const lines = src.split("\n");
    const i = lines.findIndex((l) => l.trim());
    if (i >= 0) lines[i] = hook; else lines.unshift(hook);
    this.editingId = d.id;
    this.editBody = lines.join("\n");
  }

  private parseHooks(d: PublisherDraft): string[] {
    if (!d.hooks) return [];
    try {
      const arr = JSON.parse(d.hooks) as unknown;
      return Array.isArray(arr) ? arr.map(String).map((s) => s.trim()).filter(Boolean) : [];
    } catch { return []; }
  }

  private async commitEdit(d: PublisherDraft, thenApprove = false): Promise<void> {
    const body = this.editBody.trim();
    this.editingId = null;
    if (body && body !== d.body) {
      await fetch(`/api/publisher/drafts/${d.id}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ body }),
      });
    }
    if (thenApprove) await this.act({ ...d, body }, "approve");
    else await this.refresh();
  }

  private async copyBody(d: PublisherDraft): Promise<void> {
    try {
      await navigator.clipboard.writeText(d.body);
      this.copiedId = d.id;
      setTimeout(() => { if (this.copiedId === d.id) this.copiedId = null; }, 2000);
    } catch { toast(this, "Couldn't copy. Open the post and copy the text by hand.", { tone: "error" }); }
  }

  private openMetrics(d: PublisherDraft): void {
    this.metricsForId = d.id;
    this.metricsDraft = {
      impressions: d.impressions != null ? String(d.impressions) : "",
      reactions: d.reactions != null ? String(d.reactions) : "",
      comments: d.comments != null ? String(d.comments) : "",
    };
  }

  private async saveMetrics(d: PublisherDraft): Promise<void> {
    const body: Record<string, number | null> = {};
    for (const k of METRIC_KEYS) body[k] = this.metricsDraft[k].trim() === "" ? null : Number(this.metricsDraft[k]);
    this.metricsForId = null;
    await fetch(`/api/publisher/drafts/${d.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    await this.refresh();
  }

  private async savePosting(): Promise<void> {
    const body: Record<string, string> = { webhookUrl: this.webhookUrl.trim(), webhookSecret: this.webhookSecret.trim() };
    if (this.linkedinToken.trim()) body.linkedinToken = this.linkedinToken.trim();
    await fetch("/api/publisher/posting", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    this.linkedinToken = "";
    await this.refresh();
  }

  // Paste the live post's URL so the analytics API can find it by URN.
  private async savePostUrl(d: PublisherDraft): Promise<void> {
    const url = this.postUrlDraft.trim();
    this.postUrlForId = null;
    await fetch(`/api/publisher/drafts/${d.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ post_url: url }),
    });
    await this.refresh();
  }

  // Pull real impressions/reactions/comments from LinkedIn's Member Post Analytics API.
  private async syncMetrics(d: PublisherDraft): Promise<void> {
    this.syncingId = d.id;
    try {
      const r = await fetch(`/api/publisher/drafts/${d.id}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "sync" }),
      });
      if (!r.ok) {
        const err = (await r.json().catch(() => ({}))) as { error?: string };
        toast(this, `Metrics sync failed: ${err.error || r.status}`, { tone: "error" });
      }
    } finally {
      this.syncingId = null;
      await this.refresh();
    }
  }

  // ── image strategy ──────────────────────────────────────────────────────

  // Read a File → data URL → POST to the shared upload endpoint → persistent URL.
  private fileToUploadUrl(file: File): Promise<string | null> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const r = await fetch("/api/upload", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ dataUrl: reader.result, name: file.name }),
          });
          if (!r.ok) { resolve(null); return; }
          const { url } = (await r.json()) as { url: string };
          resolve(url);
        } catch { resolve(null); }
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  private async uploadRefImage(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])].slice(0, MAX_REFS - this.editImageRefs.length);
    input.value = "";
    for (const file of files) {
      const url = await this.fileToUploadUrl(file);
      if (url) { this.editImageRefs = [...this.editImageRefs, url]; this.dirtyFields.add("image_ref_url"); }
    }
  }

  // Shared attach path for all four input routes: choose, drop, ⌘V, and the
  // paste button. The upload endpoint transcodes to webp, so any image is fine.
  // Generated images go through the server (ChatGPT subscription) and land in
  // the shared media library; uploads go to the library too.
  // The row shows progress the moment it's pressed, and a failure stays in the
  // row until the next try. (2026-11-21: an expired ChatGPT sign-in failed in
  // under a second; the spinner was gone before it painted, the only sign was a
  // toast, and the second, identical failure was never told at all.)
  private async genImage(d: PublisherDraft, direction = "", prompt = ""): Promise<void> {
    this.imaging = [...new Set([...this.imaging, d.id])];
    const errors = { ...this.imageErrors };
    delete errors[d.id];
    this.imageErrors = errors;
    // A new try may fail the same way; say so again.
    for (const key of [...this.toldImageErrors]) if (key.startsWith(`${d.id}:`)) this.toldImageErrors.delete(key);
    let r: Response | null = null;
    try {
      r = await fetch(`/api/publisher/drafts/${d.id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify(prompt ? { action: "gen-image", prompt } : { action: "gen-image", direction, style: "auto" }),
      });
    } catch { /* offline: told below */ }
    if (!r || (!r.ok && r.status !== 409)) {
      this.imaging = this.imaging.filter((x) => x !== d.id);
      const msg = r ? ((await r.json().catch(() => null)) as { error?: string } | null)?.error : null;
      this.imageErrors = { ...this.imageErrors, [d.id]: msg || "Couldn't reach Mana to start the image." };
      toast(this, "Couldn't start the image. Try again.", { tone: "error" });
      return;
    }
    // Fast failures (a sign-in, a limit) come back within a second or two: look then, not at the next poll.
    setTimeout(() => void this.refresh(), 2500);
  }

  private async setDraftImage(d: PublisherDraft, url: string | null): Promise<void> {
    await fetch(`/api/publisher/drafts/${d.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ image_url: url }),
    });
    await this.refresh();
  }

  // The notes media library as a picker for a draft's image.
  private async openLibrary(target: number): Promise<void> {
    await import("../notes/notes-media");
    this.libraryFor = target;
  }

  private renderImageConfig() {
    return html`
      <div class="space-y-2">
        <label class="block text-xs text-muted">Image brand notes: palette, motifs, do's and don'ts
          <textarea class="mt-1 w-full h-20 px-3 py-2 text-sm bg-surface border border-line rounded-lg resize-y focus:outline-none focus:border-ink text-ink"
            .value=${this.editImageDna}
            @input=${(e: Event) => { this.dirtyFields.add("image_dna"); this.editImageDna = (e.target as HTMLTextAreaElement).value; }}></textarea></label>
        <div>
          <span class="flex items-center gap-1 text-xs text-muted">Reference images
            <span class="inline-flex text-muted/70 hover:text-ink cursor-help" tabindex="0" title="Mana's images match their palette and texture, not what they show. Up to ${MAX_REFS}.">${icon("info", "w-3.5 h-3.5")}</span></span>
          <div class="mt-1.5 flex flex-wrap gap-2">
            ${this.editImageRefs.map((u) => html`<div class="relative group">
              <img src=${u} alt="Style reference" class="w-20 h-20 object-cover rounded-lg border border-line" />
              <button type="button" aria-label="Remove this reference" title="Remove"
                class="absolute -top-1.5 -right-1.5 w-5 h-5 grid place-items-center rounded-full bg-surface border border-line text-muted hover:text-red-600 shadow-sm"
                @click=${() => { this.editImageRefs = this.editImageRefs.filter((x) => x !== u); this.dirtyFields.add("image_ref_url"); }}>${icon("x", "w-3 h-3")}</button>
            </div>`)}
            ${this.editImageRefs.length < MAX_REFS ? html`<label class="w-20 h-20 grid place-items-center rounded-lg border border-dashed border-line text-muted hover:text-ink hover:border-ink/40 cursor-pointer" title="Add reference images">
              ${icon("image-plus")}<input type="file" accept="image/*" multiple class="hidden" @change=${(e: Event) => void this.uploadRefImage(e)} /></label>` : nothing}
          </div>
        </div>
      </div>`;
  }

  // ── rendering ───────────────────────────────────────────────────────────

  // The research trail behind a generated draft: every search the engine ran
  // and every item it read (used or rejected). The transparency gate for
  // "where did this topic come from?"
  private renderResearch(d: PublisherDraft) {
    let trail: ResearchTrail | null = null;
    try { trail = d.research ? (JSON.parse(d.research) as ResearchTrail) : null; } catch {}
    if (!trail || (!trail.queries?.length && !trail.items?.length)) return nothing;
    const open = this.researchOpenId === d.id;
    return html`
      <div class="px-4 pt-1">
        <button type="button" class="text-[11px] text-muted hover:text-ink underline decoration-line underline-offset-2"
          @click=${() => { this.researchOpenId = open ? null : d.id; }}
        >${open ? "▾" : "▸"} research trail (${trail.items?.length ?? 0} sources)</button>
        ${open
          ? html`<div class="mt-1.5 mb-1 rounded-lg border border-line/60 bg-bg px-3 py-2 space-y-1.5">
              ${trail.queries?.length
                ? html`<p class="text-[11px] text-muted"><span class="font-semibold text-[10px]">searched</span> ${trail.queries.join(" · ")}</p>`
                : nothing}
              ${(trail.items ?? []).map((it) => html`
                <p class="text-[11px] leading-snug">
                  ${it.url
                    ? html`<a class="text-ink underline decoration-line underline-offset-2 hover:decoration-ink" href=${it.url} target="_blank" rel="noopener">${it.title || it.url}</a>`
                    : html`<span class="text-ink">${it.title || "(untitled)"}</span>`}
                  ${it.note ? html`<span class="text-muted"> — ${it.note}</span>` : nothing}
                </p>`)}
            </div>`
          : nothing}
      </div>
    `;
  }

  // Alternate opening lines the ghostwriter wrote but set aside. The hook is
  // ~80% of a post's reach, so one click auditions a different angle.
  private renderHookAlts(d: PublisherDraft) {
    if (d.status !== "draft") return nothing;
    const alts = this.parseHooks(d);
    if (!alts.length) return nothing;
    return html`
      <div class="px-4 pt-1 flex flex-wrap items-center gap-1.5">
        <span class="text-[10px] text-muted/70 font-semibold">try hook</span>
        ${alts.map((h) => html`
          <button type="button" title=${h}
            class="max-w-[16rem] truncate px-2 py-0.5 text-[11px] rounded-full border border-line text-muted hover:text-ink hover:border-ink"
            @click=${() => this.swapHook(d, h)}
          >${h}</button>`)}
      </div>`;
  }

  // The post's image: generate one (ChatGPT, ~40s), pick from the library,
  // or upload. Generated and uploaded images both land in the library.
  // One line: say what the image should show and Generate (the topic's style,
  // made from the post), or pick, upload or search in the app's image
  // library. No thumbnail: the post preview shows the image.
  private renderDraftImage(d: PublisherDraft) {
    if (isScript(d) || d.status === "posted") return nothing;
    const busy = this.imaging.includes(d.id);
    const btn = "shrink-0 px-2.5 py-1.5 text-[12px] rounded-lg border border-line text-ink hover:border-ink disabled:opacity-40";
    // Two ways, no style menu (2026-12-06: the preset recipes made images he always redid). Make image: Mana
    // reads the post and picks. Describe: a pop-up takes his own words, which go to the image model as they are,
    // as in the image library. A pop-up, not a box in the page: the box made the page jump while he typed.
    return html`
      <section class="px-1 space-y-1.5">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="w-14 shrink-0 text-[12px] font-semibold text-muted">Image</span>
          <button type="button" class=${btn} ?disabled=${busy} title="Mana reads the post and picks the image" @click=${() => void this.genImage(d)}>${d.image_url ? "New image" : "Make image"}</button>
          <button type="button" class=${btn} ?disabled=${busy} title="Say what the image should show" @click=${() => { this.describingFor = d.id; }}>Describe</button>
          <button type="button" class=${btn} @click=${() => void this.openLibrary(d.id)}>Library</button>
          ${d.image_url ? html`<button type="button" class="shrink-0 px-1 text-[12px] text-muted hover:text-red-600" @click=${() => void this.setDraftImage(d, null)}>Remove</button>` : nothing}
        </div>
        ${busy ? html`<p class="flex items-center gap-1.5 px-1 text-[11px] text-ink">
            <span class="inline-block w-3 h-3 rounded-full border-2 border-line border-t-accent animate-spin"></span>Making the image, about 40 seconds</p>`
          : this.imageErrors[d.id] ? html`<p role="alert" class="px-1 text-[11px] text-red-600">The image didn't come: ${this.imageErrors[d.id]}</p>`
          : nothing}
      </section>`;
  }

  /** "Describe the image": his words, as they are, to the image model. Rendered only while open. */
  private renderDescribeDialog() {
    const d = this.describingFor != null ? this.drafts.find((x) => x.id === this.describingFor) : undefined;
    if (!d) return nothing;
    const text = () => (this.imagePromptFor[d.id] ?? "").trim();
    const close = () => { this.describingFor = null; };
    const make = () => { const p = text(); if (!p) return; close(); void this.genImage(d, "", p); };
    return html`
      <sc-dialog open label="Describe the image" @sc-hide=${close}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape") { e.preventDefault(); close(); }
          else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); make(); }
        }}>
        <textarea rows="5" maxlength="4000" aria-label="What should the image show?" autofocus
          class="w-full px-3 py-2 text-sm bg-surface border border-line rounded-lg resize-none text-ink placeholder:text-muted focus:outline-none focus:border-ink leading-relaxed"
          placeholder="What should the image show? Mana sends your words to the image model as they are."
          .value=${this.imagePromptFor[d.id] ?? ""}
          @input=${(e: Event) => { this.imagePromptFor = { ...this.imagePromptFor, [d.id]: (e.target as HTMLTextAreaElement).value }; }}></textarea>
        <div slot="footer" class="flex items-center justify-end gap-2">
          <button type="button" class="px-3 py-1.5 text-sm rounded-lg text-muted hover:text-ink hover:bg-hover" @click=${close}>Cancel</button>
          <button type="button" data-dialog-default class="px-3 py-1.5 text-sm rounded-lg font-semibold text-white bg-accent hover:opacity-90 disabled:opacity-40"
            ?disabled=${!text()} title="⌘ Enter" @click=${make}>Make image</button>
        </div>
      </sc-dialog>`;
  }

  private renderDraftCard(d: PublisherDraft) {
    const editing = this.editingId === d.id;
    const text = editing ? this.editBody : d.body;
    const chars = text.length;
    // Scripts are judged in spoken words, not LinkedIn characters.
    const words = text.split(/\s+/).filter(Boolean).length;
    return html`
      <div class="mana-card">
        <p class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-4 pt-3 text-[12px] text-muted">
          <span>${isScript(d) ? "Script" : PILLAR_LABEL[d.pillar]}</span>
          ${d.posted_at ? html`<span aria-hidden="true">·</span><span>${new Date(d.posted_at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>` : nothing}
          ${this.topicName(d) ? html`<span aria-hidden="true">·</span><span>${this.topicName(d)}</span>` : nothing}
          <span aria-hidden="true">·</span><span class=${!isScript(d) && chars > 1300 ? "text-amber-600" : ""}>${isScript(d) ? `${words} words` : `${chars} chars`}</span>
          ${d.source_note || d.source_url ? html`<span class="inline-flex" title=${d.source_note ?? ""} aria-label="Why this post">${icon("info", "w-3.5 h-3.5")}</span>` : nothing}
          ${d.source_url ? html`<a class="underline decoration-line underline-offset-2 hover:text-ink" href=${d.source_url} target="_blank" rel="noopener">source</a>` : nothing}
        </p>
        ${this.renderResearch(d)}
        ${editing
          ? html`<textarea
              class="mx-4 my-2 w-[calc(100%-2rem)] h-56 px-3 py-2 text-sm bg-bg border border-line rounded-lg resize-y focus:outline-none focus:border-ink leading-relaxed"
              .value=${this.editBody}
              @input=${(e: Event) => { this.editBody = (e.target as HTMLTextAreaElement).value; }}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") this.editingId = null; }}
            ></textarea>`
          : html`<pre class="px-4 py-2 text-sm text-ink whitespace-pre-wrap font-sans leading-relaxed cursor-text" @click=${() => d.status === "draft" && this.startEdit(d)}>${d.body}</pre>`}
        ${this.renderHookAlts(d)}
        ${this.renderDraftImage(d)}
        <div class="flex flex-wrap items-center gap-x-2 gap-y-2 px-4 pb-3">
          ${d.status === "draft"
            ? html`
              <button type="button" class="px-3 py-1.5 text-sm rounded-lg border border-accent text-accent hover:bg-accent/10 font-medium"
                @click=${() => editing ? void this.commitEdit(d, true) : void this.act(d, "approve")}
              >${!isScript(d) && this.webhookConfigured ? "Approve & post" : "Approve"}</button>
              ${editing
                ? html`<button type="button" class="px-3 py-1.5 text-sm rounded-lg border border-line text-ink hover:bg-hover" @click=${() => void this.commitEdit(d)}>Save edit</button>`
                : html`<button type="button" class="px-3 py-1.5 text-sm rounded-lg border border-line text-muted hover:text-ink hover:bg-hover" @click=${() => this.startEdit(d)}>Edit</button>`}
              <button type="button" class="ml-auto text-[11px] text-muted hover:text-red-600" @click=${() => void this.act(d, "discard")}>discard</button>`
            : d.status === "approved"
              ? html`
                <button type="button" class="px-3 py-1.5 text-sm rounded-lg border border-line text-ink hover:bg-hover"
                  @click=${() => void this.copyBody(d)}>${this.copiedId === d.id ? "Copied ✓" : isScript(d) ? "Copy script" : "Copy post"}</button>
                <button type="button" class="px-3 py-1.5 text-sm rounded-lg border border-accent text-accent hover:bg-accent/10"
                  @click=${() => void this.act(d, "mark-posted")}>${isScript(d) ? "Video is up" : "I posted it"}</button>
                <button type="button" class="ml-auto text-[11px] text-muted hover:text-ink" @click=${() => void this.act(d, "reopen")}>back to drafts</button>`
              : html`${isScript(d) ? nothing : this.renderMetrics(d)}
                <span class="ml-auto inline-flex items-center gap-2">
                  <button type="button" class="text-[11px] text-muted hover:text-ink" title="Mis-tap? Back to approved (doesn't touch LinkedIn)" @click=${() => void this.act(d, "unpost")}>Undo</button>
                  <button type="button" class="text-[11px] text-muted hover:text-red-600" title="Delete from the archive" @click=${() => void this.removeDraft(d)}>Delete</button>
                  <button type="button" class="px-2 py-1 text-[11px] rounded-md border border-line text-muted hover:text-ink" @click=${() => void this.copyBody(d)}>${this.copiedId === d.id ? "Copied ✓" : "Copy"}</button>
                </span>`}
        </div>
      </div>
    `;
  }

  // Post metrics. Impressions/reactions/comments auto-sync from LinkedIn's Member
  // Post Analytics API when a token + post URN exist; otherwise they're hand-logged
  // in ~10s. Either way they feed the which-pillar-actually-works loop. Leads are
  // always by hand — only the owner knows which DM a post produced.
  private renderMetrics(d: PublisherDraft) {
    if (this.metricsForId === d.id) {
      return html`<span class="inline-flex items-center gap-1.5 flex-wrap">
        ${METRIC_KEYS.map((k) => html`<label class="inline-flex items-center gap-1 text-[11px] text-muted">${k[0]!.toUpperCase() + k.slice(1)}
          <input type="number" min="0" class="w-14 px-1 py-0.5 text-[11px] bg-bg border border-line rounded text-right focus:outline-none focus:border-ink"
            .value=${this.metricsDraft[k]}
            @input=${(e: Event) => { this.metricsDraft = { ...this.metricsDraft, [k]: (e.target as HTMLInputElement).value }; }}
            @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.saveMetrics(d); else if (e.key === "Escape") this.metricsForId = null; }}
          /></label>`)}
        <button type="button" class="px-1.5 py-0.5 text-[10px] rounded border border-ink text-ink hover:bg-hover" @click=${() => void this.saveMetrics(d)}>save</button>
      </span>`;
    }
    const has = METRIC_KEYS.some((k) => d[k] != null);
    const part = (n: number | null, one: string) => n == null ? nothing : html`<span class="whitespace-nowrap"><span class="text-ink tabular-nums">${n.toLocaleString()}</span> ${one}${n === 1 ? "" : "s"}</span>`;
    return html`<span class="inline-flex items-center gap-3 flex-wrap">
      <button type="button" class="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-left text-[12px] text-muted hover:text-ink"
        title=${d.metrics_synced_at != null ? "Read from LinkedIn when you open it. Click to correct by hand." : "Enter this post's numbers"}
        @click=${() => this.openMetrics(d)}>
        ${has
          ? html`${part(d.impressions, "impression")}${part(d.reactions, "reaction")}${part(d.comments, "comment")}`
          : html`<span class="underline decoration-line underline-offset-2">Enter numbers</span>`}
      </button>
      ${this.renderMetricsSource(d)}
    </span>`;
  }

  // The link/sync controls: paste the post URL, jump to the live post, and
  // (once a token is set) pull real numbers on demand.
  private renderMetricsSource(d: PublisherDraft) {
    if (this.postUrlForId === d.id) {
      return html`<span class="inline-flex items-center gap-1">
        <input type="url" placeholder="https://linkedin.com/…/posts/…" .value=${this.postUrlDraft}
          class="w-52 px-1.5 py-0.5 text-[10px] bg-bg border border-line rounded focus:outline-none focus:border-ink"
          @input=${(e: Event) => { this.postUrlDraft = (e.target as HTMLInputElement).value; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.savePostUrl(d); else if (e.key === "Escape") this.postUrlForId = null; }} />
        <button type="button" class="px-1 py-0.5 text-[10px] rounded border border-ink text-ink hover:bg-hover" @click=${() => void this.savePostUrl(d)}>save</button>
      </span>`;
    }
    return html`
      ${d.post_url
        ? html`<a class="inline-flex items-center gap-1 text-[12px] text-muted hover:text-ink" href=${d.post_url} target="_blank" rel="noopener">View on LinkedIn ${icon("external-link", "w-3 h-3")}</a>`
        : html`<button type="button" class="text-[10px] text-muted/70 hover:text-ink" title="Paste the LinkedIn post URL to enable metric auto-sync"
            @click=${() => { this.postUrlForId = d.id; this.postUrlDraft = d.post_url ?? ""; }}>Link the post</button>`}
      ${this.linkedinConfigured && (d.post_url || d.post_urn)
        ? html`<button type="button" class="text-[10px] text-accent/90 hover:text-accent ${this.syncingId === d.id ? "opacity-50 pointer-events-none" : ""}"
            title="Pull real impressions/reactions/comments from LinkedIn now"
            @click=${() => void this.syncMetrics(d)}>${this.syncingId === d.id ? "syncing…" : "⟳ sync"}</button>`
        : nothing}`;
  }

  private topicName(d: PublisherDraft): string | undefined {
    return this.verticals.find(v => v.id === d.vertical_id)?.name;
  }

  private postTitle(d: PublisherDraft): string {
    return d.body.split("\n").find(line => line.trim())?.trim() || d.hook_used || "(no text)";
  }

  private renderPublishedRow(d: PublisherDraft) {
    const hook = this.postTitle(d);
    const when = ago(d.posted_at ?? d.created_at);
    const num = (n: number | null) => html`<span class="pub-num">${n ? n.toLocaleString() : ""}</span>`;
    return html`
      <li class="pub-row">
        <button type="button" class="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-hover"
          @click=${() => this.openPost(d.id)}>
          <span class="flex-1 min-w-0 text-sm text-ink whitespace-normal [overflow-wrap:anywhere]">${hook}
            ${this.wide ? nothing : html`<span class="block text-[11px] text-muted tabular-nums">${when}</span>`}
          </span>
          ${this.wide ? html`<span class="pub-date">${when}</span>` : nothing}
          ${num(d.impressions)}${num(d.reactions)}${num(d.comments)}
        </button>
      </li>`;
  }

  private async saveLinkedInApp(): Promise<void> {
    if (!this.liClientId.trim() || this.liSaving) return;
    this.liSaving = true;
    try {
      const r = await fetch("/api/publisher/linkedin/app", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: this.liClientId.trim(), clientSecret: this.liClientSecret.trim() || undefined }),
      });
      if (!r.ok) { toast(this, "Couldn't save the app details. Try again.", { tone: "error" }); return; }
      this.liClientSecret = "";
      await this.refresh();
    } finally {
      this.liSaving = false;
    }
  }

  private async disconnectLinkedIn(): Promise<void> {
    const ok = await confirmDialog(this, {
      title: "Disconnect LinkedIn?",
      body: "Scheduled posts won't go out until you connect again.",
      confirm: "Disconnect", tone: "warning",
    });
    if (!ok) return;
    await fetch("/api/publisher/linkedin", { method: "DELETE" });
    await this.refresh();
    toast(this, "LinkedIn disconnected");
  }

  private async saveHeadline(value: string): Promise<void> {
    const v = value.trim();
    if (v === (manaStore.getState().settings[HEADLINE_KEY] ?? "")) return;
    try { await manaStore.getState().setSetting(HEADLINE_KEY, v); toast(this, "Headline saved"); } catch { toast(this, "Couldn't save the headline", { tone: "error" }); }
  }

  private renderSettingsPage() {
    const dot = (on: boolean) => html`<span class="inline-block w-1.5 h-1.5 rounded-full ${on ? "bg-accent" : "bg-line"}"></span>`;
    const li = this.linkedin;
    const daysLeft = li?.expiresAt ? Math.ceil((li.expiresAt - Date.now()) / 86400_000) : null;
    const input = "mt-1 w-full px-2.5 py-1.5 text-sm bg-bg border border-line rounded-lg focus:outline-none focus:border-ink text-ink";
    return html`
      <div class="flex-1 min-h-0 overflow-y-auto p-3">
        <div class="max-w-[40rem] space-y-3 pb-6">
          <section class="mana-card p-4 space-y-1">
            <label class="block text-sm text-ink font-medium" for="pub-headline">Your LinkedIn headline</label>
            <p class="text-[12px] text-muted">Shown under your name on every post preview.</p>
            <input id="pub-headline" type="text" class=${input} placeholder="Workflow Automation Engineer | Product Developer"
              .value=${manaStore.getState().settings[HEADLINE_KEY] ?? ""}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              @change=${(e: Event) => void this.saveHeadline((e.target as HTMLInputElement).value)} />
          </section>
          <section class="mana-card p-4 space-y-3">
            <div class="flex items-center gap-2">
              <span class="text-sm text-ink font-medium">LinkedIn</span>
              <span class="ml-auto inline-flex items-center gap-1.5 text-[12px] text-muted">${dot(!!li?.connected)}
                ${li?.connected ? `Connected as ${li.name ?? "you"}${daysLeft !== null ? ` · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left` : ""}` : li?.expiresAt ? "Connection expired" : "Not connected"}</span>
            </div>
            ${li?.connected
              ? html`<div class="flex items-center gap-2">
                  <a class="px-3 py-1.5 text-sm rounded-lg border border-line text-ink hover:bg-hover" href="/api/publisher/linkedin/connect">Reconnect</a>
                  <button type="button" class="text-[12px] text-muted hover:text-red-600" @click=${() => void this.disconnectLinkedIn()}>Disconnect</button>
                  <span class="ml-auto text-[11px] text-muted">LinkedIn logins last 60 days. Mana reminds you 5 days before.</span>
                </div>`
              : html`
                <ol class="text-[12px] text-muted leading-relaxed list-decimal pl-4 space-y-1">
                  <li>Open <a class="underline decoration-line underline-offset-2 hover:text-ink" href="https://www.linkedin.com/developers/apps/new" target="_blank" rel="noopener">LinkedIn Developers → Create app</a>. It asks for a LinkedIn Page; your company page works. The app stays private to you.</li>
                  <li>Under Products, add <b>Share on LinkedIn</b> and <b>Sign In with LinkedIn using OpenID Connect</b>. Both are instant.</li>
                  <li>Under Auth, add this redirect URL:
                    <code class="block mt-1 px-2 py-1 rounded bg-hover text-ink text-[11px] break-all select-all">${li?.redirectUrl ?? ""}</code></li>
                  <li>Paste the app's Client ID and Client Secret below, save, then Connect.</li>
                </ol>
                <label class="block text-[11px] text-muted">Client ID
                  <input type="text" class=${input} placeholder=${li?.hasApp ? "saved, paste to replace" : ""} .value=${this.liClientId}
                    @input=${(e: Event) => { this.liClientId = (e.target as HTMLInputElement).value; }} /></label>
                <label class="block text-[11px] text-muted">Client Secret
                  <input type="password" class=${input} placeholder=${li?.hasApp ? "saved, paste to replace" : ""} .value=${this.liClientSecret}
                    @input=${(e: Event) => { this.liClientSecret = (e.target as HTMLInputElement).value; }} /></label>
                <div class="flex items-center justify-end gap-2">
                  <button type="button" class="px-3 py-1.5 text-sm rounded-lg border border-line text-ink hover:bg-hover ${this.liClientId.trim() ? "" : "opacity-40 pointer-events-none"}"
                    @click=${() => void this.saveLinkedInApp()}>${this.liSaving ? "Saving…" : "Save app"}</button>
                  <a class="px-3 py-1.5 text-sm rounded-lg border border-accent text-accent hover:bg-accent/10 font-medium ${li?.hasApp ? "" : "opacity-40 pointer-events-none"}"
                    href="/api/publisher/linkedin/connect">Connect LinkedIn</a>
                </div>`}
          </section>

          <section class="space-y-2">
            <button type="button" class="text-[11px] text-muted hover:text-ink underline decoration-line underline-offset-2" @click=${() => { this.showLegacy = !this.showLegacy; }}>
              ${this.showLegacy ? "Hide" : "Show"} older settings (n8n webhook, analytics token)</button>
            ${this.showLegacy ? html`
              <div class="mana-card p-4 space-y-2.5">
                <div class="flex items-center gap-2 text-[11px] text-muted">
                  <span class="inline-flex items-center gap-1">${dot(this.webhookConfigured)} n8n webhook ${this.webhookConfigured ? "set" : "not set"}</span>
                  <span class="inline-flex items-center gap-1 ml-auto">${dot(this.linkedinConfigured)} ${this.linkedinConfigured ? "metrics token set" : "no metrics token"}</span>
                </div>
                <p class="text-[11px] text-muted leading-snug">The webhook only posts when LinkedIn isn't connected above, and it can't send images.</p>
                <label class="block text-[11px] text-muted">Posting webhook (n8n → LinkedIn)
                  <input type="text" placeholder="https://…/webhook/publisher-linkedin" class=${input}
                    .value=${this.webhookUrl} @input=${(e: Event) => { this.webhookUrl = (e.target as HTMLInputElement).value; }} /></label>
                <input type="text" placeholder="shared secret (optional)" class=${input}
                  .value=${this.webhookSecret} @input=${(e: Event) => { this.webhookSecret = (e.target as HTMLInputElement).value; }} />
                <label class="block text-[11px] text-muted">Analytics token (scope <code class="text-[10px]">r_member_postAnalytics</code>, needs LinkedIn's Community Management approval)
                  <input type="password" placeholder=${this.linkedinConfigured ? "token set, paste to replace" : "LinkedIn access token"} class=${input}
                    .value=${this.linkedinToken} @input=${(e: Event) => { this.linkedinToken = (e.target as HTMLInputElement).value; }} /></label>
                <div class="flex justify-end">
                  <button type="button" class="px-3 py-1.5 text-sm rounded-lg border border-ink text-ink hover:bg-hover" @click=${() => void this.savePosting()}>Save</button>
                </div>
              </div>` : nothing}
          </section>
        </div>
      </div>`;
  }

  private renderQueue() {
    if (this.loading) return html`<div class="flex-1"></div>`;
    if (!this.verticals.length && !this.drafts.length && this.stage !== "posted") {
      return html`<div class="flex-1 min-h-0 overflow-y-auto p-3">
        <div class="max-w-[40rem] mana-card px-4 py-6 text-center">
          <p class="text-sm text-ink font-medium">Start with a topic.</p>
          <p class="text-xs text-muted mt-1 max-w-md mx-auto">A topic is one thing you post about, with its own audience, voice, language and weekly target. Nothing posts without your approval.</p>
          <button type="button" class="mt-3 px-4 py-1.5 text-sm rounded-lg border border-ink text-ink hover:bg-hover" @click=${() => this.openWizard()}>Create a topic</button>
        </div>
      </div>`;
    }
    const inStage = (st: Stage) => this.drafts
      .filter((d) => stageOf(d) === st)
      .sort((a, b) => st === "scheduled" ? (a.scheduled_at ?? 0) - (b.scheduled_at ?? 0) : (b.posted_at ?? b.created_at) - (a.posted_at ?? a.created_at));
    return html`
      <div class="flex-1 min-h-0 overflow-y-auto p-3">
       <div class="w-full space-y-4 pb-6">
        ${this.generating
          ? html`<div class="px-4 py-3 mana-card">
              <div class="flex items-center gap-2 text-xs text-ink">
                <span class="inline-block w-3 h-3 rounded-full border-2 border-line border-t-accent animate-spin"></span>
                ${this.genStatusText()}
              </div>
            </div>`
          : nothing}
        ${this.stage === "posted" ? this.renderPublished(inStage("posted")) : this.renderDrafts(inStage("scheduled"), inStage("draft"))}
       </div>
      </div>`;
  }

  private renderDraftTable(items: PublisherDraft[], scheduled: boolean) {
    if (!items.length) return nothing;
    const label = scheduled ? "Scheduled" : "Drafts";
    const columns: DraftColumn[] = ["Title", "Date", "Topic"];
    const { column, descending } = this.draftSort ?? { column: "Date", descending: !scheduled };
    const sortBy = (next: DraftColumn) => {
      this.draftSort = { column: next, descending: next === column ? !descending : next === "Date" };
    };
    const rows = items.map(d => ({
      draft: d, Title: this.postTitle(d), Topic: this.topicName(d) ?? "",
      Date: scheduled ? d.scheduled_at ?? d.created_at : d.created_at,
    }));
    rows.sort((a, b) => {
      const order = column === "Date" ? a.Date - b.Date
        : a[column].localeCompare(b[column], undefined, { sensitivity: "base", numeric: true });
      return (descending ? -order : order) || b.Date - a.Date || b.draft.id - a.draft.id;
    });
    return html`<div class="mana-card overflow-hidden">
      ${scheduled ? html`<h4 class="px-3 py-2 text-sm font-semibold">${label}</h4>` : nothing}
      <table aria-label=${label} class="w-full table-fixed text-left text-xs text-muted">
        <colgroup>
          <col />
          <col style=${scheduled ? "width:10rem" : "width:5.5rem"} />
          <col style=${this.wide ? "width:9rem" : "width:24%"} />
        </colgroup>
        <thead><tr class="border-b border-line">
          ${columns.map(key => html`<th scope="col" class="font-normal"
            aria-sort=${column === key ? descending ? "descending" : "ascending" : "none"}>
            <button type="button" class="w-full text-left px-2 sm:px-3 py-2 hover:text-ink" @click=${() => sortBy(key)}>
              ${key}${column === key ? html`<span aria-hidden="true">${descending ? " ↓" : " ↑"}</span>` : nothing}
            </button></th>`)}
        </tr></thead>
        <tbody>${rows.map(({ draft, Title, Date: timestamp, Topic }) => html`
          <tr class="cursor-pointer hover:bg-hover border-b last:border-b-0 border-line" @click=${() => this.openEditor(draft.id)}>
            <td><button type="button" class="w-full text-sm text-left text-ink whitespace-normal [overflow-wrap:anywhere] px-2 sm:px-3 py-2">${Title}</button></td>
            <td class="tabular-nums px-2 sm:px-3 py-2">${draft.status === "posting" ? "Posting…" : scheduled ? fmtWhen(timestamp)
              : new Date(timestamp * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
            <td class="px-2 sm:px-3 py-2 [overflow-wrap:anywhere]">${Topic || "—"}</td>
          </tr>`)}</tbody>
      </table>
    </div>`;
  }

  private renderDrafts(scheduled: PublisherDraft[], drafts: PublisherDraft[]) {
    if (!scheduled.length && !drafts.length) {
      return this.generating ? nothing : html`<p class="px-1 py-6 text-center text-xs text-muted">No drafts. New post writes one.</p>`;
    }
    return html`${this.renderDraftTable(drafts, false)}${this.renderDraftTable(scheduled, true)}`;
  }

  /** Published, newest first, as one table. The Date column carries the month, so there are no month rows. */
  private renderPublished(posts: PublisherDraft[]) {
    if (!posts.length) return html`<p class="px-1 py-6 text-center text-xs text-muted">Nothing published yet. Posts you put on LinkedIn show up here once you open LinkedIn.</p>`;
    const cols = this.wide ? ["Impressions", "Reactions", "Comments"] : ["Views", "Likes", "Replies"];
    // Header and rows share the column classes, so every number sits under its label.
    return html`
      <div class="mana-card overflow-hidden">
        <div class="flex items-center gap-3 px-3 py-2 text-[12px] text-muted border-b border-line">
          <span class="flex-1 min-w-0">Post</span>
          ${this.wide ? html`<span class="pub-date">Date</span>` : nothing}
          ${cols.map((c) => html`<span class="pub-num pub-th">${c}</span>`)}
        </div>
        <ul>${posts.map((d) => this.renderPublishedRow(d))}</ul>
      </div>`;
  }

  /** A published post on its own page. */
  private renderPostPage() {
    const d = this.drafts.find((x) => x.id === this.postId);
    return html`
      <div class="flex-1 min-h-0 overflow-y-auto p-3" style="scrollbar-gutter:stable both-edges">
        <div class="mx-auto max-w-[40rem] pb-6">
          ${!d ? html`<p class="px-1 py-6 text-center text-xs text-muted">That post is gone.</p>`
            : isScript(d) ? this.renderDraftCard(d) : this.renderPublishedPost(d)}
        </div>
      </div>`;
  }

  /** A published post as it looks on LinkedIn, with the Phone/Desktop toggle, and beside it how it did
   * (2026-12-06: "I want to see how it looks", not its character count). Same two columns as the editor. */
  private renderPublishedPost(d: PublisherDraft) {
    const date = d.posted_at ? new Date(d.posted_at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
    const topic = this.verticals.find((v) => v.id === d.vertical_id)?.name;
    const urn = d.post_urn?.startsWith("urn:li:") ? d.post_urn : null;
    const analytics = urn ? `https://www.linkedin.com/analytics/post-summary/${urn}/` : d.post_url ?? null;
    const link = "text-[12px] text-muted hover:text-ink";
    return html`
      <section class="mana-card p-3 max-w-[40rem]">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1">
          <p class="text-[12px] text-muted mr-auto">${[date, topic].filter(Boolean).join(" · ")}</p>
          ${d.post_url ? html`<a class="inline-flex items-center gap-1 ${link}" href=${d.post_url} target="_blank" rel="noopener">View on LinkedIn ${icon("external-link", "w-3 h-3")}</a>` : nothing}
          <button type="button" class=${link} title="Correct the numbers by hand" @click=${() => this.openMetrics(d)}>Edit numbers</button>
          <button type="button" class=${link} @click=${() => void this.copyBody(d)}>${this.copiedId === d.id ? "Copied" : "Copy text"}</button>
          <button type="button" class=${link} title="Mis-tap? Back to drafts (doesn't touch LinkedIn)" @click=${() => void this.act(d, "unpost")}>Undo</button>
          <button type="button" class="text-[12px] text-muted hover:text-red-600" @click=${() => void this.removeDraft(d)}>Delete</button>
        </div>
        ${this.metricsForId === d.id ? html`<div class="px-1 pt-3">${this.renderMetrics(d)}</div>` : nothing}
        <div class="flex items-center gap-1 mt-3 mb-2">
          ${(["desktop", "mobile"] as const).map((m) => html`<button type="button"
            class="px-2.5 py-1 text-[11px] rounded-full ${this.postPreviewMode === m ? "bg-hover text-ink font-medium" : "text-muted hover:text-ink"}"
            @click=${() => { this.postPreviewMode = m; }}>${m === "mobile" ? "Phone" : "Desktop"}</button>`)}
        </div>
        <linkedin-preview .text=${d.body} .mode=${this.postPreviewMode} .imageUrl=${d.image_url ?? null} .authorName=${this.linkedin?.name ?? null}
          .stats=${{ impressions: d.impressions, reactions: d.reactions, comments: d.comments }} .postedAt=${d.posted_at} .analyticsUrl=${analytics}></linkedin-preview>
      </section>`;
  }

  /** Topics: what each one is for lives in its settings. The lists filter by topic once there are two. */
  private renderTopicsPage() {
    return html`
      <div class="flex-1 min-h-0 overflow-y-auto p-3">
        <div class="max-w-[40rem] pb-6">
          ${this.verticals.length
            ? html`<div class="mana-card overflow-hidden">
              <!-- A table like Published: how each topic is doing this week, and when it last went out (2026-12-06) -->
              <div class="flex items-center gap-3 px-3 py-2 text-[12px] text-muted border-b border-line">
                <span class="flex-1 min-w-0">Topic</span>
                <span class="pub-num pub-th">${this.wide ? "This week" : "Week"}</span>
                <span class="pub-date">${this.wide ? "Last post" : "Last"}</span>
              </div>
              <ul>${this.verticals.map((v, i) => {
                const last = Math.max(0, ...this.drafts.filter((d) => d.vertical_id === v.id && d.status === "posted").map((d) => d.posted_at ?? 0));
                const week = this.postedThisWeek(v);
                return html`
                <li class="pub-row relative ${this.topicDrag.dropClass(v.id)}" draggable="true"
                  @mousedown=${() => this.topicDrag.arm(v.id)} @mouseup=${this.topicDrag.disarm}
                  @dragstart=${(e: DragEvent) => this.topicDrag.onDragStart(e, v.id)} @dragend=${this.topicDrag.onDragEnd}
                  @dragover=${(e: DragEvent) => this.topicDrag.onDragOver(e, v.id, i)} @dragleave=${this.topicDrag.onDragLeave}
                  @drop=${(e: DragEvent) => this.topicDrag.onDrop(e, v.id, i)}>
                  <button type="button" class="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-hover ${this.topicDrag.isDragging(v.id) && this.topicDrag.active ? "opacity-40" : ""}"
                    @click=${() => this.openWizard(v)}>
                    <span class="flex-1 min-w-0 text-sm text-ink truncate">${v.name}</span>
                    <span class="pub-num" title="${week} of ${v.posts_per_week} posts this week">${week} of ${v.posts_per_week}</span>
                    <span class="pub-date">${last ? ago(last) : "Not yet"}</span>
                  </button>
                </li>`;
              })}</ul></div>`
            : html`<p class="px-1 py-6 text-center text-xs text-muted">No topics yet. New topic sets one up.</p>`}
        </div>
      </div>`;
  }

  // ── sidebar ─────────────────────────────────────────────────────────────

  private navRow(label: string, opts: { icon: string; active: boolean; count?: number; badge?: string; onClick: () => void }) {
    return html`
      <button type="button" class="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-sm text-left ${opts.active ? "bg-accent-soft text-ink font-medium" : "text-muted hover:text-ink hover:bg-hover"}"
        @click=${opts.onClick}>
        ${icon(opts.icon, "w-4 h-4 shrink-0")}
        <span class="flex-1 min-w-0 truncate">${label}</span>
        ${opts.badge ? html`<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-accent-soft text-accent font-medium">${opts.badge}</span>` : nothing}
        ${opts.count ? html`<span class="text-xs text-muted">${opts.count}</span>` : nothing}
      </button>`;
  }

  private toggleNav(): void {
    this.navHidden = !this.navHidden;
    try { localStorage.setItem("cockpit.publisher_nav_hidden", this.navHidden ? "1" : "0"); } catch {}
  }

  // Drag the sidebar's right edge to resize; double-click it to reset.
  private startResize(e: PointerEvent): void {
    const handle = e.currentTarget as HTMLElement;
    const startX = e.clientX;
    const startW = this.navWidth;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => { this.navWidth = Math.min(NAV_MAX, Math.max(NAV_MIN, startW + ev.clientX - startX)); };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      try { localStorage.setItem("cockpit.publisher_nav_width", String(this.navWidth)); } catch {}
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
    e.preventDefault();
  }

  /** Shared order for the full sidebar and its collapsed icon rail. */
  private pipelineItems() {
    const count = (st: Stage[]) => this.drafts.filter((d) => st.includes(stageOf(d)!)).length;
    const list = this.view === "queue" || this.view === "post";
    return [
      { label: "Results", icon: "bar-chart", active: this.view === "results", count: 0, onClick: () => this.openResults() },
      { label: "Drafts", icon: "file-text", active: list && this.stage === "draft", count: count(["draft", "scheduled"]), onClick: () => this.setStage("draft") },
      { label: "Published", icon: "send", active: list && this.stage === "posted", count: count(["posted"]), onClick: () => this.setStage("posted") },
      // Up here with the rest (2026-12-06: down by LinkedIn he couldn't find it).
      { label: "Topics", icon: "tag", active: this.view === "topics" || (this.view === "wizard" && this.wizardFrom === "topics"), count: this.verticals.length > 1 ? this.verticals.length : 0, onClick: () => this.openTopics() },
    ];
  }

  private openTopics(): void {
    this.view = "topics";
    this.navOpen = false;
  }

  private openResults(): void {
    this.view = "results";
    this.navOpen = false;
    void this.loadInsights(true);
  }

  /** The hidden sidebar, folded to a strip of icons so it's still there. */
  private renderNavRail() {
    const btn = "relative w-9 h-9 grid place-items-center rounded-lg";
    return html`
      <aside class="below-lights shrink-0 w-12 h-full flex flex-col items-center gap-1 pt-3 pb-2 bg-surface border-r border-line/60 overflow-y-auto">
        <button type="button" class="${btn} text-muted hover:text-ink hover:bg-hover" aria-label="Show sidebar" title="Show sidebar"
          @click=${() => this.toggleNav()}>${icon("layout-sidebar")}</button>
        ${this.pipelineItems().map((it) => html`<button type="button" class="${btn} ${it.active ? "bg-accent-soft text-ink" : "text-muted hover:text-ink hover:bg-hover"}"
          aria-label=${it.label} title=${it.count ? `${it.label} (${it.count})` : it.label} @click=${it.onClick}>${icon(it.icon)}</button>`)}
        <div class="flex-1"></div>
        <button type="button" class="${btn} ${this.view === "settings" ? "bg-accent-soft text-ink" : "text-muted hover:text-ink hover:bg-hover"}"
          aria-label="Settings" title="Settings" @click=${() => { this.view = "settings"; this.navOpen = false; }}>${icon("settings")}</button>
      </aside>`;
  }

  private renderNav() {
    return html`
      ${this.wide ? html`<div class="flex justify-end pr-2 pt-3 pb-1 shrink-0">
        <button type="button" class="w-8 h-8 grid place-items-center rounded-lg text-muted hover:text-ink hover:bg-hover"
          aria-label="Hide sidebar" title="Hide sidebar" @click=${() => this.toggleNav()}>${icon("layout-sidebar")}</button>
      </div>` : nothing}
      <nav class="flex-1 min-h-0 overflow-y-auto px-2 ${this.wide ? "" : "pt-3"} pb-2" aria-label="Publisher">
        ${this.pipelineItems().map((it) => this.navRow(it.label, it))}
      </nav>
      <div class="px-2 pb-2 shrink-0 border-t border-line/60 pt-2">
        ${this.navRow("Settings", { icon: "settings", active: this.view === "settings", onClick: () => { this.view = "settings"; this.navOpen = false; } })}
      </div>`;
  }

  // ── results ─────────────────────────────────────────────────────────────

  // Results, built like a stats dashboard (2026-12-06): a row of stat cards, a chart card, then table
  // cards, with one period picker top right. Counted here from the posts themselves, so the topic filter and the
  // period apply to everything on the page. One channel card now, LinkedIn; Instagram gets its own card beside it.
  private renderResults() {
    const now = nowSec();
    const since = this.resultsRange === "all" ? 0 : now - Number(this.resultsRange) * 86400;
    const all = this.drafts.filter((d) => d.status === "posted" && !isScript(d)
      && (this.activeVerticalId == null || d.vertical_id === this.activeVerticalId));
    const posts = all.filter((d) => (d.posted_at ?? d.created_at) >= since);
    const periodWord = this.resultsRange === "all" ? "all time" : `last ${this.resultsRange} days`;
    if (!posts.length) return html`<div class="flex-1 min-h-0 overflow-y-auto p-3"><div class="max-w-[65rem]">
      <p class="mana-card px-4 py-8 text-center text-sm text-muted">Nothing published in the ${periodWord}.</p></div></div>`;

    const n = (x: number) => Math.round(x).toLocaleString();
    const k = (x: number) => x >= 10000 ? `${Math.round(x / 1000)}k` : x >= 1000 ? `${(x / 1000).toFixed(1)}k` : String(Math.round(x));
    const pct = (a: number, b: number) => b > 0 ? `${((a / b) * 100).toFixed(a / b < 0.1 ? 1 : 0)}%` : "";
    const sum = (list: PublisherDraft[], key: "impressions" | "reactions" | "comments") => list.reduce((t, d) => t + (d[key] ?? 0), 0);
    const measured = posts.filter((d) => d.impressions != null);
    const imp = sum(measured, "impressions"), reac = sum(posts, "reactions"), com = sum(posts, "comments");
    const engaged = (list: PublisherDraft[]) => { const m = list.filter((d) => d.impressions); return pct(sum(m, "reactions") + sum(m, "comments"), sum(m, "impressions")); };
    const topics = this.activeVerticalId == null ? this.verticals : this.verticals.filter((v) => v.id === this.activeVerticalId);
    const weekStart = ownerWeekStart(now);
    const thisWeek = all.filter((d) => (d.posted_at ?? 0) >= weekStart).length;
    const perWeek = topics.reduce((t, v) => t + v.posts_per_week, 0);
    const linkedin = html`<svg viewBox="0 0 24 24" class="w-4 h-4 text-[var(--link)]" fill="currentColor" aria-hidden="true"><path d="M20.45 20.45h-3.56v-5.57c0-1.33-.03-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13zM7.12 20.45H3.56V9h3.56v11.45zM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z"/></svg>`;
    const card = (head: unknown, big: string, rate: string, rateWord: string, sub: string) => html`
      <div class="mana-card px-4 py-3.5 min-w-0">
        <div class="flex items-center gap-1.5 text-[13px] text-ink">${head}</div>
        <div class="mt-1.5 flex items-baseline gap-2 min-w-0">
          <span class="text-2xl font-semibold text-ink tabular-nums">${big}</span>
          ${rate ? html`<span class="text-[15px] font-medium text-ink tabular-nums">${rate}</span><span class="text-[12px] text-muted truncate">${rateWord}</span>` : nothing}
        </div>
        <div class="mt-1 text-[12px] text-muted truncate">${sub}</div>
      </div>`;

    // The chart: impressions per month (per week for 30 or 90 days), one bar each, newest on the right.
    const weekly = this.resultsRange !== "all";
    const bucket = (sec: number) => {
      const at = new Date(sec * 1000);
      if (!weekly) return { key: `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`, label: at.toLocaleDateString(undefined, { month: "short" }) };
      const start = ownerWeekStart(sec);
      return { key: String(start), label: new Date(start * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) };
    };
    const buckets = new Map<string, { label: string; imp: number; posts: number }>();
    if (weekly) for (let t = ownerWeekStart(since); t <= now; t += 7 * 86400) { const b = bucket(t); buckets.set(b.key, { label: b.label, imp: 0, posts: 0 }); }
    else {
      const first = new Date(Math.min(...posts.map((d) => d.posted_at ?? d.created_at)) * 1000);
      for (let at = new Date(first.getFullYear(), first.getMonth(), 1); at.getTime() <= now * 1000; at.setMonth(at.getMonth() + 1)) {
        const b = bucket(at.getTime() / 1000); buckets.set(b.key, { label: b.label, imp: 0, posts: 0 });
      }
    }
    for (const d of posts) { const b = buckets.get(bucket(d.posted_at ?? d.created_at).key); if (b) { b.imp += d.impressions ?? 0; b.posts += 1; } }
    const bars = [...buckets.values()];
    const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
    const cfg: ChartConfiguration<"bar"> = {
      type: "bar",
      data: { labels: bars.map((b) => b.label), datasets: [{ label: "Impressions", data: bars.map((b) => b.imp), backgroundColor: css("--link") || "#0a66c2", borderRadius: 4, maxBarThickness: 44 }] },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { afterLabel: (c) => { const p = bars[c.dataIndex]?.posts ?? 0; return `${p} post${p === 1 ? "" : "s"}`; } } } },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { color: css("--muted") } },
          y: { beginAtZero: true, border: { display: false }, grid: { color: css("--line") }, ticks: { color: css("--muted"), maxTicksLimit: 4, callback: (v) => k(Number(v)) } },
        },
      },
    };

    // Tables: by format, and by topic when more than one is shown. Numbers right-aligned, the rate as a soft pill.
    type Row = { name: string; list: PublisherDraft[] };
    const table = (title: string, first: string, rows: Row[]) => html`
      <section class="mana-card px-4 pt-3.5 pb-1">
        <h3 class="text-[15px] font-semibold text-ink">${title}</h3>
        <table class="mt-2 w-full text-[13px] tabular-nums">
          <thead><tr class="text-muted border-b border-line">
            <th class="py-2 pr-3 text-left font-medium">${first}</th>
            <th class="py-2 pl-3 text-right font-medium">Posts</th>
            ${this.wide ? html`<th class="py-2 pl-3 text-right font-medium">Impressions</th>` : nothing}
            <th class="py-2 pl-3 text-right font-medium">${this.wide ? "Per post" : "Avg"}</th>
            ${this.wide ? html`<th class="py-2 pl-3 text-right font-medium">Reactions</th><th class="py-2 pl-3 text-right font-medium">Comments</th>` : nothing}
            <th class="py-2 pl-3 text-right font-medium">Engaged</th>
          </tr></thead>
          <tbody>${rows.map((r) => {
            const m = r.list.filter((d) => d.impressions != null);
            const ri = sum(m, "impressions");
            const e = engaged(r.list);
            return html`<tr class="border-b border-line last:border-0">
              <td class="py-2.5 pr-3 text-ink truncate max-w-[16rem]">${r.name}</td>
              <td class="py-2.5 pl-3 text-right text-ink">${r.list.length}</td>
              ${this.wide ? html`<td class="py-2.5 pl-3 text-right text-ink">${m.length ? n(ri) : ""}</td>` : nothing}
              <td class="py-2.5 pl-3 text-right text-ink">${m.length ? n(ri / m.length) : ""}</td>
              ${this.wide ? html`<td class="py-2.5 pl-3 text-right text-ink">${sum(r.list, "reactions") || ""}</td><td class="py-2.5 pl-3 text-right text-ink">${sum(r.list, "comments") || ""}</td>` : nothing}
              <td class="py-2.5 pl-3 text-right">${e ? html`<span class="pub-pill">${e}</span>` : ""}</td>
            </tr>`;
          })}</tbody>
        </table>
      </section>`;
    const byFormat: Row[] = (Object.keys(PILLAR_LABEL) as Array<PublisherDraft["pillar"]>).map((f) => ({ name: PILLAR_LABEL[f], list: posts.filter((d) => d.pillar === f) })).filter((r) => r.list.length)
      .sort((a, b) => sum(b.list, "impressions") / b.list.length - sum(a.list, "impressions") / a.list.length);
    const byTopic: Row[] = topics.map((v) => ({ name: v.name, list: posts.filter((d) => d.vertical_id === v.id) })).filter((r) => r.list.length);

    return html`
      <div class="flex-1 min-h-0 overflow-y-auto p-3">
       <div class="max-w-[65rem] space-y-3 pb-6">
        <div class="grid grid-cols-2 ${this.wide ? "lg:grid-cols-4" : ""} gap-3">
          ${card(html`${linkedin}<span>LinkedIn</span>`, measured.length ? n(imp) : "", engaged(posts), "engaged", `impressions on ${posts.length} post${posts.length === 1 ? "" : "s"}`)}
          ${card("Posts", String(posts.length), "", "", perWeek ? `${thisWeek} of ${perWeek} this week` : `${thisWeek} this week`)}
          ${card("Reactions", reac ? n(reac) : "", measured.length && reac ? k(reac / posts.length) : "", "per post", imp ? `${(reac / imp * 1000).toFixed(1)} per 1,000 impressions` : "")}
          ${card("Comments", com ? n(com) : "", com ? k(com / posts.length) : "", "per post", `on ${posts.filter((d) => d.comments).length} of ${posts.length} posts`)}
        </div>
        <section class="mana-card px-4 pt-3.5 pb-3">
          <div class="flex items-baseline justify-between gap-3">
            <h3 class="text-[15px] font-semibold text-ink">Impressions</h3>
            <span class="text-[12px] text-muted tabular-nums">${n(imp)} · ${periodWord}</span>
          </div>
          <finance-chart class="block mt-2" label="Impressions per ${weekly ? "week" : "month"}" .config=${cfg} height="220px"></finance-chart>
        </section>
        ${table("Formats", "Format", byFormat)}
        ${byTopic.length > 1 ? table("Topics", "Topic", byTopic) : nothing}
       </div>
      </div>`;
  }

  /** Results numbers from the server. Fetched when a view needs them, and
   * again when a post's status or numbers change (the poll's drafts tell). */
  private insightsFor = "";
  private async loadInsights(force = false): Promise<void> {
    const key = this.drafts.filter((d) => d.status === "posted")
      .map((d) => `${d.id}:${d.pillar}:${d.posted_at}:${d.impressions}:${d.reactions}:${d.comments}:${d.leads}`).join(",");
    if (!force && key === this.insightsFor && this.insights) return;
    this.insightsFor = key;
    try {
      const r = await fetch("/api/publisher/insights");
      if (r.ok) this.insights = ((await r.json()) as { insights: TopicInsights[] }).insights;
    } catch {}
  }

  // ── editor + AI panel ───────────────────────────────────────────────────

  private renderEditor() {
    const d = this.composing ? null : this.drafts.find((x) => x.id === this.editorId) ?? null;
    // A post the editor just created isn't in the list until the next refresh; keep the editor up meanwhile.
    if (!this.composing && !d && this.editorId !== this.createdId) return html`<p class="p-6 text-center text-xs text-muted">That post is gone.</p>`;
    const topic = this.verticals.find((v) => v.id === (d?.vertical_id ?? this.activeVerticalId)) ?? this.verticals[0];
    const others = this.drafts.filter((x) => x.id !== d?.id);
    const defaultAt = topic ? nextFreeSlot(topic, others, nowSec(), this.takenTimes(d?.id)) : null;
    return html`<publisher-editor class="${this.wide && !this.navHidden ? "" : "below-lights"} flex flex-col flex-1 min-h-0"
      .draft=${d} .topics=${this.verticals} .defaultTopicId=${this.activeVerticalId ?? this.verticals[0]?.id ?? null} .defaultScheduleAt=${defaultAt}
      .backLabel=${STAGES.find((s) => s.key === this.stage)!.label}
      .linkedinConnected=${!!this.linkedin?.connected} .webhookConfigured=${this.webhookConfigured} .twoCol=${this.twoCol} .authorName=${this.linkedin?.name ?? null}
      .renderImage=${(x: PublisherDraft) => this.renderDraftImage(x)}
      .improving=${d != null && this.improving.includes(d.id)}
      .aiWriting=${this.composing && (this.aiStartedAt !== null || this.generating)} .aiError=${this.composing ? this.aiError : ""}
      @ai-draft=${(e: CustomEvent<{ topicId: number; pillar?: PublisherDraft["pillar"]; angle?: string }>) => void this.draftWithAi(e.detail)}
      @changed=${() => void this.refresh()}
      @improved=${(e: CustomEvent<{ id: number; image: string }>) => {
        // After Improve it: make the image when there's none, or when he said what it should show.
        const x = this.drafts.find((y) => y.id === e.detail.id);
        if (x && (!x.image_url || e.detail.image) && !this.imaging.includes(x.id)) void this.genImage(x, e.detail.image);
      }}
      @opened=${(e: CustomEvent<{ id: number }>) => { this.composing = false; this.editorId = e.detail.id; this.createdId = e.detail.id; }}
      @moved=${(e: CustomEvent<{ stage: Stage }>) => this.follow(e.detail.stage)}
      @close=${() => void this.closeEditor()}
      @force-close=${() => this.leaveEditor()}></publisher-editor>`;
  }

  // ── main pane header ────────────────────────────────────────────────────

  private renderMainHeader() {
    if (this.view === "editor") return nothing;
    const list = this.view === "queue";
    const one = this.verticals.length === 1 ? this.verticals[0] : null;
    const stageLabel = STAGES.find((s) => s.key === this.stage)!.label;
    const title = this.view === "settings" ? "Settings"
      : this.view === "wizard" ? (this.wizardEditId != null ? "" : "New topic")
      : this.view === "results" ? "Results"
      : this.view === "topics" ? "Topics"
      : this.view === "post" ? ""
      : stageLabel;
    // Match the width of the active view.
    const published = list && this.stage === "posted";
    const width = this.view === "wizard" && this.wizardEditId == null ? "max-w-lg"
      : list ? "" : this.view === "results" ? "max-w-[65rem]" : "max-w-[40rem]";
    const editingTopic = this.view === "wizard" && this.wizardEditId != null;
    const back = (label: string, run: () => void) => html`<button type="button" class="flex items-center h-8 pl-1 pr-2 -ml-1 rounded-lg text-sm font-medium text-accent hover:bg-hover min-w-0"
      @click=${run}>${icon("chevron-left")} <span class="truncate">${label}</span></button>`;
    const btn = "shrink-0 w-8 h-8 grid place-items-center rounded-lg text-muted hover:text-ink hover:bg-hover";
    return html`
      <header class="${this.wide && !this.navHidden ? "" : "by-lights [--lead:12px]"} px-3 pt-3 shrink-0" style=${this.wide ? "--lights: 40px" : nothing}><div class="${width} ${this.view === "post" ? "mx-auto" : ""} w-full flex items-center gap-2 px-1 py-1">
        ${editingTopic
            ? back(this.wizardFrom === "topics" ? "Topics" : this.verticals.find((t) => t.id === this.wizardEditId)?.name ?? "Back", () => void this.closeEditForm())
          : this.view === "post"
            ? back("Published", () => this.setStage("posted"))
          : this.wide
            ? nothing
            : html`<button type="button" class="${btn} -ml-2 text-accent" aria-label="Menu" title="Menu" @click=${() => { this.navOpen = true; }}>${icon("chevron-left")}</button>`}
        <div class="${this.wide ? "flex-1 min-w-0 min-h-8 flex flex-col justify-center" : "flex-1 min-w-[4.5rem]"}">
          ${title ? html`<h3 class="text-sm font-semibold text-ink truncate" title=${title}>${title}</h3>` : nothing}
          ${list && this.stage === "draft" && one ? html`<span class="block text-[11px] text-muted tabular-nums truncate">${this.postedThisWeek(one)} of ${one.posts_per_week} posted this week</span>` : nothing}
        </div>
        ${this.view === "results" ? html`<select aria-label="Period" class="${this.wide ? "shrink-0" : "w-[7.25rem] min-w-0"} h-8 px-2 text-sm rounded-lg border border-line bg-bg text-ink"
          @change=${(e: Event) => { this.resultsRange = (e.target as HTMLSelectElement).value as "30" | "90" | "all"; }}>
          ${([["30", "Last 30 days", "30 days"], ["90", "Last 90 days", "90 days"], ["all", "All time", "All time"]] as const).map(([v, l, short]) => html`<option value=${v} ?selected=${this.resultsRange === v}>${this.wide ? l : short}</option>`)}
        </select>` : nothing}
        ${this.view === "results" && this.verticals.length > 1 ? html`<select aria-label="Topic" class="${this.wide ? "shrink-0 max-w-[10rem]" : "w-[5.5rem] min-w-0"} h-8 px-2 text-sm rounded-lg border border-line bg-bg text-ink truncate"
          @change=${(e: Event) => { const v = Number((e.target as HTMLSelectElement).value); this.setVertical(v > 0 ? v : null); this.view = "results"; }}>
          ${PICKED_TEXT}
          <option value="0" ?selected=${this.activeVerticalId === null}>${this.wide ? "All topics" : "All"}</option>
          ${this.verticals.map((v) => html`<option value=${v.id} ?selected=${this.activeVerticalId === v.id}>${v.name}</option>`)}
        </select>` : nothing}
        ${list && !published && one ? html`<button type="button" class=${btn} aria-label=${`Settings for ${one.name}`} title="Topic settings" @click=${() => this.openWizard(one)}>${icon("settings")}</button>` : nothing}
        ${list && this.verticals.length ? html`<button type="button" class="shrink-0 flex items-center gap-1.5 h-8 ${this.wide ? "px-2.5" : "w-8 justify-center"} rounded-lg text-sm font-semibold text-accent bg-accent-soft hover:brightness-105"
          title="Write a new post" aria-label="Write a new post" @click=${() => this.openCompose()}>${icon("square-pen", "w-3.5 h-3.5")}${this.wide ? " New post" : nothing}</button>` : nothing}
        ${this.view === "topics" ? html`<button type="button" class="shrink-0 flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-sm font-semibold text-accent bg-accent-soft hover:brightness-105"
          @click=${() => this.openWizard()}>${icon("plus", "w-3.5 h-3.5")} New topic</button>` : nothing}
      </div></header>`;
  }

  override render() {
    const showNav = this.wide ? !this.navHidden : this.navOpen;
    const showMain = this.wide || !this.navOpen;
    return html`
      <div class="publisher-ground relative h-full min-h-0 bg-bg p-3 lg:pl-6 overflow-hidden">
      <div class="publisher-tool-surface flex h-full min-h-0 w-full max-w-[80rem] ${this.chatOpen ? "mr-auto" : "mx-auto"} overflow-hidden rounded-lg border border-card-border shadow-[var(--card-shadow)]">
        ${this.wide && this.navHidden ? this.renderNavRail() : nothing}
        <aside class="${showNav ? "flex" : "hidden"} relative flex-col h-full min-h-0 overflow-hidden bg-surface ${this.wide ? "shrink-0 border-r border-line/60" : "flex-1 min-w-0"}"
          style=${this.wide ? `width:${this.navWidth}px` : ""}>
          ${this.renderNav()}
          ${this.wide ? html`<div class="absolute top-0 bottom-0 -right-1 w-2 z-10 cursor-col-resize hover:bg-accent/30 transition-colors" role="separator" aria-orientation="vertical"
            title="Drag to resize, double-click to reset"
            @pointerdown=${(e: PointerEvent) => this.startResize(e)}
            @dblclick=${() => { this.navWidth = NAV_DEFAULT; try { localStorage.setItem("cockpit.publisher_nav_width", String(NAV_DEFAULT)); } catch {} }}></div>` : nothing}
        </aside>
        <section class="${showMain ? "flex" : "hidden"} flex-col flex-1 min-w-0 min-h-0">
          ${this.renderMainHeader()}
          ${this.view === "wizard"
            ? (this.wizardEditId != null ? this.renderEditForm() : this.renderWizard())
            : this.view === "settings"
              ? this.renderSettingsPage()
              : this.view === "results"
                ? this.renderResults()
              : this.view === "post"
                ? this.renderPostPage()
              : this.view === "topics"
                ? this.renderTopicsPage()
              : this.view === "editor"
                  ? this.renderEditor()
                  : this.renderQueue()}
        </section>
        ${this.libraryFor !== null ? html`
          <notes-media-library .tab=${"all"}
            @close=${() => { this.libraryFor = null; }}
            @insert=${(e: CustomEvent<{ url: string }>) => {
              const target = this.libraryFor;
              this.libraryFor = null;
              const d = this.drafts.find((x) => x.id === target);
              if (d) void this.setDraftImage(d, e.detail.url);
            }}></notes-media-library>` : nothing}
        ${this.renderToast()}
        ${this.renderDialog()}
        ${this.renderDescribeDialog()}
      </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "publisher-section": PublisherSection;
  }
}
