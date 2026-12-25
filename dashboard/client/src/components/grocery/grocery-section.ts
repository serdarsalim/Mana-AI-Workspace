// Grocery right-pane panel. Same visual language as Goals: Things-3 circular
// checkboxes, click-to-edit names, drag-to-reorder, hover-reveal actions.
//
// Checkbox = bought. Shopping (empty) → click → Pantry (filled). Click a pantry
// item to put it back on the list. Hover a pantry item for "used" (consumed,
// leaves the list but kept for history). Hover any row for the drag handle and
// × delete. Reorder is within a section (shopping / pantry).
//
// Shared across residents — both see and edit the same list. Polls every 4s so
// the other person's changes appear, BUT pauses while you're editing a name or
// dragging, so the background refresh never stomps an in-progress interaction.
//
// NOTE: the delete method is `removeItem`, NOT `remove` — `remove` is a built-in
// HTMLElement method Lit calls to unmount the element. Overriding it breaks
// mode-switching. Don't rename it back.

import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { DragReorderController } from "@/lib/drag-reorder-controller";

// Quick-pick palette for correcting an auto-guessed emoji. The server guesses
// one from the name on add (grocery-emoji.ts); this is the manual override.
// Covers the common food/household groups; the OS keyboard isn't exposed here.
const GROCERY_EMOJI_PALETTE = [
  "🍎", "🍌", "🍓", "🍇", "🍊", "🍅", "🥕", "🥦", "🥬", "🧅",
  "🥔", "🌽", "🥑", "🍞", "🥐", "🍚", "🍝", "🥚", "🥛", "🧀",
  "🧈", "🍗", "🥩", "🥓", "🐟", "🦐", "🥜", "🍯", "🧂", "🫒",
  "🥫", "🍪", "🍫", "🍬", "🍿", "🍕", "☕", "🍵", "🧃", "🥤",
  "🍺", "🍷", "🧻", "🧼", "🧴", "💊", "🍼", "🛒",
];

interface GroceryItem {
  id: number;
  name: string;
  status: "shopping" | "pantry" | "used";
  quantity: string | null;
  category: string | null;
  notes: string | null;
  added_by: string | null;
  added_at: number;
  bought_at: number | null;
  shelf_life_days: number | null;
  emoji: string | null;
}

type SortMode = "az" | "type" | "manual";

const SECTION_CARD = "min-w-0 rounded-xl border border-line bg-surface p-2 sm:p-3";
const GROCERY_ROWS = "grid gap-x-4 @min-[48rem]:grid-cols-2";
const PANTRY_PREVIEW_SIZE = 10;

@customElement("grocery-section")
export class GrocerySection extends TailwindElement {
  @state() private items: GroceryItem[] = [];
  @state() private loading = true;
  @state() private adding = false;
  @state() private error = "";
  @state() private boughtExpanded = false;
  @state() private pantryExpanded = false;
  @state() private editingId: number | null = null;
  @state() private editingExpiryId: number | null = null; // inline-editing a pantry item's expiry
  @state() private emojiPickerFor: number | null = null; // item whose icon palette is open
  @state() private draftActive = false;
  @state() private draftValue = "";
  // Dragging selects the saved Custom order for the affected section.
  @state() private sortMode: SortMode =
    localStorage.getItem("cockpit.grocery_sort") === "type" ? "type" : localStorage.getItem("cockpit.grocery_sort") === "manual" ? "manual" : "az";
  @state() private pantrySort = this.loadPantrySort();
  // Settings (gear popover). Expiry dates are opt-in — off hides the freshness pills.
  @state() private settingsOpen = false;
  @state() private expiryEnabled = localStorage.getItem("cockpit.grocery_expiry") === "1";
  // Which tab is showing. 'grocery' = perishables (Shopping/Pantry); 'buy' =
  // durable non-grocery wishlist (To Buy/Bought, keeps history). Last tab sticks.
  @state() private list: "grocery" | "buy" =
    localStorage.getItem("cockpit.shopping_tab") === "buy" ? "buy" : "grocery";

  private setList(list: "grocery" | "buy"): void {
    if (this.list === list || this.adding) return;
    this.list = list;
    this.draftActive = false;
    this.draftValue = "";
    this.error = "";
    this.boughtExpanded = false;
    this.pantryExpanded = false;
    this.items = [];
    this.loading = true;
    try { localStorage.setItem("cockpit.shopping_tab", list); } catch {}
    void this.refresh();
  }

  private setShoppingSort(sort: SortMode): void {
    this.sortMode = sort;
    try { localStorage.setItem("cockpit.grocery_sort", sort); } catch {}
  }

