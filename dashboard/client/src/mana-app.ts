import { html, nothing, render } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "./base/tailwind-element";
import { ListNavController } from "./lib/list-nav-controller";
import { forgetView, manaStore, type RightPaneMode } from "./store/mana-store";
import { bindStore } from "./store/lit-binding";
import { internalToolHref, canOpenTool, pageAddress, paneHref, parseToolRoute } from "./lib/tool-routes";
import { SITE } from "./lib/site";

/** The public website shows an article at its own path, /notes/<slug>; every pane lives on a # route at the root. */
const offRoot = (): boolean => !!import.meta.env.VITE_DEMO && location.pathname !== "/";
const atRoot = (href: string): string => (offRoot() && !href.startsWith("/") ? `/${href}` : href);
import { appIconSrc } from "./lib/app-icons";
import { setOwnerTimeZone } from "./lib/owner-time";
import { setAiProviders } from "./lib/ai-providers";
import { flipFrom, startLiveDrag, type LiveDragState } from "./lib/live-reorder";
import { OPEN_SETTINGS } from "./components/tools/tools-launcher";
import { markToolsDropTarget, overToolsGrid, PIN_DROP, PIN_HOVER, type PinPoint } from "./lib/sidebar-pin";
import { openToolContextMenu } from "./components/tools/tool-context-menu";
import { DEFAULT_OPEN_SHORTCUT, OPEN_SHORTCUT_SETTING, matchesShortcut, parseShortcut, shortcutLabel } from "./components/companion/dictation";
import { type ChatBox, type ChatBoxMode, type Edge, defaultBox, fitBox, isMoved, moveBox, parseBox, resetBox, resizeBox, toggleList } from "./lib/chat-box";
import {
  type ThemeMode,
  MODE_KEY,
  RESOLVED_KEY,
  readMode,
  resolveDark,
  nextAutoFlip,
} from "./theme";

// Side-effect imports register every <custom-element> the shell composes.
// Each component file calls @customElement() on load.
import "./components/chat";
import "./components/goals";
import "./components/week";
import "./components/notes";
import "./components/settings";
import "./components/ui";
import "./components/grocery";
import "./components/office";
import "./components/inbox";
import "./components/notifications";
import "./components/tools/tools-launcher";
import "./components/finance";
import "./components/circle";
import "./components/learn/learn-loader";
import "./components/been-to/been-to-loader";
import "./components/quran/quran-loader";
import "./components/books/books-loader";
import "./components/lapbook/lapbook-loader";
import "./components/whatsapp/whatsapp-loader";
import "./components/quran/now-playing";
import "./components/members";
import "./components/publisher";
import "./components/notifications";
import "./components/ideas/ideas-section";
import "./components/planner-tabs";
import "./components/companion/mana-companion";
import { startLiveSync, stopLiveSync, type AgentFollowSignal } from "./lib/live-sync";
import { paneOpening } from "./lib/api-cache";
import { startWarmUp } from "./lib/prefetch";

import { openToolSwitcher } from "./components/tools/tool-switcher";
import { EXTENSION_SCREENS, extensionScreen } from "./lib/screens";
import { sheetSwipe } from "./lib/sheet-swipe";
import {
  BAR_H, CHAT, DOCK_GROW, DOCK_GROW_SETTING, canDesktop, closeApp, desktopStore, dockGrow, focusApp, frontPage, frontWindow, isOpen, keepAddress, minimizeApp,
  onComputerChange, openApp, placeApp, showApps, topStrip, windowOf,
} from "./lib/desktop";
import { findWin } from "./lib/window-manager";
import { openMenu, type MenuEntry } from "./components/ui/open-menu";
import { changeBackground } from "./lib/tools-background";

type Theme = "light" | "dark";
/** A screen that is its own world (the office, a learning path): the owl waits outside it, still mounted. */
const ownWorld = (key: string): boolean => key === "learn" || !!extensionScreen(key)?.hideCompanion;

// Right-pane mode registry. Each entry adds a switchable view to the right
// pane. To add a new mode: append a row here, widen RightPaneMode in the
// store, and add a case to renderRightPaneContent(). The desktop mode
// switcher renders one chip per entry; with one mode it's hidden.
//
// `ownerOnly` modes are filtered out for member users — the chip never
// renders for them and the store falls back to a non-owner-only mode if
// localStorage points at a forbidden one.
// `icon` is a registered lucide name (see lucide-icons.ts) shown on mobile,
// where the header is too tight for text labels. Desktop keeps the words.
type PaneModeRow = { key: RightPaneMode; label: string; icon: string; ownerOnly?: boolean };
const CORE_PANE_MODES: ReadonlyArray<PaneModeRow> = [
  { key: "goals", label: "Goals", icon: "target" },
  { key: "grocery", label: "Shopping", icon: "shopping-cart" },
  { key: "finance", label: "Finance", icon: "wallet" },
  { key: "circle", label: "Circles", icon: "circle" },
  { key: "learn", label: "Learn", icon: "graduation-cap" },
  { key: "been-to", label: "Been to", icon: "globe" },
  { key: "quran", label: "Quran", icon: "book" },
  { key: "books", label: "Books", icon: "library" },
  { key: "lapbook", label: "Lap Book", icon: "baby" },
  { key: "office", label: "Projects", icon: "briefcase", ownerOnly: true },
  { key: "publisher", label: "Publisher", icon: "megaphone", ownerOnly: true },
  // The WhatsApp watcher on the Pro: its status, drafts to approve, watched chats and what it filed.
  { key: "whatsapp", label: "ManaMeet", icon: "messages-square", ownerOnly: true },
  // Notes are per-person, scoped to each user's vault subtree server-side.
  // The legacy `canvas` key is retained so existing saved routes still open Notes.
  // On the public website Notes holds the published articles, so it's the Blog there.
  { key: "canvas", label: import.meta.env.VITE_DEMO ? "Blog" : "Notes", icon: "file-text" },
  // Notifications — a first-class tool (registry-backed), with an unread badge
  // on its rail icon. Replaces the old top-bar bell dropdown.
  { key: "members", label: "Members", icon: "users", ownerOnly: true },
  { key: "notify", label: "Notifications", icon: "bell" },
  // The tools launcher (app grid). A pinned mode, not a registry tool, so it
  // always shows and can't itself be moved.
  { key: "tools", label: "Tools", icon: "layout-grid" },
];
// The extensions' screens join at the place each names (lib/screens.ts).
const RIGHT_PANE_MODES: ReadonlyArray<PaneModeRow> = EXTENSION_SCREENS.reduce<PaneModeRow[]>((rows, s) => {
  const row = { key: s.key, label: s.label, icon: s.icon, ...(s.ownerOnly ? { ownerOnly: true } : {}) };
  const at = s.before ? rows.findIndex((r) => r.key === s.before) : -1;
  if (at < 0) rows.push(row); else rows.splice(at, 0, row);
  return rows;
}, [...CORE_PANE_MODES]);

// Sidebar hues: one colour per group, neutral selected-row wash.
const NAV_GROUP: Record<RightPaneMode, string> = {
  "been-to": "personal", quran: "personal", books: "personal", lapbook: "personal",
  goals: "personal", grocery: "personal", finance: "personal", circle: "personal", learn: "personal",
  office: "studio", publisher: "studio",
  // On the public site the Blog sits with About and Chat, and WhatsApp right under About, so they sort with them.
  canvas: import.meta.env.VITE_DEMO ? "personal" : "studio",
  whatsapp: import.meta.env.VITE_DEMO ? "personal" : "studio",
  members: "workspace", notify: "workspace", tools: "workspace", inbox: "personal", settings: "workspace",
  ...Object.fromEntries(EXTENSION_SCREENS.map((s) => [s.key, s.group])),
};
const APPEARANCE_MODES: ReadonlyArray<[ThemeMode, string, string]> = [["auto", "sunrise", "Auto"], ["light", "sun", "Light"], ["dark", "moon", "Dark"]];
/** Whose face the public website's top bar shows: nobody's account, so Mana's. */
const SITE_PERSON = { name: "Mana", src: import.meta.env.BASE_URL + "office-avatars/mana-owl.webp", initials: "" };
// Private tools that are not part of the public website.
const DEMO_HIDDEN: ReadonlySet<RightPaneMode> = new Set(["members", "notify", "office"]);
const TOOL_HUE: Record<RightPaneMode, string> = {
  "been-to": "var(--nsc-teal)", quran: "var(--nsc-green)", books: "var(--nsc-green)", lapbook: "var(--nsc-orange)",
  goals: "#3b82f6", grocery: "#3b82f6", finance: "#3b82f6", circle: "#3b82f6", learn: "#3b82f6",
  office: "#f43f5e", publisher: "#f43f5e", canvas: "#f43f5e", whatsapp: "#f43f5e",
  members: "#10b981", notify: "#10b981", inbox: "#3b82f6", tools: "var(--ink)", settings: "var(--ink)",
  ...Object.fromEntries(EXTENSION_SCREENS.map((s) => [s.key, s.hue])),
};

interface ManaUser {
  login: string;
  displayName: string;
  profilePic: string | null;
  role: "owner" | "member";
  /** "dev" only on the local dev copy (MANA_ENV=dev). */
  env?: "dev";
  /** The owner's IANA zone (the server's owner file). */
  timeZone?: string;
  /** Which AI accounts this Mana runs on (the owner file's ai block, never its keys). */
  aiProviders?: { claude: string; openai: string };
}

@customElement("mana-app")
export class ManaApp extends TailwindElement {
  @state() private theme: Theme = "light"; // resolved (what's on <html data-theme>)
  @state() private themeMode: ThemeMode = "auto"; // the user's choice
  private themeTimer: ReturnType<typeof setTimeout> | null = null;
  @state() private menuOpen = false;
  @state() private toolSwitcherOpen = false;
  private dismissSwitcher?: () => void;
  private accountPortal: HTMLDivElement | null = null;
  private accountAnchor: HTMLButtonElement | null = null;
  private accountUp = false;
  private navTooltip: HTMLDivElement | null = null;
  private navTooltipAnchor: HTMLElement | null = null;

