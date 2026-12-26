// Keeps the planner (Goals / Weekly / Parked) current while the cockpit is
// open. Subscribes to the server's live feed (GET /api/live, SSE) and turns
// each change into the existing `ops-event` refresh that every section
// already handles, so no section needs to know where a change came from.
//
// Writes this tab made itself carry our CLIENT_ID and are skipped. Bursts
// (an agent park = create + delete) are coalesced into one refresh.
//
// Agent events (MCP tools announcing what they did) are stashed as a pending
// follow and signalled with `mana-agent-follow`. <planner-tabs> takes it when
// mounted; if another tool is open, <mana-app> switches to Goals first and
// the freshly mounted planner takes it on connect.
//
// Changes that file something away are the exception (`stay`, set by the MCP
// announcer for parks and goals paused or archived): not worth pulling the owner
// off what they're looking at, so pane and tab stay put and the planner only
// shows its note.

import { CLIENT_ID, post } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { refreshBackground } from "./tools-background";
import { runUiRequest, type UiRequest } from "./ui-driver";
import type { IsoWeek, OpsAction, OpsAddedKind } from "@shared/types";

type LiveRef = { kind: OpsAddedKind; id: number };
type LiveView = "goals" | "week" | "ideas";
type LiveEvent =
  | { type: "change"; scope: LiveView | "notifications" | "publisher" | "notes" | "projects" | "chat" | "settings" | "circle"; origin: string | null; file?: string }
  | { type: "open"; href: string }
  | { type: "ui"; id: string; req: UiRequest }
  | { type: "agent"; view: LiveView; note: string; week?: IsoWeek; changed: LiveRef[]; added?: LiveRef; removed?: Array<LiveRef & { title: string }>; stay?: boolean };

export type AgentFollow = Omit<Extract<LiveEvent, { type: "agent" }>, "type"> & { at: number; stay: boolean };
export type AgentFollowSignal = { stay: boolean };

// A follow older than this is stale (e.g. the planner never mounted).
const FOLLOW_TTL_MS = 3000;
let pendingFollow: AgentFollow | null = null;

export function takePendingFollow(): AgentFollow | null {
  const f = pendingFollow;
  pendingFollow = null;
  return f && Date.now() - f.at < FOLLOW_TTL_MS ? f : null;
}

const DEBOUNCE_MS = 200;

let source: EventSource | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let projectsTimer: ReturnType<typeof setTimeout> | null = null;
let hadError = false;

function dispatchRefresh(): void {
  // Pass the week being viewed: a bare refresh would jump the Weekly tab back
  // to the current week.
  const week = manaStore.getState().currentWeek ?? undefined;
  const detail: OpsAction = { action: "refresh", week };
  document.dispatchEvent(new CustomEvent("ops-event", { detail, bubbles: true, composed: true }));
}

function scheduleRefresh(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    dispatchRefresh();
  }, DEBOUNCE_MS);
}

function scheduleProjectsReload(): void {
  if (projectsTimer) clearTimeout(projectsTimer);
  projectsTimer = setTimeout(() => {
    projectsTimer = null;
    document.dispatchEvent(new Event("projects-live"));
  }, DEBOUNCE_MS);
}

// Notification changes (an agent posted a card, another device read or cleared
// one) reload the notifications slice, which also drives the sidebar dot.
let notifTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleNotificationsReload(): void {
  if (notifTimer) clearTimeout(notifTimer);
  notifTimer = setTimeout(() => {
    notifTimer = null;
    void manaStore.getState().loadNotifications().catch(() => {});
  }, DEBOUNCE_MS);
}

function onMessage(e: MessageEvent<string>): void {
  let ev: LiveEvent;
  try { ev = JSON.parse(e.data) as LiveEvent; } catch { return; }
  if (ev.type === "change" && ev.scope === "notifications") {
    if (ev.origin !== CLIENT_ID) scheduleNotificationsReload();
    return;
  }
  // Something was said in his running conversation with Mana, on WhatsApp or in another tab.
  if (ev.type === "change" && ev.scope === "chat") {
    if (ev.origin !== CLIENT_ID) void manaStore.getState().chatChanged().catch(() => {});
    return;
  }
  // The Tools screen got another background, in the chat or on another device.
  if (ev.type === "change" && ev.scope === "settings") {
    if (ev.origin !== CLIENT_ID) void refreshBackground();
    return;
  }
  // Chat or a background pass changed a Publisher draft: only the Publisher refetches.
  if (ev.type === "change" && ev.scope === "publisher") {
    document.dispatchEvent(new CustomEvent("publisher-live"));
    return;
  }
  // Chat's article pass rewrote a note: the open note reloads now, not at the next poll.
  if (ev.type === "change" && ev.scope === "notes") {
    window.dispatchEvent(new CustomEvent("mana:note-changed", { detail: { file: ev.file } }));
    return;
  }
  // WhatsApp brought somebody in Circles a new day: an open Circles reads again.
  if (ev.type === "change" && ev.scope === "circle") {
    document.dispatchEvent(new CustomEvent("circle-live"));
    return;
  }
  if (ev.type === "change" && ev.scope === "projects") {
    scheduleProjectsReload();
    return;
  }
  // An agent opened a screen for him (app_open): only the tab he's looking at
  // follows, so a phone in his pocket stays where it was.
  // The chat works the screen: only the tab he's looking at answers.
  if (ev.type === "ui") {
    if (document.visibilityState !== "visible") return;
    void runUiRequest(ev.req).catch((e: unknown) => ({ error: e instanceof Error ? e.message : "failed on screen" }))
      .then((result) => post("/api/live/ui/result", { id: ev.id, result })).catch(() => { /* the chat times out and says so */ });
    return;
  }
  if (ev.type === "open") {
    if (document.visibilityState === "visible" && /^#\/[\w\-/:.%]*$/.test(ev.href)) location.hash = ev.href;
    return;
  }
  if (ev.type === "change" && ev.origin !== CLIENT_ID) scheduleRefresh();
  if (ev.type === "agent") {
    const { type: _type, ...rest } = ev;
    // MCP servers started before the flag existed send no `stay`; for them
    // only park_commitment announces the Parked view, so that view means a park.
    const stay = ev.stay ?? ev.view === "ideas";
    pendingFollow = { ...rest, at: Date.now(), stay };
    const detail: AgentFollowSignal = { stay };
    document.dispatchEvent(new CustomEvent("mana-agent-follow", { detail }));
  }
}

export function startLiveSync(): void {
  if (source || typeof EventSource === "undefined") return;
  source = new EventSource("/api/live");
  source.onmessage = onMessage;
  // EventSource reconnects on its own (server sends retry: 2000). After a
  // drop, e.g. a cockpit deploy, refetch once since events may have been missed.
  source.onerror = () => { hadError = true; };
  source.onopen = () => {
    if (hadError) {
      hadError = false;
      scheduleRefresh();
      scheduleNotificationsReload();
      scheduleProjectsReload();
      void refreshBackground();
    }
  };
}

export function stopLiveSync(): void {
  source?.close();
  source = null;
  if (timer) clearTimeout(timer);
  timer = null;
  if (notifTimer) clearTimeout(notifTimer);
  notifTimer = null;
  if (projectsTimer) clearTimeout(projectsTimer);
  projectsTimer = null;
}