  private loadPantrySort(): SortMode {
    const saved = localStorage.getItem("cockpit.pantry_sort");
    return saved === "type" || saved === "manual" ? saved : "az";
  }

  private setPantrySort(sort: SortMode): void {
    this.pantrySort = sort;
    try { localStorage.setItem("cockpit.pantry_sort", sort); } catch {}
  }

  private toggleExpiry(): void {
    this.expiryEnabled = !this.expiryEnabled;
    try { localStorage.setItem("cockpit.grocery_expiry", this.expiryEnabled ? "1" : "0"); } catch {}
  }

  // Lightweight keyword → category. Checked in order; first match wins.
  private inferCategory(name: string): string {
    const n = name.toLowerCase();
    const has = (...words: string[]) => words.some(w => n.includes(w));
    if (has("beef","chicken","lamb","mutton","pork","fish","prawn","shrimp","meat","turkey","duck","salmon","tuna","crab","squid","sardine")) return "Meat & Fish";
    if (has("milk","yogurt","yoghurt","cheese","butter","cream","egg")) return "Dairy & Eggs";
    if (has("rice","pasta","flour","bread","oat","cereal","noodle","coconut milk","gula","basmati","soy sauce","fish sauce","stock","broth","lentil","bean","chickpea","tamarind paste","tomato paste","tomato sauce")) return "Pantry";
    if (has("cardamom","cinnamon","cumin","turmeric","clove","nutmeg","bay leaf","bay leave","star anise","paprika","masala","saffron","garam","chili","chilli","coriander powder","fennel","mustard seed")) return "Spices";
    if (has("oil","sugar","salt","sauce","paste","vinegar")) return "Pantry";
    if (has("cucumber","lime","lemon","cabbage","eggplant","aubergine","okra","ocra","mango","pandan","lemongrass","tom yam","coriander","garlic","onion","ginger","tomato","domates","patates","potato","carrot","spinach","lettuce","kale","broccoli","celery","mushroom","pear","apple","banana","orange","grape","berry","avocado","capsicum","chive","biber","pepper","herb","leaf","leaves","tamarind")) return "Produce";
    return "Other";
  }

  private static readonly CATEGORY_ORDER = ["Produce","Meat & Fish","Dairy & Eggs","Spices","Pantry","Other"];
  private poll: ReturnType<typeof setInterval> | null = null;
  private readonly phoneLayout = typeof matchMedia === "function" ? matchMedia("(max-width: 1023px)") : null;
  private onPhoneLayoutChange = () => this.requestUpdate();