  // Body portal keeps collapsed-rail labels outside the nav's scroll clip.
  // No timer or entrance transition: labels appear on the triggering event.
  private showNavTooltip = (e: Event): void => {
    if (e instanceof PointerEvent && e.pointerType !== "mouse") return;
    const button = (e.target as Element).closest<HTMLElement>("button, a");
    if (!button?.closest(".mana-sidebar.is-collapsed, .mana-dock") || this.menuOpen || this.navLive) return;
    const label = button.getAttribute("aria-label");
    if (!label || this.navTooltipAnchor === button) return;
    this.hideNavTooltip();
    const tip = document.createElement("div");
    tip.id = "mana-nav-tooltip";
    tip.className = "mana-nav-tooltip";
    tip.setAttribute("role", "tooltip");
    tip.textContent = label;
    document.body.appendChild(tip);
    this.navTooltip = tip;
    this.navTooltipAnchor = button;
    button.setAttribute("aria-describedby", `${button.getAttribute("aria-describedby") || ""} ${tip.id}`.trim());
    this.placeNavTooltip();
  };
  private placeNavTooltip = (): void => {
    const tip = this.navTooltip, anchor = this.navTooltipAnchor?.getBoundingClientRect();
    if (!tip || !anchor) return;
    const bounds = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(anchor.right + (this.desktop ? 18 : 8), window.innerWidth - bounds.width - 8))}px`;
    tip.style.top = `${Math.max(8, Math.min(anchor.top + (anchor.height - bounds.height) / 2, window.innerHeight - bounds.height - 8))}px`;
  };
  private leaveNavTooltip = (e: FocusEvent | PointerEvent): void => {
    if (e.relatedTarget instanceof Node && this.navTooltipAnchor?.contains(e.relatedTarget)) return;
    this.hideNavTooltip();
  };
  private hideNavTooltip = (): void => {
    if (this.navTooltipAnchor) {
      const ids = (this.navTooltipAnchor.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== "mana-nav-tooltip");
      if (ids.length) this.navTooltipAnchor.setAttribute("aria-describedby", ids.join(" "));
      else this.navTooltipAnchor.removeAttribute("aria-describedby");
    }
    this.navTooltip?.remove();
    this.navTooltip = null;
    this.navTooltipAnchor = null;
  };
  private closeAccount = (): void => {
    this.menuOpen = false;
    if (this.accountPortal) {
      render(nothing, this.accountPortal);
      this.accountPortal.remove();
      this.accountPortal = null;
    }
  };
  private onShellKey = (e: KeyboardEvent): void => {
    if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      this.searchOpen = !this.searchOpen;
      return;
    }
    // ⌘N starts a new chat from any page. Notes takes it for a new note while it has the keys.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === "KeyN" && manaStore.getState().settings["cockpit.chat_hidden"] !== "1") {
      e.preventDefault();
      if (!e.repeat) void this.newChat();
      return;
    }
    const open = parseShortcut(manaStore.getState().settings?.[OPEN_SHORTCUT_SETTING]) ?? parseShortcut(DEFAULT_OPEN_SHORTCUT)!;
    if (!e.repeat && matchesShortcut(open, e)) {
      e.preventDefault();
      this.toggleChat();
      return;
    }
    if (e.key !== "Escape") return;
    this.hideNavTooltip();
    if (this.drawerOpen) { this.drawerOpen = false; return; }
    if (this.menuOpen) { this.closeAccount(); this.accountAnchor?.focus(); }
  };
  private onAccountOutside = (e: Event): void => {
    if (this.menuOpen && !e.composedPath().includes(this.accountAnchor!) && !e.composedPath().includes(this.accountPortal!)) this.closeAccount();
  };
  @state() private railCollapsed = localStorage.getItem("cockpit.rail_collapsed") === "1";
  @state() private searchOpen = false;
  // Phones: the sidebar (tools, chats, search, + New) slides in as a drawer.
  @state() private drawerOpen = false;
  // Expanded sidebar width in px, dragged from its right edge.
  private static readonly SIDEBAR_MIN = 184;
  private static readonly SIDEBAR_MAX = 420;
  @state() private sidebarWidth = ManaApp.loadSidebarWidth();
  private static loadSidebarWidth(): number {
    const n = Number(localStorage.getItem("cockpit.sidebar_width"));
    return Number.isFinite(n) && n > 0 ? Math.max(ManaApp.SIDEBAR_MIN, Math.min(ManaApp.SIDEBAR_MAX, n)) : 240;
  }
  // Mobile opens the app home, or the exact app in a deep link.
  @state() private mobileTab: "chat" | "ops" = "ops";
  // Drag-to-reorder for the desktop rail.
  // Order is a list of mode keys, persisted server-side (per-user) so it syncs
  // across devices; localStorage is just a first-paint cache.
  @state() private navOrder: string[] = ManaApp.loadNavOrder();
  @state() private navDragKey: string | null = null;
  @state() private navDragOverKey: string | null = null;
  private navDragPos: "before" | "after" | null = null;
  private navDragAxis: "x" | "y" = "y";
  private navPress: { key: string; axis: "x" | "y"; x: number; y: number; start: PointerEvent } | null = null;
  /** A sidebar drag in progress: the item rides under the pointer, the others slide (lib/live-reorder). */
  @state() private navLive: LiveDragState | null = null;
  private navStopDrag?: () => void;
  private justNavDragged = false;
  /** A Tools icon held over the sidebar: where it would land (lib/sidebar-pin). */
  @state() private pinHover: { key: string; over: string | null; pos: "before" | "after" } | null = null;
  private orderedNavKeys: string[] = [];
  private static loadNavOrder(): string[] {
    try {
      const arr = JSON.parse(localStorage.getItem("cockpit.nav_order") || "[]");
      return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  }
  @state() private me: ManaUser | null = null;
  @state() private toolRoute = parseToolRoute(location.hash);
  private get standaloneTool(): RightPaneMode | null {
    return this.toolRoute?.standalone ? this.toolRoute.mode : null;
  }
  // Desktop chat box (see lib/chat-box): minimized to a button, a floating
  // window, or maximized over the tool. One box for every tool, so switching
  // tools never moves it. Per device in localStorage, so the phone (which keeps
  // its Chat/Back switch) and the laptop don't fight.
  private static readonly BOX_KEY = import.meta.env.VITE_DEMO ? "mana.demo.chat_window" : "cockpit.chat_window";
  private static readonly OWL_KEY = `${ManaApp.BOX_KEY}.owl`;
  @state() private owlPosition = ManaApp.loadOwlPosition();
  private owlDrag: { id: number; x: number; y: number; dx: number; dy: number; position?: { x: number; y: number } } | null = null;
  private owlDragged = false;

  private static loadOwlPosition(): { x: number; y: number } | null {
    try {
      const point = JSON.parse(localStorage.getItem(ManaApp.OWL_KEY) ?? "null");
      if (point && [point.x, point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return point;
    } catch { /* storage unavailable */ }
    return null;
  }
  // The divider split this replaced: a chat folded shut there starts minimized.
  private static readonly OLD_SPLIT_KEY = import.meta.env.VITE_DEMO ? "mana.demo.split_pct_global" : "cockpit.split_pct_global";
  @state() private chatBox: ChatBox = defaultBox(window.innerHeight);
  // The chat list's search, in the box's left column.
  @state() private chatQuery = "";
  private boxDrag: { x: number; y: number; start: ChatBox; edge: Edge | null } | null = null;

  private unsubSettings?: () => void;
  private unsubRightPaneMode?: () => void;
  private unsubTools?: () => void;
  private unsubOneChat?: () => void;
  private unsubNotif?: () => void;
  private unsubMessages?: () => void;
  // A reply that arrived while the chat was tucked away (minimized on desktop,
  // closed on the phone) puts a dot on the avatar bubble and the Chat tab.
  // Loading a chat's history or switching chats never counts as new.
  private unreadReply = false;
  private notifTimer?: ReturnType<typeof setInterval>;
  // The pane on screen as last told to the API cache (lib/api-cache.ts), and
  // the id of that opening. Bumping paneEpoch re-mounts the pane.
  private openedPane: RightPaneMode | null = null;
  // The desktop (lib/desktop.ts): on a computer every page and the chat are windows, and the Dock and a top bar take the
  // place of the sidebar. Its drawing (components/desktop) is only downloaded where it's on.
  private desktop = false;
  @state() private deskUi: typeof import("./components/desktop") | null = null;
  private deskFailed = false;
  private settingsIn = false;
  /** The page the address is about: the front window, the chat aside. */
  private shownPage: string | null = null;
  private unsubDesk?: () => void;
  private stopComputer?: () => void;
  private cacheOpenId = 0;
  @state() private paneEpoch = 0;

  override connectedCallback(): void {
    super.connectedCallback();

    // Pull settings + threads on boot. Each section component fetches its
    // own slice on its own connect; the shell just kicks the global ones.
    const state = manaStore.getState();
    // Give the initial screen a history entry too, so Back can restore it
    // after the first sidebar or launcher navigation.
    // The public demo's bare address already means About (tool-routes.ts),
    // so the website keeps its clean URL.
    if (!location.hash && !import.meta.env.VITE_DEMO) {
      // Phones open on the Tools grid.
      const landing = matchMedia("(max-width: 1023px)").matches ? "tools" : state.rightPaneMode;
      const front = this.wantsDesktop() ? findWin(desktopStore.getState().desk, frontPage() ?? "") : undefined;
      history.replaceState(null, "", front?.href ?? paneHref(landing));
      this.toolRoute = parseToolRoute(location.hash);
    }
    if (this.toolRoute) state.setRightPaneMode(this.toolRoute.mode);
    void state.loadSettings().then(() => this.applyTheme(), () => undefined).then(() => { this.settingsIn = true; this.requestUpdate(); });
    void state.loadThreads();
    // The placement registry controls which tools are pinned in the sidebar.
    // Every supported pane can also open directly from the Tools launcher.
    void state.loadTools();
    // Notifications now surface as a tool (the rail badge + the notify pane), so
    // the polling that used to live in the bell moves here — it must run whether
    // or not the notify pane is open, to keep the rail badge fresh.
    void state.loadNotifications();
    this.notifTimer = setInterval(() => void manaStore.getState().loadNotifications(), 60_000);
    // Tool-nav order syncs across devices: localStorage gives an instant first
    // paint, then the server value (authoritative) overwrites it.
    void this.fetchNavOrder();

    // Identity badge — derived from the tailscale headers server-side.
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((u: ManaUser | null) => {
        if (u) this.me = u;
        setOwnerTimeZone(u?.timeZone);
        setAiProviders(u?.aiProviders);
        if (u?.env === "dev") void import("./lib/dev-marker").then((m) => m.showDevMarker());
        // Pull the other tabs' code and data in the background once the first
        // view has loaded, now that we know which tabs this person can open.
        if (u && !import.meta.env.VITE_DEMO) startWarmUp({
          order: () => this.orderedNavKeys as RightPaneMode[],
          canOpen: (mode) => this.canOpenPane(mode),
          active: () => this.openedPane,
        });
      })
      .catch(() => undefined);

    // Re-apply theme whenever the settings slice changes (e.g. the settings
    // page writes cockpit.theme — we want to react without a full reload).
    this.unsubSettings = bindStore(this, manaStore, (s) => s.settings);
    // Re-render when the right-pane mode flips so the section content + the
    // mobile/desktop switcher labels stay in sync.
    this.unsubRightPaneMode = manaStore.subscribe((next, previous) => {
      if (next.rightPaneMode === previous.rightPaneMode) return;
      if (this.desktop) { this.onDeskMode(next.rightPaneMode); return; }
      // The public website: an article's title leaves the tab with the article.
      if (SITE && previous.rightPaneMode === "canvas") document.title = SITE.title;
      // The companion also opens panes through the store. Keep those moves
      // in the same history as sidebar and launcher navigation.
      if (this.toolRoute?.mode !== next.rightPaneMode) {
        const href = paneHref(next.rightPaneMode);
        if (location.hash !== href || offRoot()) history.pushState(null, "", atRoot(href));
        this.toolRoute = parseToolRoute(href);
      }
      this.requestUpdate();
    });
    // Re-render when placement changes (toggle in the launcher) so a tool
    // appears/disappears from the nav immediately.
    this.unsubTools = bindStore(this, manaStore, (s) => s.tools);
    this.unsubOneChat = bindStore(this, manaStore, (s) => s.oneChat);
    // Re-render when the unread count changes so the rail's notify badge updates.
    this.unsubNotif = bindStore(this, manaStore, (s) => s.notificationsUnread);
    this.unsubMessages = manaStore.subscribe((next, previous) => {
      if (next.messages === previous.messages) return;
      const grew = next.currentThreadId === previous.currentThreadId && previous.messages.length > 0 && next.messages.length > previous.messages.length;
      const behind = this.desktop && !!this.querySelector(`[data-win="${CHAT}"][data-resting]`);
      const away = window.matchMedia("(min-width: 1024px)").matches ? this.chatMinimized || behind : this.mobileTab !== "chat";
      if (grew && away && next.messages.at(-1)?.role === "mentor" && next.messages.at(-1)?.tool_calls?.channel !== "whatsapp") this.unreadReply = true;
      this.requestUpdate();
    });

    window.addEventListener("settings-close", this.onSettingsClose);
    window.addEventListener(PIN_HOVER, this.onPinHover);
    window.addEventListener(OPEN_SETTINGS, this.onOpenSettings);
    window.addEventListener(PIN_DROP, this.onPinDrop);
    document.addEventListener("keydown", this.onShellKey);
    document.addEventListener("mana-reveal-chat", this.onRevealChat);
    document.addEventListener("pointerdown", this.onAccountOutside);
    document.addEventListener("scroll", this.closeAccount, true);
    window.addEventListener("resize", this.closeAccount);
    document.addEventListener("scroll", this.hideNavTooltip, true);
    window.addEventListener("resize", this.hideNavTooltip);

    // Restore the chat box (one for every tool).
    this.chatBox = this.loadBox();
    window.addEventListener("resize", this.onWindowResize);

    // Cross-device sync (lightweight): when the tab becomes visible again,
    // refetch the thread list + the currently-open thread's messages so any
    // chats sent from another device show up.
    document.addEventListener("visibilitychange", this.onVisible);
    window.addEventListener("focus", this.onVisible);

    // Hash routes support Tools breadcrumbs, sidebar destinations, and legacy dedicated rooms.
    window.addEventListener("hashchange", this.onHashChange);
    // The public website: Back and Forward between an article's own path (/notes/<slug>) and the panes.
    if (import.meta.env.VITE_DEMO) window.addEventListener("popstate", this.onHashChange);

    // Live planner updates: agent (MCP) and other-device writes show up
    // without a reload. The demo build has no server to stream from.
    if (!import.meta.env.VITE_DEMO) startLiveSync();
    document.addEventListener("mana-show-app", this.onShowApp);
    document.addEventListener("mana-agent-follow", this.onAgentFollow);
    window.addEventListener("mana-cache-stale", this.onCacheStale);
    this.unsubDesk = desktopStore.subscribe((now, before) => {
      if (!this.desktop) return;
      if (now.desk !== before.desk) this.followDesk();
      this.requestUpdate();
    });
    this.stopComputer = onComputerChange(() => this.requestUpdate());
  }

  // The pane painted from the API cache and the server has since answered with
  // something newer: re-mount it on the fresh copy. The cache only says so
  // while nobody has touched the page since the pane opened.
  private onCacheStale = (e: Event): void => {
    if (this.desktop) return; // each window sees to its own (components/desktop)
    if ((e as CustomEvent<{ openId: number }>).detail?.openId !== this.cacheOpenId || !this.openedPane) return;
    this.cacheOpenId = paneOpening(this.openedPane);
    this.paneEpoch++;
  };

  // The route guard plus the tool registry's owner flag.
  private canOpenPane(mode: RightPaneMode): boolean {
    const isOwner = this.me?.role === "owner";
    if (import.meta.env.VITE_DEMO && DEMO_HIDDEN.has(mode)) return false;
    return canOpenTool(mode, isOwner) && (!manaStore.getState().tools.find((t) => t.name === mode)?.ownerOnly || isOwner);
  }

  // An agent changed goals/week/parked: bring the planner into view. The
  // planner itself picks the tab, week and highlight (see lib/live-sync.ts).
  // A standalone room for another tool stays put, and on mobile we don't
  // pull the person out of chat. A park or a goal paused or archived stays put
  // too (`stay`): it files something away.
  private onAgentFollow = (e: Event): void => {
    if ((e as CustomEvent<AgentFollowSignal | null>).detail?.stay) return;
    if (this.standaloneTool && this.standaloneTool !== "goals") return;
    if (manaStore.getState().rightPaneMode === "goals") return;
    if (this.desktop) this.openOnDesk("goals", null, true);
    else this.setRightPaneMode("goals");
  };

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.themeTimer) clearTimeout(this.themeTimer);
    this.unsubSettings?.();
    this.unsubRightPaneMode?.();
    this.unsubTools?.();
    this.unsubOneChat?.();
    this.unsubNotif?.();
    this.unsubMessages?.();
    this.unsubDesk?.();
    this.stopComputer?.();
    if (this.desktop) this.leaveDesktop();
    if (this.notifTimer) clearInterval(this.notifTimer);
    stopLiveSync();
    document.removeEventListener("mana-show-app", this.onShowApp);
    document.removeEventListener("mana-agent-follow", this.onAgentFollow);
    window.removeEventListener("mana-cache-stale", this.onCacheStale);
    window.removeEventListener("settings-close", this.onSettingsClose);
    window.removeEventListener(PIN_HOVER, this.onPinHover);
    window.removeEventListener(OPEN_SETTINGS, this.onOpenSettings);
    window.removeEventListener(PIN_DROP, this.onPinDrop);
    document.removeEventListener("keydown", this.onShellKey);
    document.removeEventListener("mana-reveal-chat", this.onRevealChat);
    document.removeEventListener("pointerdown", this.onAccountOutside);
    document.removeEventListener("scroll", this.closeAccount, true);
    window.removeEventListener("resize", this.closeAccount);
    document.removeEventListener("scroll", this.hideNavTooltip, true);
    window.removeEventListener("resize", this.hideNavTooltip);
    window.removeEventListener("resize", this.onWindowResize);
    this.hideNavTooltip();
    this.closeAccount();
    this.dismissSwitcher?.();
    document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("focus", this.onVisible);
    window.removeEventListener("hashchange", this.onHashChange);
    if (import.meta.env.VITE_DEMO) window.removeEventListener("popstate", this.onHashChange);
    if (this.boxDrag) this.onBoxPointerUp();
    this.opsEl?.removeEventListener("scroll", this.onOpsScroll);
  }

  // The chat works the screen (lib/ui-driver): on a phone, show the app, not the chat.
  private onShowApp = (): void => { this.mobileTab = "ops"; };

  private onHashChange = (e: Event): void => {
    this.dismissSwitcher?.();
    // A pane link followed from an article's path (/notes/<slug>#/app/goals): the panes live at the root.
    if (offRoot() && location.hash && !location.hash.startsWith("#/notes/")) history.replaceState(history.state, "", atRoot(location.hash));
    if (this.desktop && this.onDeskAddress(e)) return;
    this.toolRoute = parseToolRoute(location.hash);
    if (this.toolRoute) {
      const state = manaStore.getState();
      if (state.rightPaneMode !== this.toolRoute.mode) state.setRightPaneMode(this.toolRoute.mode);
      this.mobileTab = "ops";
    }
  };

  // Keyboard nav for the Goals/Week right pane via the shared controller.
  // Each row component sets data-row-key="goal:N" / "kr:N" / "commit:N".
  // Space on a focused KR or commit toggles done; goals have no done flag.
  private rowNav = new ListNavController(this, {
    selector: "[data-row-key]",
    active: () => !this.desktop || frontWindow() === "goals",
    getKey: () => manaStore.getState().focusedRowKey,
    setKey: (k) => manaStore.getState().setFocusedRowKey(k),
    onToggle: (key) => {
      const [kind, idStr] = key.split(":");
      const id = Number(idStr);
      if (!Number.isFinite(id)) return;
      const state = manaStore.getState();
      if (kind === "kr") {
        const kr = state.goals.flatMap((g) => g.keyResults ?? []).find((k) => k.id === id);
        if (kr) void state.updateKeyResult(id, { done: !kr.done });
      } else if (kind === "commit") {
        const c = state.commitments.find((x) => x.id === id);
        if (c) void state.updateCommitment(id, { done: !c.done });
      }
      // goal: no-op
    },
  });

  private onVisible = (): void => {
    if (document.visibilityState === "hidden") return;
    const s = manaStore.getState();
    void s.loadThreads();
    if (s.currentThreadId != null) void s.loadMessages(s.currentThreadId);
    // Right pane: goals + this week's commits — so changes made on another
    // device show up the moment this one comes back into focus.
    void s.loadGoals();
    void s.loadCommitments();
    void s.loadNotifications();
  };

  override updated(): void {
    // Settings slice may have updated → re-read theme.
    this.applyTheme();
    this.restoreOpsScroll();
    if (this.menuOpen) this.paintAccountMenu();
    if (!(this.railCollapsed || this.desktop) || !this.navTooltipAnchor?.isConnected) this.hideNavTooltip();
  }

  // ── Desktop chat box ─────────────────────────────────────────────────────
  private get chatMinimized(): boolean {
    if (this.desktop) return findWin(desktopStore.getState().desk, CHAT)?.min !== false;
    return this.chatBox.mode === "min";
  }
  private loadBox(): ChatBox {
    let raw: string | null = null;
    let fallback: ChatBoxMode = import.meta.env.VITE_DEMO ? "min" : "open";
    try {
      raw = localStorage.getItem(ManaApp.BOX_KEY);
      if (Number(localStorage.getItem(ManaApp.OLD_SPLIT_KEY) ?? "50") <= 0) fallback = "min";
    } catch {}
    return parseBox(raw, window.innerHeight, fallback);
  }
  private saveBox(): void {
    try {
      localStorage.setItem(ManaApp.BOX_KEY, JSON.stringify(this.chatBox));
    } catch {}
  }
  // Seeing the chat, however it was opened, reads the reply.
  protected override willUpdate(): void {
    this.settleDesktop();
    const wide = window.matchMedia("(min-width: 1024px)").matches;
    if (this.unreadReply && (wide ? !this.chatMinimized : this.mobileTab === "chat")) this.unreadReply = false;
  }
  private setChatMode(mode: ChatBoxMode): void {
    if (mode !== "min") this.unreadReply = false;
    if (this.desktop) {
      if (mode === "min") this.querySelector("mana-desktop")?.minimize(CHAT);
      else { focusApp(CHAT); void this.focusComposer(); }
      return;
    }
    this.chatBox = { ...this.chatBox, mode };
    this.saveBox();
    if (mode !== "min") void this.focusComposer();
  }
  private async focusComposer(): Promise<void> {
    await this.updateComplete;
    await this.querySelector("mana-desktop")?.updateComplete;
    this.querySelector<HTMLTextAreaElement>(".mana-chat-card chat-composer textarea, .wa-assistant:not([hidden]) chat-composer textarea")?.focus();
  }
  private onWindowResize = (): void => { this.requestUpdate(); };
  private toggleChatList = (): void => {
    this.chatBox = toggleList(fitBox(this.chatBox, window.innerWidth, window.innerHeight), window.innerWidth, window.innerHeight);
    if (!this.chatBox.list) this.chatQuery = "";
    this.saveBox();
    // The window makes room for the column on its left, and gives it back.
    const win = this.desktop ? findWin(desktopStore.getState().desk, CHAT) : undefined;
    if (win && !win.zone) placeApp(CHAT, { ...win.rect, x: win.rect.x + (this.chatBox.list ? -260 : 260), w: win.rect.w + (this.chatBox.list ? 260 : -260) });
  };
  // The Open Mana shortcut (⌘J unless changed in Settings): open the chat with
  // the cursor in the message box, or tuck it away.
  // On a phone-width window it flips between the chat and the tool instead.
  private toggleChat(): void {
    if (manaStore.getState().settings["cockpit.chat_hidden"] === "1") return;
    if (this.desktop) { this.setChatMode(frontWindow() === CHAT ? "min" : "open"); return; }
    if (this.querySelector("whatsapp-loader")?.assistant) {
      void this.revealChat().then(() => this.focusComposer());
      return;
    }
    if (window.innerWidth < 1024) {
      this.mobileTab = this.mobileTab === "chat" ? "ops" : "chat";
      if (this.mobileTab === "chat") void this.focusComposer();
      return;
    }
    this.setChatMode(this.chatMinimized ? "open" : "min");
  }

  // Per-tool scroll memory for the ops (right) pane. Switching tools swaps the
  // section's content but reuses the same scroll element, so without this the
  // new tool inherits the previous tool's scroll offset. We stash each tool's
  // scrollTop as the user scrolls and put it back when that tool comes around
  // again. In-memory only — resets on reload, which is fine since the
  // underlying data may have changed by then. NOTE: only covers tools whose
  // section is the scroller (goals/finance/canvas); grocery/office/circle
  // scroll inside their own component and aren't tracked here.
  private opsScroll: Record<string, number> = {};
  private renderedOpsMode?: RightPaneMode;
  private opsEl: HTMLElement | null = null;
  private onOpsScroll = (): void => {
    if (this.opsEl && this.renderedOpsMode) {
      this.opsScroll[this.renderedOpsMode] = this.opsEl.scrollTop;
    }
  };

  // Re-bind the scroll listener to the live section element. The element is
  // recreated when we return from the settings page, so a cached reference can
  // go stale. Returns true when it (re)bound to a fresh element.
  private ensureOpsListener(): boolean {
    const el = this.querySelector<HTMLElement>("#ops-scroll");
    if (el === this.opsEl) return false;
    this.opsEl?.removeEventListener("scroll", this.onOpsScroll);
    this.opsEl = el;
    this.opsEl?.addEventListener("scroll", this.onOpsScroll, { passive: true });
    return true;
  }

  private restoreOpsScroll(): void {
    const rebound = this.ensureOpsListener();
    const mode = manaStore.getState().rightPaneMode;
    // Only act when the tool actually changed (or the element was recreated) —
    // otherwise unrelated re-renders would clobber an in-progress scroll.
    if (mode === this.renderedOpsMode && !rebound) return;
    this.renderedOpsMode = mode;
    const el = this.opsEl;
    if (!el) return;
    const saved = this.opsScroll[mode] ?? 0;
    el.scrollTop = saved;
    // Tool data often hydrates one frame late, growing the content after this
    // paint; re-apply on the next frame so the restore sticks.
    requestAnimationFrame(() => {
      if (this.opsEl === el) el.scrollTop = saved;
    });
  }

  private applyTheme(): void {
    // localStorage wins on first paint (set by the inline pre-hydration
    // script in index.html); server settings sync in once loaded.
    const stored = (() => {
      try {
        return localStorage.getItem("cockpit.theme");
      } catch {
        return null;
      }
    })();
    const value = manaStore.getState().settings[MODE_KEY] ?? stored ?? readMode();
    const mode: ThemeMode =
      value === "dark" ? "dark" : value === "light" ? "light" : "auto";
    const dark = resolveDark(mode);
    const theme: Theme = dark ? "dark" : "light";
    if (mode !== this.themeMode) this.themeMode = mode;
    if (theme !== this.theme) this.theme = theme;
    document.documentElement.dataset["theme"] = theme;
    try {
      localStorage.setItem(MODE_KEY, mode);
      localStorage.setItem(RESOLVED_KEY, dark ? "1" : "0"); // for no-flash paint
    } catch {}

    // In auto, re-apply exactly at the next sunrise/sunset. One precise timer,
    // not a poll. updated() calls applyTheme() often, so always clear first.
    if (this.themeTimer) {
      clearTimeout(this.themeTimer);
      this.themeTimer = null;
    }
    if (mode === "auto") {
      const flip = nextAutoFlip();
      const ms = flip
        ? Math.min(Math.max(flip.getTime() - Date.now() + 1000, 1000), 6 * 60 * 60 * 1000)
        : 60 * 60 * 1000;
      this.themeTimer = setTimeout(() => this.applyTheme(), ms);
    }
  }

  // Settings is an app pane (#/app/settings, or #/tools/settings from the Tools
  // tile). Its history entry remembers that you came from inside Mana, so Done
  // and Esc step back to that app; opened from a link, Done goes to Tools or Goals.
  private onSettingsClose = (): void => {
    if (this.desktop) { this.querySelector("mana-desktop")?.close("settings"); return; }
    if (manaStore.getState().rightPaneMode !== "settings") return;
    if ((history.state as { settingsFrom?: string } | null)?.settingsFrom) { history.back(); return; }
    this.setRightPaneMode(this.toolRoute?.fromTools ? "tools" : "goals");
  };

  private onOpenSettings = (e: Event): void => {
    this.openSettings((e as CustomEvent<{ fromTools?: boolean } | null>).detail?.fromTools ?? false);
  };

  private openSettings(fromTools = false): void {
    this.closeAccount();
    this.dismissSwitcher?.();
    this.mobileTab = "ops";
    if (this.desktop) { showApps(false); openApp("settings"); return; }
    const from = manaStore.getState().rightPaneMode;
    if (from === "settings") return;
    const href = fromTools ? "#/tools/settings" : paneHref("settings");
    history.pushState({ settingsFrom: from }, "", atRoot(href));
    this.toolRoute = parseToolRoute(href);
    manaStore.getState().setRightPaneMode("settings");
  }

  // Allow dropping image files anywhere in the chat section (not just the
  // composer pill, which is tiny and easy to miss).
  private onChatDragOver(e: DragEvent): void {
    if (!e.dataTransfer) return;
    const hasFiles = Array.from(e.dataTransfer.items).some((i) => i.kind === "file");
    if (!hasFiles) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  private onChatDrop(e: DragEvent): void {
    const files = Array.from(e.dataTransfer?.files ?? []).filter(
      (f) =>
        f.type.startsWith("image/") ||
        f.type === "application/pdf" ||
        // images, PDF, and spreadsheets (xlsx/xls/csv, sometimes typeless)
        /\.(xlsx|xls|csv|pdf|png|jpe?g|gif|webp|heic)$/i.test(f.name),
    );
    if (!files.length) return;
    e.preventDefault();
    document.dispatchEvent(
      new CustomEvent("chat-attach", {
        detail: { files },
        bubbles: true,
        composed: true,
      }),
    );
  }

  // Chat box move and resize. Pointer down on the title bar (outside its
  // buttons and fields) moves the box; on an edge handle it resizes from that
  // edge. The pointer is captured so a WebGL page underneath, like the office,
  // can't swallow the drag; the box is saved when you let go.
  private onBoxPointerDown = (e: PointerEvent, edge: Edge | null): void => {
    if (e.button !== 0 || this.chatBox.mode !== "open") return;
    if (!edge && e.composedPath().some((n) => n instanceof Element && n.matches("button, a, input, textarea, select, [role=button], [contenteditable], [role=menu]"))) return;
    e.preventDefault();
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* the window listeners still follow it */ }
    this.boxDrag = { x: e.clientX, y: e.clientY, start: fitBox(this.chatBox, window.innerWidth, window.innerHeight), edge };
    window.addEventListener("pointermove", this.onBoxPointerMove);
    window.addEventListener("pointerup", this.onBoxPointerUp);
    window.addEventListener("pointercancel", this.onBoxPointerUp);
    document.body.classList.add("mana-dragging-chat");
    document.body.style.userSelect = "none";
  };
  private onBoxPointerMove = (e: PointerEvent): void => {
    const d = this.boxDrag;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    this.chatBox = d.edge
      ? resizeBox(d.start, d.edge, dx, dy, window.innerWidth, window.innerHeight)
      : moveBox(d.start, dx, dy, window.innerWidth, window.innerHeight);
  };
  private onBoxPointerUp = (): void => {
    this.boxDrag = null;
    window.removeEventListener("pointermove", this.onBoxPointerMove);
    window.removeEventListener("pointerup", this.onBoxPointerUp);
    window.removeEventListener("pointercancel", this.onBoxPointerUp);
    document.body.classList.remove("mana-dragging-chat");
    document.body.style.userSelect = "";
    this.saveBox();
  };

  private onOwlPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || !event.isPrimary) return;
    const button = event.currentTarget as HTMLButtonElement;
    const bounds = button.getBoundingClientRect();
    this.owlDragged = false;
    this.owlDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: event.clientX - bounds.left, dy: event.clientY - bounds.top };
    button.setPointerCapture(event.pointerId);
  };
  private onOwlPointerMove = (event: PointerEvent): void => {
    const drag = this.owlDrag;
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.position && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    const button = event.currentTarget as HTMLButtonElement;
    const host = button.parentElement!.getBoundingClientRect();
    const fraction = (offset: number, room: number) => Math.max(0, Math.min(1, (offset - 8) / Math.max(1, room - 16)));
    const x = fraction(event.clientX - host.left - drag.dx, host.width - button.offsetWidth);
    const y = fraction(event.clientY - host.top - drag.dy, host.height - button.offsetHeight);
    drag.position = { x, y };
    button.style.setProperty("--owl-x", String(x));
    button.style.setProperty("--owl-y", String(y));
    button.classList.add("is-positioned", "is-dragging");
  };
  private onOwlPointerEnd = (event: PointerEvent): void => {
    const drag = this.owlDrag;
    if (!drag || drag.id !== event.pointerId) return;
    this.owlDrag = null;
    const button = event.currentTarget as HTMLButtonElement;
    button.classList.remove("is-dragging");
    if (!drag.position) return;
    this.owlDragged = true;
    if (event.type === "pointerup") {
      this.owlPosition = drag.position;
      try { localStorage.setItem(ManaApp.OWL_KEY, JSON.stringify(drag.position)); } catch { /* storage unavailable */ }
    } else {
      button.classList.toggle("is-positioned", !!this.owlPosition);
      button.style.cssText = this.owlPosition ? `--owl-x:${this.owlPosition.x};--owl-y:${this.owlPosition.y}` : "";
    }
  };

  private setThemeMode(mode: ThemeMode): void {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {}
    void manaStore.getState().setSetting(MODE_KEY, mode);
    this.themeMode = mode;
    this.applyTheme(); // resolves auto -> light/dark, sets data-theme, reschedules
  }

  // Right-pane content dispatch. Add a new case here when adding a mode;
  // the registry above + RightPaneMode union enforce keeping these in sync.
  private renderRightPaneContent(mode: RightPaneMode, inlineAssistant = false) {
    switch (mode) {
      case "goals":
        return html`
          <div class="w-full flex flex-col flex-1">
            <div class="goals-workspace mana-card overflow-clip flex-1 flex flex-col">
              <goals-metrics></goals-metrics>
              <planner-tabs .showMeetings=${this.me?.role === "owner"}></planner-tabs>
            </div>
          </div>
        `;
      case "canvas":
        return html`<companion-workspace class="flex flex-col flex-1 min-h-0"></companion-workspace>`;
      case "grocery":
        return html`<grocery-section class="flex flex-col flex-1 min-h-0"></grocery-section>`;
      case "office":
        // Office now hosts the agent inbox as a tab (was a separate mode).
        return html`<office-section class="flex flex-col flex-1 min-h-0"></office-section>`;
      case "inbox":
        return html`<office-section class="flex flex-col flex-1 min-h-0"></office-section>`;
      case "finance":
      case "circle":
        // The website may show these its own way (it opens them empty, with a button for example data).
        { const own = SITE?.screen(mode); if (own) return own; }
        return mode === "finance"
          ? html`<finance-section class="flex flex-col flex-1 min-h-0"></finance-section>`
          : html`<circle-section class="flex flex-col flex-1 min-h-0"></circle-section>`;
      case "been-to":
        return html`<been-to-loader class="flex flex-col flex-1 min-h-0"></been-to-loader>`;
      case "books":
        return html`<books-loader class="flex flex-col flex-1 min-h-0"></books-loader>`;
      case "lapbook":
        return html`<lapbook-loader class="flex flex-col flex-1 min-h-0"></lapbook-loader>`;
      case "quran":
        return html`<quran-loader class="flex flex-col flex-1 min-h-0"></quran-loader>`;
      case "learn":
        return html`<learn-loader class="flex flex-col flex-1 min-h-0"></learn-loader>`;
      case "members":
        return html`<members-section class="flex flex-col flex-1 min-h-0"></members-section>`;
      case "publisher":
        return html`<publisher-section class="flex flex-col flex-1 min-h-0"