  private gearIcon() {
    return html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>`;
  }

  private renderSettings() {
    return html`<div
      class="absolute right-0 top-full mt-1 z-30 w-56 p-2 rounded-lg border border-line bg-surface shadow-lg"
      @click=${(e: Event) => e.stopPropagation()}
    >
      <div class="flex items-center justify-between gap-3 px-1.5 py-1 text-xs text-ink">
        <span>Expiry dates</span>
        <button
          type="button"
          role="switch"
          aria-label="Expiry dates"
          aria-checked=${this.expiryEnabled}
          class="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${this.expiryEnabled ? "bg-accent" : "bg-line"}"
          @click=${this.toggleExpiry}
        >
          <span class="inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${this.expiryEnabled ? "translate-x-3.5" : "translate-x-0.5"}"></span>
        </button>
      </div>
      <p class="px-1.5 pt-0.5 text-[10px] text-muted/70 leading-snug">Show freshness pills on pantry items.</p>
    </div>`;
  }

  private drag = new DragReorderController(this, {
    type: "text/x-grocery-id",
    onReorder: (id, idx) => this.reorder(id, idx),
  });

  private readonly _closeMenus = () => {
    if (this.emojiPickerFor !== null) this.emojiPickerFor = null;
    if (this.settingsOpen) this.settingsOpen = false;
  };

  private readonly refreshLiveList = (): void => {
    // Keep the current rows while editing or dragging.
    if (document.hidden || this.editingId !== null || this.editingExpiryId !== null
      || this.emojiPickerFor !== null || this.draftActive || this.drag.active) return;
    void this.refresh({ cache: "no-store" });
  };

  // The owl's successful action (and Undo) refreshes the same live list.
  // An explicit view action uses these same controls and saved preferences.
  private readonly onShoppingChanged = (event: Event): void => {
    const d = (event as CustomEvent<{ list?: string; sort?: string; expiry?: boolean; bought?: boolean; ack?: () => void }>).detail;
    if (!d || (d.list !== "grocery" && d.list !== "buy")) return;
    if (this.adding && this.list !== d.list) return;
    d.ack?.();
    const changedList = this.list !== d.list;
    if (changedList) this.setList(d.list);
    if (d.sort === "az" || d.sort === "type" || d.sort === "manual") {
      this.setShoppingSort(d.sort);
    }
    if (typeof d.expiry === "boolean") {
      this.expiryEnabled = d.expiry;
      try { localStorage.setItem("cockpit.grocery_expiry", d.expiry ? "1" : "0"); } catch {}
    }
    if (typeof d.bought === "boolean") this.boughtExpanded = d.bought;
    if (!changedList && this.editingId === null && this.editingExpiryId === null && !this.adding) void this.refresh();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refresh();
    document.addEventListener("click", this._closeMenus);
    document.addEventListener("visibilitychange", this.refreshLiveList);
    window.addEventListener("mana:shopping-changed", this.onShoppingChanged);
    this.phoneLayout?.addEventListener("change", this.onPhoneLayoutChange);
    // Check for writes from Fox or another device while this pane is visible.
    this.poll = setInterval(this.refreshLiveList, 4000);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("click", this._closeMenus);
    document.removeEventListener("visibilitychange", this.refreshLiveList);
    window.removeEventListener("mana:shopping-changed", this.onShoppingChanged);
    this.phoneLayout?.removeEventListener("change", this.onPhoneLayoutChange);
    if (this.poll) clearInterval(this.poll);
  }

  private async refresh(options?: RequestInit): Promise<void> {
    const list = this.list;
    try {
      const r = await fetch(`/api/grocery?list=${list}`, options);
      if (!r.ok) throw new Error();
      const data = (await r.json()) as { items: GroceryItem[] };
      if (this.list !== list) return;
      this.items = data.items;
    } catch {
      if (this.list === list && this.loading) this.error = "Couldn't load your items. Please reopen this tab to try again.";
    }
    if (this.list === list) this.loading = false;
  }

  // Keep legacy quantities readable in the same editable text value.
  private itemText(item: GroceryItem): string {
    return [item.quantity?.trim(), item.name].filter(Boolean).join(" ");
  }

  private openDraft(): void {
    this.draftActive = true;
    this.error = "";
    void this.updateComplete.then(() => this.focusDraft());
  }

  private cancelDraft(): void {
    if (this.adding) return;
    this.draftActive = false;
    this.draftValue = "";
    this.error = "";
  }

  private async setStatus(item: GroceryItem, status: GroceryItem["status"]): Promise<void> {
    await fetch(`/api/grocery/${item.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status }),
    });
    await this.refresh();
  }

  private async rename(item: GroceryItem, value: string): Promise<boolean> {
    if (this.editingId !== item.id) return false;
    this.editingId = null;
    const next = value.trim();
    if (!next || next === this.itemText(item)) return true;
    try {
      const r = await fetch(`/api/grocery/${item.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: next, quantity: null }),
      });
      if (!r.ok) throw new Error();
      this.error = "";
      await this.refresh();
      return true;
    } catch {
      this.error = "Couldn't update this item. Please try again.";
      return false;
    }
  }

  // Commit an item name. If this was the last Shopping row and the user hit
  // Enter, open a blank draft row so they can keep adding without
  // reaching for the add button (Things/Notes-style fast entry).
  private async commitName(item: GroceryItem, value: string, openDraft: boolean): Promise<void> {
    const saved = await this.rename(item, value);
    if (saved && openDraft) this.openDraft();
  }

  private focusDraft(): void {
    const el = this.renderRoot?.querySelector<HTMLInputElement>(".grocery-draft");
    el?.focus();
  }

  // The new item row. Enter saves and opens the next blank row (chain);
  // blur saves and closes; empty/Escape just closes.
  private async commitDraft(chain: boolean): Promise<void> {
    if (!this.draftActive || this.adding) return;
    const name = this.draftValue.trim();
    if (!name) { this.cancelDraft(); return; }
    this.adding = true;
    this.error = "";
    try {
      const r = await fetch("/api/grocery", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, list: this.list }),
      });
      if (!r.ok) throw new Error();
      this.draftValue = "";
      await this.refresh();
      this.draftActive = chain;
      if (chain) void this.updateComplete.then(() => this.focusDraft());
    } catch {
      this.error = "Couldn't add this item. Your text is still here. Try again.";
    } finally {
      this.adding = false;
    }
  }

  private async reorder(id: number, targetIndex: number): Promise<void> {
    const inPantry = this.list === "grocery" && this.items.find((item) => item.id === id)?.status === "pantry";
    const response = await fetch(`/api/grocery/${id}/reorder`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetIndex }),
    });
    if (!response.ok) { this.error = "Could not save the item order. Please try again."; return; }
    if (inPantry) this.setPantrySort("manual");
    else this.setShoppingSort("manual");
    await this.refresh();
  }

  // Emoji → self-hosted Twemoji SVG path (colorful, consistent across devices).
  // Same renderer as finance; non-emoji strings return null so we render text.
  private iconUrl(icon: string): string | null {
    if (!/\p{Extended_Pictographic}/u.test(icon)) return null;
    const base = /‍/.test(icon) ? icon : icon.replace(/️/g, "");
    const cp = [...base].map((c) => c.codePointAt(0)!.toString(16)).join("-");
    return cp ? `/twemoji/${cp}.svg` : null;
  }

  // The leading icon avatar. Null/empty → a faint cart so the slot is still
  // tappable to assign one. Always a button: click toggles the palette.
  private renderIcon(item: GroceryItem) {
    const icon = item.emoji;
    const url = icon ? this.iconUrl(icon) : null;
    const inner = url
      ? html`<img src=${url} alt="" class="w-[18px] h-[18px] select-none" draggable="false" />`
      : icon
        ? html`<span class="text-[15px] leading-none">${icon}</span>`
        : html`<span class="text-muted/40 text-[13px] leading-none">🛒</span>`;
    return html`<button
      type="button"
      class="shrink-0 inline-flex items-center justify-center w-[18px] h-[18px]"
      title="Change icon"
      @dblclick=${(e: Event) => { e.stopPropagation(); this.emojiPickerFor = this.emojiPickerFor === item.id ? null : item.id; }}
    >${inner}</button>`;
  }

  private async pickEmoji(item: GroceryItem, emoji: string): Promise<void> {
    this.emojiPickerFor = null;
    await fetch(`/api/grocery/${item.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emoji: emoji || null }),
    });
    await this.refresh();
  }

  private renderEmojiPalette(item: GroceryItem) {
    return html`<div
      class="absolute left-0 top-full mt-1 z-30 w-56 p-1.5 rounded-lg border border-line bg-surface shadow-lg flex flex-wrap gap-0.5"
      @click=${(e: Event) => e.stopPropagation()}
    >
      ${GROCERY_EMOJI_PALETTE.map(
        (em) => html`<button type="button" class="w-7 h-7 rounded hover:bg-hover flex items-center justify-center text-base leading-none"
          @click=${() => void this.pickEmoji(item, em)}>${em}</button>`,
      )}
      <button type="button" class="px-2 text-[11px] text-muted hover:text-ink self-center" @click=${() => void this.pickEmoji(item, "")}>none</button>
    </div>`;
  }

  // NB: named removeItem, not remove — see file header.
  private async removeItem(item: GroceryItem): Promise<void> {
    await fetch(`/api/grocery/${item.id}`, { method: "DELETE" });
    await this.refresh();
  }

  // Set an item's expiry to N days from now (inline edit / agent). Stored as
  // shelf_life_days = elapsed-since-bought + N, so expiry = now + N.
  private async setExpiryDays(item: GroceryItem, value: string): Promise<void> {
    this.editingExpiryId = null;
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return;
    const elapsed = item.bought_at ? Math.floor(Date.now() / 1000 - item.bought_at) / 86400 : 0;
    const shelf = Math.max(0, Math.round(elapsed) + n);
    await fetch(`/api/grocery/${item.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shelf_life_days: shelf }),
    });
    await this.refresh();
  }

  // Compact duration: <30d → days, <1y → months, else years. Keeps sign so
  // expired items read negative (e.g. -2m).
  private fmtDuration(days: number): string {
    const abs = Math.abs(days);
    if (abs < 30) return `${days}d`;
    if (abs < 365) return `${Math.round(days / 30)}m`;
    return `${Math.round(days / 365)}y`;
  }

  private hourglass() {
    // Filled hourglass — reads cleaner than a thin outline at 11px.
    return html`<svg class="hidden" width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 2h12a1 1 0 0 1 0 2h-1v2.5a5 5 0 0 1-1.9 3.92L13 12l2.1 1.58A5 5 0 0 1 17 17.5V20h1a1 1 0 1 1 0 2H6a1 1 0 1 1 0-2h1v-2.5a5 5 0 0 1 1.9-3.92L11 12 8.9 10.42A5 5 0 0 1 7 6.5V4H6a1 1 0 0 1 0-2z" />
    </svg>`;
  }

  private expiryInput(item: GroceryItem, current: number | null) {
    return html`<span class="shrink-0 inline-flex items-center gap-1 text-[10px] text-ink">
      ${this.hourglass()}
      <input
        type="number"
        class="w-10 bg-transparent border-b border-line text-[11px] outline-none text-right"
        .value=${current != null ? String(current) : ""}
        autofocus
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Enter") { e.preventDefault(); void this.setExpiryDays(item, (e.target as HTMLInputElement).value); }
          else if (e.key === "Escape") this.editingExpiryId = null;
        }}
        @blur=${(e: Event) => void this.setExpiryDays(item, (e.target as HTMLInputElement).value)}
      />d
    </span>`;
  }

  // Freshness pill for pantry items. Hourglass + days, color-coded. Click to
  // edit inline (days from now). Always shown regardless of notification mute.
  private renderExpiry(item: GroceryItem) {
    if (this.list === "buy" || !this.expiryEnabled || item.status !== "pantry" || !item.bought_at) return nothing;
    if (this.editingExpiryId === item.id) {
      const cur = item.shelf_life_days != null ? Math.floor((item.bought_at + item.shelf_life_days * 86400 - Date.now() / 1000) / 86400) : null;
      return this.expiryInput(item, cur);
    }
    // No shelf life set — nothing to show.
    if (item.shelf_life_days == null) return nothing;
    const daysLeft = Math.floor((item.bought_at + item.shelf_life_days * 86400 - Date.now() / 1000) / 86400);
    // Only show when expiring within 3 days (or already expired).
    if (daysLeft > 3) return nothing;
    const cls = daysLeft < 0 ? "text-red-600 bg-red-500/10" : "text-amber-600 bg-amber-500/10";
    return html`<button
      type="button"
      class="ml-auto shrink-0 inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full leading-none ${cls}"
      title="Expiry — click to edit"
      @click=${() => { this.editingExpiryId = item.id; }}
    >${this.hourglass()}${this.fmtDuration(daysLeft)}</button>`;
  }

  private renderCheck(item: GroceryItem) {
    const bought = item.status === "pantry";
    const next = bought ? "shopping" : "pantry";
    return html`
      <button
        type="button"
        class="shrink-0 inline-flex items-center justify-center rounded-full transition-colors ${bought
          ? "bg-accent border-accent"
          : "bg-transparent border-line hover:border-ink"}"
        style="width:16px;height:16px;border-width:1.5px;border-style:solid;"
        aria-label=${bought ? "Move back to shopping" : "Mark bought"}
        title=${bought ? "Bought — click to move back" : "Mark bought"}
        @click=${() => void this.setStatus(item, next)}
      >
        ${bought
          ? html`<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 8.5 L6.5 12 L13 4.5" />
            </svg>`
          : nothing}
      </button>
    `;
  }

  // index = position within this item's section (used for drop target).
  // enterAddsRow: Enter on this row opens a blank draft below (last Shopping row).
  private renderItem(item: GroceryItem, index: number, enterAddsRow = false, canReorder = true) {
    const editing = this.editingId === item.id;
    return html`
      <li
        data-row-key=${`grocery:${item.id}`}
        draggable=${this.drag.isDragging(item.id) ? "true" : "false"}
        @dragstart=${(e: DragEvent) => this.drag.onDragStart(e, item.id)}
        @dragend=${this.drag.onDragEnd}
        @dragover=${canReorder ? (e: DragEvent) => this.drag.onDragOver(e, item.id, index) : nothing}
        @dragleave=${this.drag.onDragLeave}
        @drop=${canReorder ? (e: DragEvent) => this.drag.onDrop(e, item.id, index) : nothing}
        class="group relative flex min-h-11 items-center gap-2 px-3 rounded-md hover:bg-hover focus-within:bg-hover ${this.drag.dropClass(item.id)}"
      >
        ${canReorder ? html`<span
          class="hidden lg:inline-flex shrink-0 cursor-grab text-muted opacity-0 group-hover:opacity-60 group-focus-within:opacity-60 hover:!opacity-100 select-none leading-none"
          style="font-size:14px;letter-spacing:-1px;"
          title="Drag to reorder"
          @mousedown=${() => this.drag.arm(item.id)}
          @mouseup=${this.drag.disarm}
        >⠿</span>` : nothing}
        ${this.renderCheck(item)}
        <span class="relative shrink-0">
          ${this.renderIcon(item)}
          ${this.emojiPickerFor === item.id ? this.renderEmojiPalette(item) : nothing}
        </span>
        <!-- Content carries the divider, so the line is inset (starts after the
             checkbox) — iOS-list style. Subtle on both mobile and desktop. -->
        <div class="flex-1 min-w-0 flex items-center gap-2 py-2.5 border-b border-line/30">
          ${editing
            ? html`<input
                class="flex-1 min-w-0 bg-transparent text-base text-ink outline-none border-b border-accent"
                aria-label="Item"
                .value=${this.itemText(item)}
                autofocus
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Enter") { e.preventDefault(); void this.commitName(item, (e.target as HTMLInputElement).value, enterAddsRow); }
                  else if (e.key === "Escape") this.editingId = null;
                }}
                @blur=${(e: Event) => void this.rename(item, (e.target as HTMLInputElement).value)}
              />`
            : html`<span class="flex-1 min-w-0 text-[17px] text-ink cursor-text break-words" role="button" tabindex="0" aria-label=${`Edit ${this.itemText(item)}`}
                @click=${() => this.editItem(item)}
                @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.editItem(item); } }}>${this.itemText(item)}</span>`}
          ${this.renderExpiry(item)}
        </div>
        <button
          type="button"
          class="shrink-0 grid place-items-center w-7 h-8 rounded text-muted opacity-50 lg:opacity-0 lg:group-hover:opacity-70 group-focus-within:opacity-70 focus-visible:opacity-100 hover:bg-hover hover:!opacity-100 text-base"
          aria-label=${`Remove ${this.itemText(item)}`}
          title="Consumed — remove"
          @click=${() => void this.removeItem(item)}
        >×</button>
      </li>
    `;
  }

  private editItem(item: GroceryItem): void {
    this.editingId = item.id;
    void this.updateComplete.then(() => this.querySelector<HTMLInputElement>(`[data-row-key="grocery:${item.id}"] input`)?.focus());
  }

  private renderDraftRow() {
    return html`
      <li class="col-span-full flex min-h-11 items-center gap-2 px-3 rounded-md bg-accent/5">
        <span class="hidden lg:inline-flex shrink-0 w-[14px]"></span>
        <span class="shrink-0 rounded-full border border-accent/40 w-4 h-4" aria-hidden="true"></span>
        <span class="shrink-0 w-[18px] h-[18px]" aria-hidden="true"></span>
          <input
            class="grocery-draft flex-1 min-w-0 py-2.5 bg-transparent text-base text-ink outline-none placeholder:text-muted"
            aria-label="New item"
            placeholder=${this.list === "grocery" ? "e.g. 4 apples" : "New item"}
            .value=${this.draftValue}
            ?readonly=${this.adding}
            @input=${(e: Event) => { this.draftValue = (e.target as HTMLInputElement).value; }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.isComposing) return;
              if (e.key === "Enter") { e.preventDefault(); void this.commitDraft(true); }
              else if (e.key === "Escape") { e.preventDefault(); this.cancelDraft(); }
            }}
            @blur=${() => void this.commitDraft(false)}
          />
        <button type="button" aria-label="Add item to list" class="grid place-items-center w-8 h-8 shrink-0 rounded-md text-accent hover:bg-accent/10 disabled:opacity-40"
          ?disabled=${this.adding || !this.draftValue.trim()}
          @mousedown=${(e: Event) => e.preventDefault()}
          @click=${() => void this.commitDraft(false)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>
        </button>
        <button type="button" aria-label="Cancel new item" class="w-8 h-8 shrink-0 rounded-md text-muted hover:text-ink hover:bg-hover"
          ?disabled=${this.adding}
          @mousedown=${(e: Event) => e.preventDefault()}
          @click=${this.cancelDraft}>×</button>
      </li>
    `;
  }

  // Each status group is its own card — Shopping (a to-buy list) and Pantry
  // (home inventory with expiry) are different modes, so they read better
  // separated. No overflow-hidden here: it would clip the emoji palette popover.
  private renderSection(label: string, items: GroceryItem[], empty: string, withDraft = false) {
    const addInCard = withDraft && !this.phoneLayout?.matches;
    const showDraft = addInCard && this.draftActive;
    return html`
      <section class=${SECTION_CARD}>
        ${this.renderSectionHeader(label, items.length, addInCard, this.renderSort(label, this.sortMode, (sort) => this.setShoppingSort(sort)))}
        ${items.length === 0 && !showDraft
          ? html`<p class="px-3 py-4 text-sm text-muted">${empty}</p>`
          : html`<ul class="pb-2 ${this.list === "grocery" ? GROCERY_ROWS : ""}">
              ${showDraft ? this.renderDraftRow() : nothing}
              ${items.map((i, idx) => this.renderItem(i, idx, withDraft && idx === items.length - 1))}
            </ul>`}
      </section>
    `;
  }

  private groupByType(items: GroceryItem[]) {
    const groups = new Map<string, GroceryItem[]>();
    for (const item of items) {
      const cat = item.category || this.inferCategory(item.name);
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat)!.push(item);
    }
    for (const arr of groups.values()) arr.sort((a, b) => a.name.localeCompare(b.name));
    const ordered = GrocerySection.CATEGORY_ORDER.filter(c => groups.has(c))
      .concat([...groups.keys()].filter(c => !GrocerySection.CATEGORY_ORDER.includes(c)));
    return ordered.map((category) => ({ category, items: groups.get(category)! }));
  }

  private renderSectionGrouped(label: string, items: GroceryItem[], empty: string, withDraft = false) {
    const groups = this.groupByType(items);
    const addInCard = withDraft && !this.phoneLayout?.matches;
    const showDraft = addInCard && this.draftActive;
    return html`
      <section class=${SECTION_CARD}>
        ${this.renderSectionHeader(label, items.length, addInCard, this.renderSort(label, this.sortMode, (sort) => this.setShoppingSort(sort)))}
        ${items.length === 0 && !showDraft
          ? html`<p class="px-3 py-4 text-sm text-muted">${empty}</p>`
          : html`<div class="pb-2">
              ${groups.length === 0 && showDraft ? html`<ul>${this.renderDraftRow()}</ul>` : nothing}
              ${groups.map(({ category, items }, groupIndex) => html`<div>
                <div class="px-3 pt-4 pb-1 text-sm font-medium text-muted select-none">${category}</div>
                <ul class=${GROCERY_ROWS}>
                  ${groupIndex === 0 && showDraft ? this.renderDraftRow() : nothing}
                  ${items.map((i, idx) => this.renderItem(i, idx, false, withDraft))}
                </ul>
              </div>`)}
            </div>`}
      </section>
    `;
  }

  private renderPantry(items: GroceryItem[]) {
    const limit = this.pantryExpanded ? items.length : PANTRY_PREVIEW_SIZE;
    let remaining = limit;
    const rows = this.pantrySort === "type" ? this.groupByType(items).map(({ category, items }) => {
      const visible = items.slice(0, remaining);
      remaining -= visible.length;
      if (!visible.length) return nothing;
      return html`<div>
        <div class="px-3 pt-4 pb-1 text-sm font-medium text-muted select-none">${category}</div>
        <ul class=${GROCERY_ROWS}>${visible.map((item, index) => this.renderItem(item, index, false, false))}</ul>
      </div>`;
    }) : html`<ul class=${GROCERY_ROWS}>${items.slice(0, limit).map((item, index) => this.renderItem(item, index))}</ul>`;
    return html`<section class=${SECTION_CARD}>
      ${this.renderSectionHeader("Pantry", items.length, false, this.renderSort("Pantry", this.pantrySort, (sort) => this.setPantrySort(sort)))}
      <div id="shopping-pantry-items" class="pb-2">${items.length ? rows : html`<p class="px-3 py-4 text-sm text-muted">Your pantry is empty.</p>`}</div>
      ${items.length > PANTRY_PREVIEW_SIZE ? html`<button type="button"
        class="min-h-11 px-3 rounded-md text-sm font-medium text-accent hover:bg-accent/10"
        aria-expanded=${this.pantryExpanded} aria-controls="shopping-pantry-items"
        @click=${() => { this.pantryExpanded = !this.pantryExpanded; }}>${this.pantryExpanded ? "Show less" : "Show more"}</button>` : nothing}
    </section>`;
  }

  // Keep the phone's add button outside the scroll area, next to its editor.
  private renderAddRow() {
    return html`<button type="button" class="flex w-full min-h-11 items-center gap-2 px-3 rounded-md text-sm font-medium text-accent hover:bg-accent/10 disabled:opacity-50"
      ?disabled=${this.adding} @click=${this.openDraft}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      Add item
    </button>`;
  }

  private renderSort(label: string, mode: SortMode, setSort: (sort: SortMode) => void) {
    const current = mode === "type" ? "By type" : mode === "manual" ? "Custom" : "A–Z";
    const next = mode === "az" ? "type" : "az";
    const description = `${label} sort: ${current}. Switch to ${next === "type" ? "by type" : "A to Z"}.`;
    return html`<button type="button"
      class="shrink-0 whitespace-nowrap h-8 px-2 rounded-md text-xs font-medium text-ink bg-hover hover:bg-active transition-colors"
      aria-label=${description}
      @click=${() => setSort(next)}
    >${current}</button>`;
  }

  private renderSectionHeader(label: string, count: number, withAdd: boolean, action: TemplateResult) {
    return html`<div class="flex items-center justify-between gap-3 px-3 pt-1 pb-2">
      <h3 class="text-base font-medium text-ink">${label} ${count ? html`<span class="ml-1.5 text-xs font-normal text-muted tabular-nums">${count}</span>` : nothing}</h3>
      <div class="flex shrink-0 items-center gap-1">
        ${action}
        ${withAdd ? html`<button type="button" class="inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-xs font-medium text-accent hover:bg-accent/10 disabled:opacity-50"
          ?disabled=${this.adding} @mousedown=${(e: Event) => { if (this.draftActive) e.preventDefault(); }} @click=${this.openDraft}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Add item
        </button>` : nothing}
      </div>
    </div>`;
  }

  private renderBought(items: GroceryItem[]) {
    if (!items.length) return nothing;
    return html`<section class=${SECTION_CARD}>
      <button type="button" class="flex w-full items-center gap-2 px-3 py-2 text-sm text-ink rounded-md hover:bg-hover"
        aria-expanded=${this.boughtExpanded} aria-controls="shopping-bought-items"
        @click=${() => { this.boughtExpanded = !this.boughtExpanded; }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d=${this.boughtExpanded ? "m6 9 6 6 6-6" : "m9 6 6 6-6 6"} /></svg>
        <span>Bought</span><span class="text-xs text-muted tabular-nums">${items.length}</span>
      </button>
      <ul id="shopping-bought-items" ?hidden=${!this.boughtExpanded} class="pt-1 pb-2">${this.boughtExpanded ? items.map((item, idx) => this.renderItem(item, idx)) : nothing}</ul>
    </section>`;
  }

  override render() {
    const az = (arr: GroceryItem[], mode = this.sortMode) => mode === "az"
      ? [...arr].sort((a, b) => a.name.localeCompare(b.name))
      : arr;
    const shopping = az(this.items.filter((i) => i.status === "shopping"));
    const pantryMode = this.list === "grocery" ? this.pantrySort : this.sortMode;
    const pantry = az(this.items.filter((i) => i.status === "pantry"), pantryMode);
    const grouped = this.sortMode === "type" && this.list === "grocery";
    const todo = this.list === "buy" ? "To buy" : "Shopping";
    const phoneFooter = this.phoneLayout?.matches && !this.loading;
    const error = this.error ? html`<p role="alert" class="px-3 py-2 text-sm text-red-600">${this.error}</p>` : nothing;
    const empty = this.list === "buy" ? "Add something you want to get." : "Your shopping list is clear.";

    return html`
      <div class="flex flex-col h-full min-h-0">
        <header class="by-lights [--lead:16px] [--cap:35rem] lg:[--lead:28px] lg:[--cap:var(--win-w)] w-full max-w-[35rem] lg:max-w-none mx-auto px-4 lg:px-7 pt-2 shrink-0 flex flex-wrap items-center justify-between gap-x-3">
          <div class="flex items-center gap-5" role="tablist" aria-label="Shopping lists">
            ${(["grocery", "buy"] as const).map((l) => html`<button
              type="button"
              role="tab"
              aria-selected=${this.list === l}
              class="px-0.5 py-3 border-b-2 text-sm transition-colors ${this.list === l ? "text-ink font-semibold border-ink" : "text-muted border-transparent hover:text-ink"}"
              @click=${() => this.setList(l)}
            ><span class="tab-label" data-label=${l === "grocery" ? "Grocery" : "To buy"}>${l === "grocery" ? "Grocery" : "To buy"}</span></button>`)}
          </div>
          <div class="flex items-center gap-1">
            ${this.list === "grocery"
              ? html`<div class="relative">
                  <button type="button"
                    class="grid place-items-center w-8 h-8 rounded-md ${this.settingsOpen ? "text-ink bg-hover" : "text-muted hover:text-ink hover:bg-hover"} transition-colors"
                    aria-label="Grocery settings"
                    @click=${(e: Event) => { e.stopPropagation(); this.settingsOpen = !this.settingsOpen; }}
                  >${this.gearIcon()}</button>
                  ${this.settingsOpen ? this.renderSettings() : nothing}
                </div>`
              : nothing}
          </div>
        </header>

        <div class="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 lg:px-7 lg:pb-24" style="scrollbar-gutter:stable" aria-busy=${this.loading}>
          <div class="w-full max-w-[35rem] lg:max-w-none mx-auto @container space-y-4">
            ${phoneFooter && this.draftActive ? nothing : error}
            ${this.loading ? html`<div class="h-24 rounded-lg bg-surface animate-pulse motion-reduce:animate-none" aria-label="Loading items"></div>` : html`
              ${grouped
                ? this.renderSectionGrouped(todo, shopping, empty, true)
                : this.renderSection(todo, shopping, empty, true)}
              ${this.list === "grocery" ? this.renderPantry(pantry) : this.renderBought(pantry)}
            `}
          </div>
        </div>
        ${phoneFooter ? html`<footer class="w-full max-w-[35rem] mx-auto shrink-0 bg-surface px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4">
          ${this.draftActive ? html`${error}<ul>${this.renderDraftRow()}</ul>` : this.renderAddRow()}
        </footer>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "grocery-section": GrocerySection;
  }
}