></publisher-section>`;
      case "whatsapp":
        return html`<whatsapp-loader class="flex flex-col flex-1 min-h-0" .assistant=${inlineAssistant} .aside=${this.desktop && !this.chatHidden}></whatsapp-loader>`;
      case "tools":
        return html`<tools-launcher class="flex flex-col flex-1 min-h-0"></tools-launcher>`;
      case "notify":
        return html`<notifications-section class="flex flex-col flex-1 min-h-0"></notifications-section>`;
      case "settings":
        return html`<settings-page class="flex flex-col flex-1 min-h-0"></settings-page>`;
    }
    return extensionScreen(mode)?.render() ?? nothing;
  }

  // ── sidebar chats ───────────────────────────────────────────────────────────
  // A chat opens in the chat pane and leaves the tool you're on alone: the chat
  // is Mana's, not the tool's, so it follows you instead of moving you.
  private onThreadOpen = async (e: Event): Promise<void> => {
    this.drawerOpen = false;
    const { id } = (e as CustomEvent<{ id: number | null; tool: string | null }>).detail;
    await this.revealChat();
    await manaStore.getState().selectThread(id);
  };
  private async newChat(): Promise<void> {
    await this.revealChat();
    document.dispatchEvent(new CustomEvent("mana-new-chat"));
  }
  private onRevealChat = (): void => { void this.revealChat(); };
  private async revealChat(): Promise<void> {
    const meet = this.querySelector("whatsapp-loader");
    if (meet?.assistant) {
      this.mobileTab = "ops";
      this.unreadReply = false;
      await meet.openAssistant();
      return;
    }
    this.mobileTab = "chat";
    await this.updateComplete;
    if (this.desktop) { focusApp(CHAT); await this.querySelector("mana-desktop")?.updateComplete; return; }
    if (this.chatMinimized) this.setChatMode("open");
    await this.updateComplete;
  }
  private onSidebarResizeDown = (e: PointerEvent): void => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = this.sidebarWidth;
    const move = (ev: PointerEvent): void => {
      this.sidebarWidth = Math.max(ManaApp.SIDEBAR_MIN, Math.min(ManaApp.SIDEBAR_MAX, startW + ev.clientX - startX));
    };
    const up = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      try { localStorage.setItem("cockpit.sidebar_width", String(this.sidebarWidth)); } catch {}
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // Right-click a sidebar tool: take it out of the sidebar. It stays in Tools,
  // whose own right-click menu puts it back. Tools and pages that aren't tools
  // (Members) keep the browser's menu.
  private onNavContextMenu(e: MouseEvent, key: RightPaneMode): void {
    const tool = manaStore.getState().tools.find((t) => t.name === key);
    if (!tool || key === "tools") return;
    e.preventDefault();
    openToolContextMenu({
      label: tool.label || tool.name, pinned: true,
      anchor: e.currentTarget as HTMLElement,
      position: { x: e.clientX, y: e.clientY },
      onToggle: () => manaStore.getState().setToolPlacement(tool.name, "standalone"),
      onClose: () => {},
    });
  }

  private toggleRail = (): void => {
    this.railCollapsed = !this.railCollapsed;
    try {
      localStorage.setItem("cockpit.rail_collapsed", this.railCollapsed ? "1" : "0");
    } catch {}
  };

  // Shared account menu portals to body so the scrolling sidebar cannot clip it.
  private toggleAccount(e: Event, up: boolean): void {
    if (this.menuOpen) { this.closeAccount(); return; }
    this.accountAnchor = e.currentTarget as HTMLButtonElement;
    this.accountUp = up;
    this.menuOpen = true;
    this.paintAccountMenu();
    this.accountPortal?.querySelector<HTMLButtonElement>("button")?.focus();
  }

  private paintAccountMenu(): void {
    if (!this.accountAnchor) return;
    if (!this.accountPortal) {
      this.accountPortal = document.createElement("div");
      this.accountPortal.className = "mana-account-menu";
      document.body.appendChild(this.accountPortal);
    }
    const r = this.accountAnchor.getBoundingClientRect();
    const width = Math.min(224, window.innerWidth - 16);
    // The public website has no account: its menu is the background, or the appearance switch. On the desktop that
    // switch is a button of its own in the bar along the top, and Auto is in Settings.
    render(html`
      ${import.meta.env.VITE_DEMO ? nothing : html`<button type="button" role="menuitem" class="mana-account-settings" @click=${() => this.openSettings()}>
        <sc-icon name="lucide-settings"></sc-icon>Settings
      </button>`}
      ${this.desktop ? html`<button type="button" role="menuitem" class="mana-account-settings" @click=${() => { this.closeAccount(); changeBackground(); }}>
        <sc-icon name="lucide-image"></sc-icon>Change background
      </button>` : nothing}
      ${this.desktop ? nothing : html`<div class="mana-appearance-label">Appearance</div>
      ${this.renderAppearance()}`}`, this.accountPortal);
    this.accountPortal.setAttribute("role", "menu");
    this.accountPortal.setAttribute("aria-label", "Account");
    const h = this.accountPortal.getBoundingClientRect().height;
    this.accountPortal.style.width = `${width}px`;
    this.accountPortal.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
    this.accountPortal.style.top = `${Math.max(8, Math.min(this.accountUp ? r.top - h - 8 : r.bottom + 8, window.innerHeight - h - 8))}px`;
  }

  private renderAppearance(extra = "") {
    return html`<div class="mana-appearance ${extra}" role="radiogroup" aria-label="Appearance">
      ${APPEARANCE_MODES.map(([mode, icon, label]) => html`
        <button type="button" role="radio" aria-checked=${this.themeMode === mode} aria-label=${label}
          @click=${() => this.setThemeMode(mode)}>
          <sc-icon name="lucide-${icon}"></sc-icon><span>${label}</span>
        </button>`)}
    </div>`;
  }

  /** Whose Mana this is: name, picture, and initials for when there's none. */
  private account(): { name: string; src: string; initials: string } {
    const { settings } = manaStore.getState(), { me } = this;
    const src = (me ? settings[`user:${me.login}:profile_pic_url`] : "") || (me?.role === "owner" ? settings["cockpit.profile_pic_url"] : "") || me?.profilePic || "";
    // The saved name wins, like the picture above, so a rename in Settings shows
    // at once instead of after a reload (me is fetched once at load).
    const name = (me ? settings[`user:${me.login}:display_name`]?.trim() : "") || me?.displayName || "";
    return { name, src, initials: name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase() || "?" };
  }

  private renderAccount(up = false, expanded = false) {
    // The public workspace has no account: show only the appearance switch.
    // Wide sidebar gets all three choices; narrow spots get one button that steps through them.
    if (import.meta.env.VITE_DEMO) {
      if (expanded) return this.renderAppearance("is-sidebar");
      const i = APPEARANCE_MODES.findIndex(([mode]) => mode === this.themeMode);
      const [, icon, label] = APPEARANCE_MODES[i]!;
      const next = APPEARANCE_MODES[(i + 1) % APPEARANCE_MODES.length]!;
      return html`<button type="button" class="mana-appearance-cycle" aria-label=${`Appearance: ${label}. Switch to ${next[2]}`} title=${`Appearance: ${label}`}
        @click=${() => this.setThemeMode(next[0])}><sc-icon name="lucide-${icon}"></sc-icon></button>`;
    }
    const { me } = this;
    const { name, src, initials } = this.account();
    // Name only, never the email: he screenshots this card.
    const accountTitle = name || "Account";
    return html`<button type="button" class="mana-account ${expanded ? "mana-account-expanded" : ""}"
      aria-label="Account menu" title=${accountTitle} aria-haspopup="menu" aria-expanded=${this.menuOpen}
      @click=${(e: Event) => this.toggleAccount(e, up)}>
      <span class="mana-avatar ${me?.env === "dev" && !expanded ? "mana-avatar-dev" : ""}">${src ? html`<img src=${src} alt="" referrerpolicy="no-referrer" @error=${(e: Event) => { (e.target as HTMLImageElement).hidden = true; }} />` : nothing}<span>${initials}</span></span>
      ${expanded ? html`<span class="mana-account-identity"><span>${name || "Account"}${me?.env === "dev" ? html`<span class="mana-dev-pill" title="Local dev copy, not production">DEV</span>` : nothing}</span></span><sc-icon class="mana-account-chevrons" name="lucide-chevrons-up-down"></sc-icon>` : nothing}
    </button>`;
  }

  private renderRail(modes: ReadonlyArray<{ key: RightPaneMode; label: string; icon: string }>, activeMode: RightPaneMode) {
    // The phone drawer always opens full width, whatever the desktop rail is set to.
    const collapsed = this.railCollapsed && !this.drawerOpen;
    const unread = manaStore.getState().notificationsUnread;
    const live = this.navLive;
    const shown = live ? [...modes].sort((a, b) => live.order.indexOf(a.key) - live.order.indexOf(b.key)) : modes;
    // Link apps pinned to the sidebar (extensions' link tools)
    // open in a new tab, listed just above Tools (2026-12-06).
    const links = manaStore.getState().tools.filter((t) => t.type === "link" && t.placement === "cockpit");
    const lifted = live ? modes.find((m) => m.key === live.key) : undefined;
    return html`
      ${this.drawerOpen ? html`<div class="mana-drawer-backdrop" aria-hidden="true" @click=${() => { this.drawerOpen = false; }}></div>` : nothing}
      <aside class="mana-sidebar ${collapsed ? "is-collapsed" : ""} ${this.drawerOpen ? "is-drawer-open" : ""}" aria-label="Mana sidebar"
        style=${collapsed ? nothing : `width:${this.sidebarWidth}px`}
        @pointerover=${this.showNavTooltip} @pointerout=${this.leaveNavTooltip}
        @focusin=${this.showNavTooltip} @focusout=${this.leaveNavTooltip}
        @pointerdown=${this.hideNavTooltip} @click=${this.hideNavTooltip}>
        <div class="mana-sidebar-header">
          ${collapsed ? nothing : html`<button type="button" class="mana-sidebar-toggle mana-sidebar-search" aria-label="Search chats" title="Search chats (⌘K)" @click=${() => { this.drawerOpen = false; this.searchOpen = true; }}>
              <sc-icon name="lucide-search"></sc-icon>
            </button>
            <span class="flex-1"></span>`}
          ${this.drawerOpen
            ? html`<button type="button" class="mana-sidebar-toggle" aria-label="Close menu" @click=${() => { this.drawerOpen = false; }}>
                <sc-icon name="lucide-x"></sc-icon>
              </button>`
            : html`<button type="button" class="mana-sidebar-toggle mana-sidebar-collapse" aria-label=${collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded=${!collapsed} @click=${this.toggleRail}>
                <sc-icon name=${collapsed ? "lucide-chevron-right" : "lucide-chevron-left"}></sc-icon>
              </button>`}
        </div>
        <div class="mana-sidebar-scroll">
        <nav class="mana-sidebar-nav ${this.pinHover ? "is-pin-target" : ""}" aria-label="Tools">
          ${shown.map((m, i) => {
            const active = activeMode === m.key;
            const group = NAV_GROUP[m.key];
            return html`
              ${m.key === "tools" && links.length ? html`<div class="mana-sidebar-rule" aria-hidden="true"></div>
                ${links.map((t) => html`<a class="mana-sidebar-item" href=${t.target} target="_blank" rel="noopener" aria-label=${t.label}>
                  ${appIconSrc(t.name) ? html`<img class="mana-sidebar-art" src=${appIconSrc(t.name)!} alt="" draggable="false" />` : html`<sc-icon name="lucide-${t.icon}"></sc-icon>`}
                  ${collapsed ? nothing : html`<span class="mana-sidebar-label">${t.label}</span>`}
                </a>`)}` : nothing}
              ${i > 0 && group !== NAV_GROUP[shown[i - 1]!.key] ? html`<div class="mana-sidebar-rule" aria-hidden="true"></div>` : nothing}
              <button type="button" data-nav-item=${m.key} class="mana-sidebar-item ${active ? "is-active" : ""} ${this.navLive?.key === m.key ? "is-gap" : ""} ${this.navDragKey === m.key ? "opacity-40" : ""} ${this.navDropClass(m.key)}"
                style="--nav-hue:${TOOL_HUE[m.key]};touch-action:pan-y;" aria-label=${m.label} aria-current=${active ? "page" : nothing}
                @pointerdown=${(e: PointerEvent) => this.onNavPointerDown(e, m.key, "y")}
                @click=${() => this.onNavClick(m.key)}
                @contextmenu=${(e: MouseEvent) => this.onNavContextMenu(e, m.key)}>
                ${appIconSrc(m.key) ? html`<img class="mana-sidebar-art" src=${appIconSrc(m.key)!} alt="" draggable="false" />` : html`<sc-icon name="lucide-${m.icon}"></sc-icon>`}
                ${collapsed ? nothing : html`<span class="mana-sidebar-label">${m.label}</span>`}
                ${m.key === "notify" && unread > 0 ? html`<span class="mana-sidebar-dot" role="status" aria-label=${`${unread} unread notifications`}></span>` : nothing}
              </button>`;
          })}
        </nav>
        ${lifted ? html`<div class="mana-sidebar-lifted ${collapsed ? "is-collapsed" : ""}" aria-hidden="true"
          style=${`left:${this.navLive!.x}px;top:${this.navLive!.y}px;width:${this.navLive!.w}px;height:${this.navLive!.h}px;--nav-hue:${TOOL_HUE[lifted.key]}`}>
          <span class="mana-sidebar-item is-active">${appIconSrc(lifted.key) ? html`<img class="mana-sidebar-art" src=${appIconSrc(lifted.key)!} alt="" />` : html`<sc-icon name="lucide-${lifted.icon}"></sc-icon>`}
          ${collapsed ? nothing : html`<span class="mana-sidebar-label">${lifted.label}</span>`}</span></div>` : nothing}
        ${collapsed ? nothing : html`<sidebar-threads class=${manaStore.getState().settings["cockpit.chat_hidden"] === "1" ? "" : "mana-rail-chats"}></sidebar-threads>`}
        </div>
        <quran-now-playing ?compact=${collapsed}></quran-now-playing>
        <div class="mana-sidebar-account">${this.renderAccount(true, !collapsed)}</div>
        ${collapsed ? nothing : html`<div class="mana-sidebar-resize" role="separator" aria-orientation="vertical"
          aria-label="Resize sidebar" title="Drag to resize" @pointerdown=${this.onSidebarResizeDown}></div>`}
      </aside>`;
  }

  private setRightPaneMode(mode: RightPaneMode): void {
    if (this.desktop) { this.openOnDesk(mode); return; }
    const href = paneHref(mode);
    // Something inside this pane is open at an address of its own (a project, a client, somebody opened from one).
    const inside = parseToolRoute(location.hash)?.mode === mode && location.hash.includes("?");
    if (location.hash !== href || offRoot()) history.pushState(null, "", atRoot(href));
    this.toolRoute = parseToolRoute(href);
    manaStore.getState().setRightPaneMode(mode);
    // The pane is told, since a pushed address fires nothing: it goes back to its front page.
    if (inside) window.dispatchEvent(new HashChangeEvent("hashchange"));
  }

  private renderBreadcrumb(mode: RightPaneMode, fromTools: boolean) {
    const label = mode === "settings" ? "Settings" : RIGHT_PANE_MODES.find((m) => m.key === mode)?.label || "Projects";
    return html`<nav aria-label="Breadcrumb" class="min-w-0">
      <ol class="flex items-center gap-2 min-w-0 text-sm sm:text-base">
        ${fromTools ? html`<li class="shrink-0"><a href="#/tools" class="text-muted hover:text-ink rounded focus-visible:outline-accent">Tools</a></li>
          <li aria-hidden="true" class="shrink-0 text-muted"><sc-icon name="lucide-chevron-right" class="w-3.5 h-3.5"></sc-icon></li>` : nothing}
        <li class="min-w-0 truncate font-medium text-ink" aria-current="page">${label}</li>
      </ol>
    </nav>`;
  }

  private showToolSwitcher = (event: Event): void => {
    if (this.toolSwitcherOpen) { this.dismissSwitcher?.(); return; }
    this.closeAccount();
    const active = manaStore.getState().rightPaneMode;
    this.toolSwitcherOpen = true;
    this.dismissSwitcher = openToolSwitcher({
      anchor: event.currentTarget as HTMLElement,
      entries: manaStore.getState().tools.filter(t => t.type !== "view" || t.panel).map(t => {
        const href = internalToolHref(t);
        return { label: t.label || t.name, icon: t.icon || "layout-grid", href: href || t.target, external: !href, current: this.mobileTab !== "chat" && t.name === active };
      }),
      onSelect: entry => { if (!entry.external) this.mobileTab = "ops"; },
      onClose: () => { this.toolSwitcherOpen = false; this.dismissSwitcher = undefined; },
    });
  };

  private chatSwipe = sheetSwipe(() => { this.mobileTab = "ops"; });

  // Phone bottom bar, like a phone app's tab bar: Tools is home, Chat opens the
  // chat sheet over the open app. Replaces the phone's side menu, which only
  // repeated the Tools grid. No account tab: Settings is a Tools tile, and
  // light/dark is in Settings → General. The public website adds About
  // first: visitors come from the website to read about its owner, land there,
  // and should always be one tap from it.
  private renderTabBar(onChat: boolean, chatHidden: boolean, mode: RightPaneMode) {
    const unread = this.unreadReply;
    const about = Boolean(import.meta.env.VITE_DEMO) && !onChat && mode === "about";
    const tools = !onChat && !about;
    return html`<nav class="mana-tabbar" aria-label="Main">
      ${import.meta.env.VITE_DEMO && extensionScreen("about") ? html`<a href=${paneHref("about")} class="mana-tab ${about ? "is-active" : ""}" aria-current=${about ? "page" : nothing}
        @click=${() => { this.mobileTab = "ops"; }}>
        <img src=${appIconSrc("about")!} alt="" /><span>${extensionScreen("about")!.label}</span>
      </a>` : nothing}
      <a href="#/tools" class="mana-tab ${tools ? "is-active" : ""}" aria-current=${tools ? "page" : nothing}
        @click=${() => { this.mobileTab = "ops"; }}>
        <sc-icon name="lucide-layout-grid"></sc-icon><span>Tools</span>
      </a>
      ${chatHidden ? nothing : html`<button type="button" class="mana-tab ${onChat ? "is-active" : ""}" aria-pressed=${onChat ? "true" : "false"}
        @click=${() => {
          if (onChat) this.mobileTab = "ops";
          else if (this.querySelector("whatsapp-loader")?.assistant) void this.revealChat().then(() => this.focusComposer());
          else { this.mobileTab = "chat"; this.unreadReply = false; void this.focusComposer(); }
        }}>
        <img src=${import.meta.env.BASE_URL + "office-avatars/mana-owl.webp"} alt="" />${unread && !onChat ? html`<i class="mana-tab-dot" aria-label="New reply"></i>` : nothing}<span>Chat</span>
      </button>`}
    </nav>`;
  }

  private renderMobileNavigation(mode: RightPaneMode, onChat: boolean) {
    const home = mode === "tools" && !onChat;
    const label = onChat ? "Chat" : mode === "settings" ? "Settings" : RIGHT_PANE_MODES.find(m => m.key === mode)?.label || "Tools";
    return html`<nav aria-label="App navigation" class="flex items-center min-w-0 text-sm">
      ${home ? html`<span class="font-medium px-2">Tools</span>` : html`
        <button type="button" aria-label=${`Switch app, current: ${label}`} aria-haspopup="menu" aria-expanded=${this.toolSwitcherOpen}
          class="min-h-11 flex items-center gap-1 min-w-0 px-2 rounded-lg font-medium hover:bg-hover focus-visible:outline-accent" @click=${this.showToolSwitcher}>
          <span class="truncate">${label}</span><sc-icon name="lucide-chevron-down" class="w-3 h-3 shrink-0 text-muted"></sc-icon>
        </button>`}
    </nav>`;
  }

  // ── tool-nav drag-to-reorder (pointer events: mouse + touch) ─────────────────

  // Apply the saved order to a list of modes. Saved keys hold their position;
  // any new mode (not yet in navOrder) keeps its default spot at the end.
  private orderModes<T extends { key: RightPaneMode }>(modes: ReadonlyArray<T>): T[] {
    // The Dock is one row in any order he likes; the sidebar keeps its groups apart.
    const idx = new Map(this.navOrder.map((k, i) => [k, i]));
    const groups = ["personal", "studio", "workspace"];
    return [...modes].sort((a, b) => {
      const groupOrder = this.desktop ? 0 : groups.indexOf(NAV_GROUP[a.key] ?? "") - groups.indexOf(NAV_GROUP[b.key] ?? "");
      if (groupOrder) return groupOrder;
      const ai = idx.get(a.key), bi = idx.get(b.key);
      if (ai !== undefined && bi !== undefined) return ai - bi;
      if (ai !== undefined) return -1;   // known before unknown
      if (bi !== undefined) return 1;
      return 0;                          // both new: stable default order
    });
  }

  private onNavPointerDown = (e: PointerEvent, key: string, axis: "x" | "y"): void => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    this.navPress = { key, axis, x: e.clientX, y: e.clientY, start: e };
    window.addEventListener("pointermove", this.onNavPointerMove);
    window.addEventListener("pointerup", this.onNavPointerUp);
  };

  private onNavPointerMove = (e: PointerEvent): void => {
    if (!this.navPress) return;
    if (!this.navDragKey) {
      const main = this.navPress.axis === "y" ? Math.abs(e.clientY - this.navPress.y) : Math.abs(e.clientX - this.navPress.x);
      const cross = this.navPress.axis === "y" ? Math.abs(e.clientX - this.navPress.x) : Math.abs(e.clientY - this.navPress.y);
      // Along the list starts a reorder; a mouse may also head straight for the
      // Tools page to unpin (touch keeps the axis, so a sideways swipe stays a swipe).
      if ((main > 6 && main >= cross) || (e.pointerType === "mouse" && Math.hypot(main, cross) > 6)) {
        this.startNavDrag(e);
      }
      return;
    }
    this.onNavDragMove(e);
  };

  private sameGroup(a: string, b: string): boolean {
    return this.desktop || NAV_GROUP[a as RightPaneMode] === NAV_GROUP[b as RightPaneMode];
  }

  // Lift the item and let it ride under the pointer; the others slide aside as
  // it passes, within its own group. Saved on release.
  private startNavDrag(e: PointerEvent): void {
    const press = this.navPress!;
    window.removeEventListener("pointermove", this.onNavPointerMove);
    window.removeEventListener("pointerup", this.onNavPointerUp);
    this.navPress = null;
    const itemEl = this.renderRoot.querySelector<HTMLElement>(`[data-nav-item="${press.key}"]`);
    if (!itemEl) return;
    this.deskUi?.settleDock();
    const items = () => [...this.renderRoot.querySelectorAll<HTMLElement>("[data-nav-item]")];
    this.navStopDrag = startLiveDrag({
      start: press.start, key: press.key, order: [...this.orderedNavKeys], itemEl, items,
      keyOf: (el) => el.dataset.navItem,
      canSwap: (a, b) => this.sameGroup(a, b),
      // Dropped on the Tools page: unpinned, as when dragging an app off the Dock.
      elsewhere: this.canUnpin(press.key) ? (x, y) => { const on = overToolsGrid(x, y); markToolsDropTarget(on); return on; } : undefined,
      onDropElsewhere: () => void this.placeTool(press.key, "standalone"),
      onChange: (state) => {
        const play = state?.order.join() !== this.navLive?.order.join() ? flipFrom(items(), (el) => el.dataset.navItem) : null;
        this.navLive = state;
        if (!state) {
          markToolsDropTarget(false);
          this.navStopDrag = undefined;
          this.justNavDragged = true;        // suppress the click that follows
          setTimeout(() => { this.justNavDragged = false; }, 50);
        }
        if (play) void this.updateComplete.then(() => play(items()));
      },
      onDrop: (order) => this.saveNavOrder(order),
    });
    window.dispatchEvent(new PointerEvent("pointermove", e));
  }

  private onNavPointerUp = (): void => {
    window.removeEventListener("pointermove", this.onNavPointerMove);
    window.removeEventListener("pointerup", this.onNavPointerUp);
    this.navPress = null;
    if (this.navDragKey) {
      this.justNavDragged = true;        // suppress the click that may follow
      void this.endNavDrag();
      setTimeout(() => { this.justNavDragged = false; }, 50);
    }
  };

  private onNavDragMove(e: PointerEvent): void {
    const items = this.renderRoot.querySelectorAll<HTMLElement>("[data-nav-item]");
    for (const el of items) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;   // hidden container (other layout)
      const inBand = this.navDragAxis === "y"
        ? (e.clientY >= r.top && e.clientY <= r.bottom)
        : (e.clientX >= r.left && e.clientX <= r.right);
      if (!inBand) continue;
      const key = el.dataset.navItem!;
      if (NAV_GROUP[key as RightPaneMode] !== NAV_GROUP[this.navDragKey as RightPaneMode]) continue;
      const pos: "before" | "after" = this.navDragAxis === "y"
        ? (e.clientY < r.top + r.height / 2 ? "before" : "after")
        : (e.clientX < r.left + r.width / 2 ? "before" : "after");
      if (this.navDragOverKey !== key || this.navDragPos !== pos) {
        this.navDragOverKey = key; this.navDragPos = pos; this.requestUpdate();
      }
      return;
    }
  }

  private endNavDrag(): void {
    const from = this.navDragKey, over = this.navDragOverKey, pos = this.navDragPos;
    this.navDragKey = null; this.navDragOverKey = null; this.navDragPos = null;
    this.requestUpdate();
    if (!from || !over || from === over || NAV_GROUP[from as RightPaneMode] !== NAV_GROUP[over as RightPaneMode]) return;
    const order = [...this.orderedNavKeys];
    const fromIdx = order.indexOf(from);
    if (fromIdx < 0) return;
    order.splice(fromIdx, 1);
    let target = order.indexOf(over);
    if (target < 0) return;
    if (pos === "after") target += 1;
    order.splice(target, 0, from);
    this.saveNavOrder(order);
  }

  private saveNavOrder(shown: string[]): void {
    // The Dock doesn't show everything the sidebar does: what it leaves out keeps its place in the order.
    const order = this.desktop ? [...shown, ...this.navOrder.filter((k) => !shown.includes(k))] : shown;
    this.navOrder = order;
    localStorage.setItem("cockpit.nav_order", JSON.stringify(order));   // first-paint cache
    void fetch("/api/nav-order", {
      method: "PUT", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order }),
    }).catch(() => undefined);                                          // best-effort; cache covers offline
  }

  private async fetchNavOrder(): Promise<void> {
    try {
      const res = await fetch("/api/nav-order", { credentials: "include" });
      if (!res.ok) return;
      const data = await res.json() as { order?: string[] };
      if (Array.isArray(data.order) && data.order.length) {
        this.navOrder = data.order;
        localStorage.setItem("cockpit.nav_order", JSON.stringify(data.order));
      }
    } catch { /* keep cached order */ }
  }

  // Click came from a tap, not the tail of a drag.
  private onNavClick(mode: RightPaneMode): void {
    if (this.justNavDragged) return;
    this.setRightPaneMode(mode);
    // Phones show one pane at a time: picking a tool shows the tool.
    this.drawerOpen = false;
    this.mobileTab = "ops";
  }

  // ── Tools icon ⇄ sidebar (lib/sidebar-pin) ──────────────────────────────────

  /** Only apps from the registry move between the two; Tools itself stays. */
  private canUnpin(key: string): boolean {
    return key !== "tools" && manaStore.getState().tools.some((t) => t.name === key);
  }

  private async placeTool(key: string, placement: "cockpit" | "standalone"): Promise<void> {
    if (manaStore.getState().tools.find((t) => t.name === key)?.placement === placement) return;
    try { await manaStore.getState().setToolPlacement(key, placement); } catch { /* stays where it was */ }
  }

  // Where a pinned app would land: it joins its own group (the sidebar keeps
  // them apart), before the first row whose middle is below the pointer.
  private pinSlot(key: string, y: number): { over: string | null; pos: "before" | "after" } {
    const rows = [...this.renderRoot.querySelectorAll<HTMLElement>("[data-nav-item]")]
      .filter((el) => el.dataset.navItem !== key && this.sameGroup(el.dataset.navItem!, key));
    const below = rows.find((el) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; });
    if (below) return { over: below.dataset.navItem!, pos: "before" };
    const last = rows.at(-1);
    return { over: last?.dataset.navItem ?? null, pos: "after" };
  }

  private onPinHover = (e: Event): void => {
    const p = (e as CustomEvent<PinPoint | null>).detail;
    if (!p || !(p.name in NAV_GROUP)) { if (this.pinHover) this.pinHover = null; return; }
    const slot = this.pinSlot(p.name, p.y);
    if (this.pinHover?.key === p.name && this.pinHover.over === slot.over && this.pinHover.pos === slot.pos) return;
    this.pinHover = { key: p.name, ...slot };
  };

  private onPinDrop = (e: Event): void => {
    const p = (e as CustomEvent<PinPoint>).detail;
    this.pinHover = null;
    if (!p || !(p.name in NAV_GROUP)) return;
    const { over, pos } = this.pinSlot(p.name, p.y);
    const order = this.orderedNavKeys.filter((k) => k !== p.name);
    const at = over ? order.indexOf(over) + (pos === "after" ? 1 : 0) : order.length;
    order.splice(at < 0 ? order.length : at, 0, p.name);
    this.saveNavOrder(order);
    void this.placeTool(p.name, "cockpit");
  };

  private navDropClass(key: string): string {
    if (this.pinHover?.over === key) return this.pinHover.pos === "before" ? "border-t-2 border-t-accent" : "border-b-2 border-b-accent";
    if (this.navDragOverKey !== key) return "";
    if (this.navDragAxis === "y") {
      return this.navDragPos === "before" ? "border-t-2 border-t-accent" : "border-b-2 border-b-accent";
    }
    return this.navDragPos === "before" ? "border-l-2 border-l-accent" : "border-r-2 border-r-accent";
  }

  // A notification click asks to land on a persona's home surface. Map the
  // persona to its right-pane mode, switch there, and reveal chat on mobile.
  private onNotifNavigate(e: Event): void {
    const detail = (e as CustomEvent<{ persona?: string; mode?: RightPaneMode }>).detail;
    const modeForPersona: Record<string, RightPaneMode> = {
      "goals-advisor": "goals",
      "grocery-keeper": "grocery",
      "office-keeper": "office",
      "finance-keeper": "finance",
      "circle-keeper": "circle",
      "learn-coach": "learn",
      publisher: "publisher",
      mana: "canvas",
    };
    // A mode action opens a tool panel directly; a persona action opens that
    // keeper's chat. The former lands on the panel (mobile "ops"), the latter
    // on chat.
    const direct = detail?.mode;
    const mode = direct ?? (detail?.persona ? modeForPersona[detail.persona] : undefined);
    const ownerOnlyMode = mode === "office" || mode === "inbox" || mode === "members" || mode === "publisher" || mode === "whatsapp";
    if (mode && (!ownerOnlyMode || this.me?.role === "owner") && mode !== manaStore.getState().rightPaneMode) {
      this.setRightPaneMode(mode);
    }
    this.mobileTab = direct ? "ops" : "chat";
  }

  // ── The desktop ──────────────────────────────────────────────────────────────

  private get chatHidden(): boolean { return manaStore.getState().settings["cockpit.chat_hidden"] === "1"; }

  private wantsDesktop(): boolean {
    return canDesktop() && !this.deskFailed && !this.standaloneTool;
  }

  // Before every draw: which layout it is, and that the windows match who this is and what's switched on.
  private settleDesktop(): void {
    const want = this.wantsDesktop();
    if (want !== this.desktop) { if (want) this.enterDesktop(); else this.leaveDesktop(); }
    if (!this.desktop) return;
    if (this.chatHidden) closeApp(CHAT);
    else if (this.settingsIn && !isOpen(CHAT)) { // until they're in, nobody knows whether the chat is switched off
      // Open the first time only if the chat box was.
      openApp(CHAT);
      const win = findWin(desktopStore.getState().desk, CHAT);
      if (win && this.chatBox.list && win.rect.w < 640) placeApp(CHAT, { ...win.rect, x: win.rect.x - 260, w: win.rect.w + 260 });
      if (this.chatBox.mode === "min") minimizeApp(CHAT);
    }
    // A page that's gone, or was open here for somebody else.
    if (this.me && manaStore.getState().tools.length) {
      for (const { id } of desktopStore.getState().desk.wins) if (id !== CHAT && !this.canOpenPane(id as RightPaneMode)) closeApp(id);
    }
  }

  private enterDesktop(): void {
    this.desktop = true;
    const root = document.documentElement, strip = topStrip();
    root.toggleAttribute("data-desktop", true);
    root.style.setProperty("--desk-strip", `${strip}px`);
    root.style.setProperty("--desk-top", `${strip + BAR_H}px`);
    if (!this.deskUi) import("./components/desktop").then((ui) => { this.deskUi = ui; }, () => { this.deskFailed = true; this.requestUpdate(); });
    this.shownPage = null;
    const address = pageAddress(), route = parseToolRoute(address);
    // Back where he was, the chat stays on top if it was; a link to another page (a shared article) shows that page.
    if (route && route.mode !== "tools") this.openOnDesk(route.mode, address, frontPage() === windowOf(route.mode));
    this.followDesk(true);
  }

  private leaveDesktop(): void {
    this.desktop = false;
    keepAddress(this.shownPage);
    document.documentElement.toggleAttribute("data-desktop", false);
    showApps(false);
    this.toolRoute = parseToolRoute(location.hash);
  }

  /** Opens an app's window, or brings it forward as he left it. `behindChat` is for a page he didn't click himself (Mana
   *  opens it while he's writing to it, or it was open before a reload): that one doesn't cover the chat. */
  private openOnDesk(mode: RightPaneMode, href: string | null = null, behindChat = false): void {
    if (mode === "tools") { showApps(true); return; }
    showApps(false);
    const chatting = behindChat && frontWindow() === CHAT;
    openApp(windowOf(mode), href);
    if (chatting) focusApp(CHAT);
  }

  private hrefOf(page: string | null): string {
    return page ? findWin(desktopStore.getState().desk, page)?.href ?? paneHref(page as RightPaneMode) : paneHref("tools");
  }

  // The windows changed. The address, Back and the rest of Mana go by the page in front, so when that is another one the
  // address becomes that page's, as he left it.
  private followDesk(replace = false): void {
    const { wins } = desktopStore.getState().desk;
    for (const id of this.deskIds) if (!wins.some((w) => w.id === id)) forgetView(id);
    this.deskIds = wins.map((w) => w.id);
    const page = frontPage(), left = this.shownPage;
    if (page === left && !replace) return;
    this.shownPage = page;
    keepAddress(left);
    // The public website: an article's title leaves the tab with the article.
    if (SITE && left === "canvas") document.title = SITE.title;
    const href = this.hrefOf(page);
    if (pageAddress() !== href) {
      // Going back to a window he closed would open it again.
      const gone = replace || (left !== null && !isOpen(left));
      history[gone ? "replaceState" : "pushState"](page ? null : { bare: true }, "", atRoot(href));
    }
    this.toolRoute = parseToolRoute(href);
    const mode = this.toolRoute?.mode ?? "tools";
    if (manaStore.getState().rightPaneMode !== mode) manaStore.getState().setRightPaneMode(mode);
  }
  private deskIds: string[] = [];

  /** The address changed by a link, or Back. Says whether the desktop took it. */
  private onDeskAddress(e: Event): boolean {
    // The public website hears both; a new # route tells of itself in the hashchange that follows.
    if (e.type === "popstate" && location.hash) return true;
    const { oldURL } = e as HashChangeEvent;
    if (oldURL) keepAddress(this.shownPage, pageAddress(new URL(oldURL)));
    const address = pageAddress(), route = parseToolRoute(address);
    if (route?.standalone) return false;
    if (!route) return true; // a heading inside a page
    if (route.mode === "tools") {
      // The Tools page is the app list here, over whatever is open.
      if (!(history.state as { bare?: boolean } | null)?.bare) showApps(true);
      const page = frontPage();
      history.replaceState(page ? null : { bare: true }, "", atRoot(this.hrefOf(page)));
    } else {
      this.openOnDesk(route.mode, address);
      this.toolRoute = route;
    }
    return true;
  }

  /** Something asked the store for a page (the companion, a notification, an agent's change). */
  private onDeskMode(mode: RightPaneMode): void {
    this.requestUpdate();
    if (windowOf(mode) === (frontPage() ?? "tools")) return;
    // After the store has told everybody else.
    queueMicrotask(() => {
      if (!this.desktop) return;
      this.openOnDesk(mode, null, true);
      const now = parseToolRoute(this.hrefOf(frontPage()))?.mode ?? "tools";
      if (manaStore.getState().rightPaneMode !== now) manaStore.getState().setRightPaneMode(now);
    });
  }

  private onDockClick = (id: string): void => {
    if (this.justNavDragged) return;
    showApps(false);
    if (frontWindow() !== id) { openApp(id); return; }
    // Already in front: back to its first page, as in the sidebar.
    if (!location.hash.includes("?")) return;
    history.pushState(null, "", paneHref(id as RightPaneMode));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };

  private onDockMenu = (e: MouseEvent, id: string): void => {
    e.preventDefault();
    e.stopPropagation();
    this.hideNavTooltip();
    const tool = manaStore.getState().tools.find((t) => t.name === id), pinned = tool?.placement !== "standalone";
    const entries: MenuEntry[] = [
      ...(tool ? [{ label: pinned ? "Remove from Dock" : "Keep in Dock", icon: pinned ? "lucide-pin-off" : "lucide-pin", run: () => void this.placeTool(id, pinned ? "standalone" : "cockpit") }] : []),
      ...(isOpen(id) ? [{ label: "Close", icon: "lucide-x", run: () => this.querySelector("mana-desktop")?.close(id) }] : []),
    ];
    const anchor = e.currentTarget as HTMLElement, r = anchor.getBoundingClientRect();
    if (entries.length) openMenu({ anchor, label: this.deskLabel(id), side: "in", entries, point: { x: r.right + 14, y: r.top } });
  };

  /** The Dock's own menu: how much its icons grow. */
  private onDockOwnMenu = (e: MouseEvent): void => {
    e.preventDefault();
    this.hideNavTooltip();
    this.deskUi?.settleDock();
    const { settings, setSetting } = manaStore.getState(), now = dockGrow(settings)[0], dock = e.currentTarget as HTMLElement;
    openMenu({
      anchor: dock.querySelector<HTMLElement>(".mana-dock-rule")!, label: "Dock magnification", title: "Magnification", side: "in", point: { x: dock.getBoundingClientRect().right + 10, y: e.clientY },
      entries: DOCK_GROW.map(([key, label]) => ({ label, icon: "lucide-check", checked: key === now, run: () => void setSetting(DOCK_GROW_SETTING, key) })),
    });
  };

  private deskLabel = (id: string): string =>
    id === CHAT ? "Mana" : id === "settings" ? "Settings" : RIGHT_PANE_MODES.find((m) => m.key === id)?.label ?? id;

  private deskPage = (id: string) => {
    if (id === CHAT) {
      return html`<div class="mana-chat-surface flex flex-1 flex-col min-h-0" @dragover=${this.onChatDragOver} @drop=${this.onChatDrop}>
        ${this.renderChatBody(this.chatBox.list, false)}</div>`;
    }
    if (!this.canOpenPane(id as RightPaneMode)) return null; // nobody knows who this is yet
    const capped = id === "finance" || id === "members" ? "max-w-5xl mx-auto" : "";
    return html`<div class="mana-page ${id === "goals" ? "is-scroller is-goals" : ""}">${capped
      ? html`<div class="w-full ${capped} flex flex-col flex-1 min-h-0">${this.renderRightPaneContent(id as RightPaneMode)}</div>`
      : this.renderRightPaneContent(id as RightPaneMode)}</div>`;
  };
  private deskBar = (id: string) => (id === CHAT ? html`<chat-title-bar class="min-w-0 flex flex-1" box></chat-title-bar>` : null);

  private renderDesktop(modes: ReadonlyArray<PaneModeRow>, isOwner: boolean) {
    const ui = this.deskUi, state = manaStore.getState(), { desk, apps } = desktopStore.getState();
    // The app list is the Dock's last icon and the bell is in the top bar.
    const pinned = modes.filter((m) => m.key !== "tools" && m.key !== "notify");
    this.orderedNavKeys = pinned.map((m) => m.key);
    const others = desk.wins.filter((w) => w.id !== CHAT && w.id !== "notify" && !pinned.some((m) => m.key === w.id))
      .map((w) => ({ key: w.id, label: this.deskLabel(w.id), icon: w.id === "settings" ? "settings" : RIGHT_PANE_MODES.find((m) => m.key === w.id)?.icon ?? "layout-grid" }));
    const front = frontWindow(), page = frontPage(desk) as RightPaneMode | null;
    this.openedPane = page;
    const openKey = shortcutLabel(state.settings[OPEN_SHORTCUT_SETTING] ?? DEFAULT_OPEN_SHORTCUT);
    return html`
      <div class="mana-shell is-desktop h-[100dvh] overflow-hidden text-ink font-sans" @notif-navigate=${this.onNotifNavigate}
        @thread-open=${this.onThreadOpen} @search-close=${() => { this.searchOpen = false; }}
        @mana-open-app=${(e: CustomEvent<{ app: string }>) => openApp(windowOf(e.detail.app))}>
        ${this.searchOpen ? html`<thread-search .tools=${RIGHT_PANE_MODES}></thread-search>` : nothing}
        ${ui ? html`
          <mana-desktop .page=${this.deskPage} .label=${this.deskLabel} .bar=${this.deskBar}
            .viewer=${[this.me?.login, this.me?.role, state.tools.length, this.chatBox.list, this.chatQuery, this.chatHidden].join("|")}></mana-desktop>
          <mana-menubar .app=${front ? this.deskLabel(front) : ""} .person=${import.meta.env.VITE_DEMO ? SITE_PERSON : this.account()} .bell=${!import.meta.env.VITE_DEMO} .dev=${this.me?.env === "dev"}
            .dark=${this.theme === "dark"} .onTheme=${() => this.setThemeMode(this.theme === "dark" ? "light" : "dark")}
            .unread=${state.notificationsUnread} .menuOpen=${this.menuOpen} .notesOpen=${front === "notify"} .searchKeys=${"⌘K"}
            .onMenu=${(e: Event) => this.toggleAccount(e, false)} .onSearch=${() => { this.searchOpen = true; }}
            .onNotifications=${() => { if (front === "notify") this.querySelector("mana-desktop")?.close("notify"); else this.openOnDesk("notify"); }}></mana-menubar>
          ${ui.dock({
            apps: pinned, others, isOpen, listOpen: apps, live: this.navLive, pinning: !!this.pinHover,
            links: state.tools.filter((t) => t.type === "link" && t.placement === "cockpit").map((t) => ({ key: t.name, label: t.label || t.name, icon: t.icon || "layout-grid", href: t.target })),
            chat: this.chatHidden ? null : { open: !this.chatMinimized, unread: this.unreadReply, label: `Mana (${openKey})` },
            dropClass: (key) => (this.pinHover?.over === key ? `is-drop-${this.pinHover.pos}` : ""),
            onChat: () => { showApps(false); this.setChatMode("open"); }, onList: () => showApps(!apps),
            onPress: (e, key) => this.onNavPointerDown(e, key, "y"), onClick: this.onDockClick, onMenu: this.onDockMenu, onDockMenu: this.onDockOwnMenu,
            grow: dockGrow(state.settings)[2],
            showTip: this.showNavTooltip, leaveTip: this.leaveNavTooltip, hideTip: this.hideNavTooltip, moveTip: this.placeNavTooltip,
          })}
          ${apps ? html`<mana-app-list></mana-app-list>` : nothing}` : nothing}
        ${isOwner ? html`<mana-companion .owner=${true} avatar=${import.meta.env.BASE_URL + "office-avatars/mana.svg"}
          style=${page && ownWorld(page) ? "display: none" : ""}></mana-companion>` : nothing}
      </div>`;
  }

  /** The chat itself, with its list on the left when that's open: in the chat box, and in its window on the desktop. */
  private renderChatBody(list: boolean | undefined, moved: boolean) {
    return html`
      <div class="flex flex-1 min-h-0">
        ${list ? html`<aside class="mana-chat-list hidden lg:flex" aria-label="Chats">
          <div class="mana-chat-list-search">
            <label>
              <sc-icon name="lucide-search"></sc-icon>
              <input type="text" placeholder="Search chats" aria-label="Search chats" .value=${this.chatQuery}
                @input=${(e: Event) => { this.chatQuery = (e.target as HTMLInputElement).value; }}
                @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape" && this.chatQuery) { e.stopPropagation(); this.chatQuery = ""; } }} />
            </label>
            <button type="button" class="mana-chat-winbtn" aria-label="Hide chats" title="Hide chats" @click=${this.toggleChatList}>
              <sc-icon name="lucide-x"></sc-icon>
            </button>
          </div>
          <sidebar-threads class="mana-chat-list-body" .query=${this.chatQuery}></sidebar-threads>
        </aside>` : nothing}
        <div class="relative flex flex-1 min-w-0 min-h-0 flex-col">
          <!-- Bottom left, on the model row's line: the chat list, a new chat, and reset once the box was moved or resized. -->
          <div class="mana-chat-foot hidden lg:flex">
            <button type="button" class="mana-chat-footbtn" aria-label=${list ? "Hide chats" : "Show chats"} aria-pressed=${list ? "true" : "false"}
              title=${list ? "Hide chats" : "All chats"} @click=${this.toggleChatList}>
              <sc-icon name="lucide-panel-left"></sc-icon>
            </button>
            ${manaStore.getState().oneChat ? html`<button type="button" class="mana-chat-footbtn" aria-label="New chat" title="New chat (⌘N)"
              @click=${() => void this.newChat()}>
              <sc-icon name="lucide-square-pen"></sc-icon>
            </button>` : nothing}
            ${moved
              ? html`<button type="button" class="mana-chat-footbtn" aria-label="Reset the chat's position" title="Reset position"
                  @click=${() => { this.chatBox = resetBox(this.chatBox, window.innerWidth, window.innerHeight); this.saveBox(); }}>
                  <sc-icon name="lucide-undo-2"></sc-icon>
                </button>`
              : nothing}
          </div>
          <chat-pane class="flex-1 min-h-0 my-3 lg:my-0 lg:px-3"></chat-pane>
          <chat-composer class="shrink-0 lg:px-3 lg:pb-2.5 lg:pt-2" tools @chat-tools=${() => { this.mobileTab = "ops"; }}></chat-composer>
        </div>
      </div>`;
  }

  override render() {
    // Demo "tools only" mode: the visitor hid the chat panel (there's no model
    // to talk to in the LLM-free demo), so the ops pane takes the whole shell.
    // Persisted as a setting so the Settings toggle flips it live — this
    // component already re-renders when the settings slice changes.
    const { chatHidden } = this;
    const box = fitBox(this.chatBox, window.innerWidth, window.innerHeight);
    const openKey = shortcutLabel(manaStore.getState().settings?.[OPEN_SHORTCUT_SETTING] ?? DEFAULT_OPEN_SHORTCUT);
    const isOwner = this.me?.role === "owner";
    // Filter modes by role. Member users never see owner-only modes; this
    // both hides the switcher chip and prevents the shell from rendering
    // forbidden mode content if localStorage is stale.
    //
    // Then filter by tool placement: a mode whose tool is "standalone" drops
    // out of the sidebar and remains reachable through Tools.
    // Modes with no registry tool (e.g. canvas) have no placement and always
    // show. Until the registry loads, `tools` is empty → nothing is treated as
    // standalone, so the nav matches its prior behaviour.
    const tools = manaStore.getState().tools;
    const isStandalone = (key: RightPaneMode): boolean =>
      tools.find((t) => t.name === key)?.placement === "standalone";
    const availableModes = this.orderModes(
      RIGHT_PANE_MODES.filter((m) => (!m.ownerOnly || isOwner) && !isStandalone(m.key) && !(import.meta.env.VITE_DEMO && DEMO_HIDDEN.has(m.key))),
    );
    if (this.desktop) return this.renderDesktop(availableModes, isOwner);
    this.orderedNavKeys = availableModes.map((m) => m.key);
    const storedMode = manaStore.getState().rightPaneMode;
    // Placement controls sidebar visibility, not whether a pane can open here.
    // Tools routes keep the shell; old #/t links retain their dedicated room.
    const requestedMode = this.toolRoute?.mode ?? storedMode;
    const allowed = this.canOpenPane(requestedMode);
    const activeMode: RightPaneMode = allowed ? requestedMode : "tools";
    const inlineAssistant = activeMode === "whatsapp" && isOwner && !chatHidden && !import.meta.env.VITE_DEMO;
    const onChat = !chatHidden && !inlineAssistant && this.mobileTab === "chat";
    // A new pane is about to mount: for a moment it may paint from the API cache.
    if (activeMode !== this.openedPane) { this.openedPane = activeMode; this.cacheOpenId = paneOpening(activeMode); }
    const standalone = allowed && this.toolRoute?.standalone ? activeMode : null;
    const inTools = activeMode !== "tools" && Boolean(this.toolRoute?.fromTools || isStandalone(activeMode));
    // Panel-style tools render their own full-height layout (internal scroll +
    // padding); goals-style content scrolls in the section with outer padding.
    const panelMode = ["been-to", "quran", "books", "lapbook", "grocery", "finance", "office", "circle", "learn", "members", "publisher", "whatsapp", "canvas", "notify", "tools", "settings"].includes(activeMode) || !!extensionScreen(activeMode);
    // These desktop tools are self-contained workspaces. Their identity and
    // navigation live inside the tool, so they share the Notes-style inset
    // surface instead of repeating a global title/breadcrumb above it.
    const containedDesktopTools: RightPaneMode[] = [
      "canvas", "notify", "tools", "grocery", "circle", "been-to", "quran", "books", "lapbook", "office", "settings", "learn",
    ];
    const containedDesktop = containedDesktopTools.includes(activeMode) || !!extensionScreen(activeMode);
    // Phones have no top bar: the bottom bar (Tools, Chat, You) does its job,
    // like a phone app. A tool opened on its own keeps its bar.
    const hidesDesktopHeader = containedDesktop || activeMode === "publisher" || activeMode === "goals" || activeMode === "whatsapp";
    // Contained tools and Publisher use their full available width. Individual
    // tools may still cap their own readable content internally.
    const sidebarPanel = containedDesktop || activeMode === "publisher" || activeMode === "whatsapp";
    const showOwl = !chatHidden && !inlineAssistant && this.chatMinimized;
    const owlInChatList = showOwl && activeMode === "whatsapp" && !this.owlPosition;
    // Wide tools share the same 80rem card limit.
    const wideCard = activeMode === "canvas" || activeMode === "goals" || activeMode === "office" || activeMode === "grocery" || activeMode === "notify" || activeMode === "been-to" || activeMode === "quran" || activeMode === "books" || activeMode === "tools" || activeMode === "settings" || (!!extensionScreen(activeMode) && !extensionScreen(activeMode)!.fullWidth);
    return html`
      <div class="mana-shell h-[100dvh] overflow-hidden flex flex-col bg-bg text-ink font-sans" @notif-navigate=${this.onNotifNavigate}
        @thread-open=${this.onThreadOpen} @search-close=${() => { this.searchOpen = false; }}
        @wa-assistant-history=${() => { this.searchOpen = true; }}>
        ${this.searchOpen ? html`<thread-search .tools=${RIGHT_PANE_MODES}></thread-search>` : nothing}
        <div class="flex-1 flex flex-row min-h-0">
        ${standalone ? nothing : this.renderRail(availableModes, inTools ? "tools" : activeMode)}
        <div class="flex-1 flex flex-col min-w-0 min-h-0">
        <header
          class="flex items-center gap-2 lg:gap-0 min-h-12 shrink-0 px-3 sm:px-4 lg:px-0 py-2 lg:py-0 ${hidesDesktopHeader ? "lg:hidden" : ""} ${standalone ? "" : "max-lg:hidden"}"
        >
          <!-- Desktop: the tool's breadcrumb spans the row; the chat floats in its own box. -->
          <div class="hidden lg:flex flex-1 min-w-0 self-stretch">
            <div class="min-w-0 flex items-center ${activeMode === "publisher" ? "px-0" : "px-4"} flex-1" style=${panelMode && activeMode !== "publisher" ? "background:var(--main-card);" : ""}>
              ${activeMode === "publisher"
                ? html`<div class="w-full max-w-[80rem] mx-auto px-3">${this.renderBreadcrumb(activeMode, inTools)}</div>`
                : this.renderBreadcrumb(activeMode, inTools)}
            </div>
          </div>
          <div class="lg:hidden min-w-0">${this.renderMobileNavigation(activeMode, false)}</div>
          <!-- Spacer pushes Chat/Back and the account to the right edge (phones; on desktop the split title row fills). -->
          <div class="flex-1 lg:hidden"></div>
          <div class="${standalone ? "flex" : "hidden"} items-center gap-2 shrink-0">
            ${this.renderAccount()}
          </div>
        </header>

        <main
          class="mana-main-plane relative flex-1 min-h-0 min-w-0 flex flex-col lg:flex-row gap-3 lg:gap-0 overflow-hidden ${owlInChatList ? "has-sidebar-owl" : ""}"
        >
          ${chatHidden || inlineAssistant ? nothing : html`
          <section
            class="${onChat ? "flex is-sheet" : "hidden"} ${this.chatMinimized ? "lg:hidden" : "lg:flex"} ${this.chatBox.mode === "max" ? "is-max" : "is-float"} ${this.chatBox.mode === "open" && box.bottom === 0 ? "is-docked" : ""} mana-chat-card max-lg:flex-1 flex-col min-h-0 overflow-hidden"
            style=${`--cb-right: ${box.right}px; --cb-bottom: ${box.bottom}px; --cb-w: ${box.w}px; --cb-h: ${box.h}px;`}
            aria-label="Chat with Mana"
            @dragover=${this.onChatDragOver}
            @drop=${this.onChatDrop}
            @touchstart=${{ handleEvent: this.chatSwipe.start, passive: true }} @touchmove=${{ handleEvent: this.chatSwipe.move, passive: true }}
            @touchend=${this.chatSwipe.end} @touchcancel=${this.chatSwipe.end}
          >
            <div class="mana-chat-surface mana-card flex flex-1 flex-col min-h-0 overflow-hidden px-3 sm:px-4 pb-3 sm:pb-4 lg:p-0">
              <!-- Phone sheet header: the chat's name and a close button. Swiping it down closes the chat too. -->
              <div class="mana-chat-sheetbar lg:hidden">
                <chat-title-bar class="min-w-0 flex flex-1" box></chat-title-bar>
                <button type="button" class="mana-chat-winbtn" aria-label="Close chat" @click=${() => { this.mobileTab = "ops"; }}>
                  <sc-icon name="lucide-x"></sc-icon>
                </button>
              </div>
              <!-- Desktop title bar: drag to move (floating), double-click to maximize or restore. -->
              <div class="mana-chat-windowbar hidden lg:flex shrink-0 items-center gap-0.5"
                @pointerdown=${(e: PointerEvent) => this.onBoxPointerDown(e, null)}
                @dblclick=${(e: MouseEvent) => {
                  if (e.composedPath().some((n) => n instanceof Element && n.matches("button, a, input, textarea, [role=button], [contenteditable]"))) return;
                  this.setChatMode(this.chatBox.mode === "max" ? "open" : "max");
                }}>
                <chat-title-bar class="min-w-0 flex flex-1" box></chat-title-bar>
                <button type="button" class="mana-chat-winbtn" aria-label=${this.chatBox.mode === "max" ? "Restore chat window" : "Maximize chat"}
                  title=${this.chatBox.mode === "max" ? "Restore" : "Maximize"}
                  @click=${() => this.setChatMode(this.chatBox.mode === "max" ? "open" : "max")}>
                  <sc-icon name=${this.chatBox.mode === "max" ? "lucide-minimize" : "lucide-maximize"}></sc-icon>
                </button>
                <button type="button" class="mana-chat-winbtn" aria-label="Minimize chat" title=${`Minimize (${openKey})`}
                  @click=${() => this.setChatMode("min")}>
                  <sc-icon name="lucide-minus"></sc-icon>
                </button>
              </div>
              ${this.renderChatBody(box.list, this.chatBox.mode === "open" && isMoved(this.chatBox, window.innerWidth, window.innerHeight))}
            </div>
            ${this.chatBox.mode === "open"
              ? (["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const).map((edge) => html`<div class="mana-chat-rz is-${edge}" aria-hidden="true"
                  @pointerdown=${(e: PointerEvent) => this.onBoxPointerDown(e, edge)}></div>`)
              : nothing}
          </section>`}

          <section
            id="ops-scroll"
            class="flex flex-col min-h-0 ${
              // Panel tools render their own full-height layout (internal scroll +
              // padding) → full-bleed section. Goals-style content scrolls here
              // with outer padding. Notes fills the card; reading views keep their width cap.
              panelMode ? "overflow-hidden" : "overflow-y-auto px-3 py-4 sm:p-5 lg:pl-6 is-page"
            } ${containedDesktop ? "mana-contained-host" : ""} ${activeMode === "goals" ? "is-goals" : ""} mana-main-card flex-1"
            style=${`scrollbar-gutter: ${panelMode ? "auto" : "stable"};` /* panel tools scroll inside: a reserved gutter only pushed their card off-centre */}
          >
            <div
              class="w-full ${wideCard ? "max-w-[80rem] mx-auto" : sidebarPanel ? "" : "max-w-5xl mx-auto"} ${containedDesktop ? "mana-contained-surface" : ""} ${panelMode ? "flex flex-col flex-1 min-h-0" : activeMode === "goals" ? "flex flex-col flex-1" : "space-y-6"}"
            >
              ${keyed(this.paneEpoch, this.renderRightPaneContent(activeMode, inlineAssistant))}
            </div>
          </section>
          ${showOwl ? html`<button type="button" class="mana-chat-head hidden lg:grid ${this.owlPosition ? "is-positioned" : ""}"
            style=${this.owlPosition ? `--owl-x:${this.owlPosition.x};--owl-y:${this.owlPosition.y}` : ""}
            aria-label=${`Chat with Mana (${openKey})`} title="Drag to move"
            @pointerdown=${this.onOwlPointerDown} @pointermove=${this.onOwlPointerMove}
            @pointerup=${this.onOwlPointerEnd} @pointercancel=${this.onOwlPointerEnd} @lostpointercapture=${this.onOwlPointerEnd}
            @click=${(event: MouseEvent) => { if (!this.owlDragged || event.detail === 0) this.setChatMode("open"); }}>
            <img draggable="false" src=${import.meta.env.BASE_URL + "office-avatars/mana-owl.webp"} alt="" />
            ${this.unreadReply ? html`<i class="mana-chat-head-dot" aria-label="New reply"></i>` : nothing}
          </button>` : nothing}
        </main>
        ${onChat ? html`<div class="mana-chat-backdrop lg:hidden" aria-hidden="true" @click=${() => { this.mobileTab = "ops"; }}></div>` : nothing}

        ${isOwner ? html`<mana-companion .owner=${true} avatar=${import.meta.env.BASE_URL + "office-avatars/mana.svg"}
          style=${ownWorld(activeMode) ? "display: none" : ""}></mana-companion>` : nothing}
        ${standalone ? nothing : html`<quran-now-playing class="is-phone"></quran-now-playing>${this.renderTabBar(onChat, chatHidden, activeMode)}`}
        </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mana-app": ManaApp;
  }
}
