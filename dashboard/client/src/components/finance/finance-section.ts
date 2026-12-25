// Finance right-pane panel. Shared (the owner's household) — one ledger, not
// per-user (db helpers key to financeUser() = the owner login). Three internal tabs:
//   - Budget (zero-based): income on top, categories below, click a category to
//     log a transaction against it and to see/edit this month's entries. Bars
//     show plan vs actual. This is the daily surface.
//   - Recurring: bidirectional cash flows (auto-log job lands later).
//   - Net worth: managed accounts + a month-over-month total.
//
// Currency is derive-on-read: amounts come from the API already converted to the
// base currency. Entry can be in any currency; the server stores the original.
// Mirrors the office/grocery panels. Same actions are available to the
// finance-keeper agent (chat / MCP), so this is one of two equal surfaces.

import { html, nothing } from "lit";
import type { PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { ChartConfiguration } from "chart.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/date-picker";
import "@/components/ui/sc-dialog";
import "@/components/ui/sc-toggle";
import "./finance.css";
import { manaStore } from "@/store/mana-store";
import "./finance-chart";
import "./currency-select";

type Tab = "budget" | "recurring" | "networth" | "year";
type CardPrefs = { savingsGoal: boolean; fixedPayments: boolean; expenseDonut: boolean };

// Budget-view card layout. On a wide panel Expenses is the left column and
// every other card stacks in the right column; on a narrow panel all cards
// stack in one column (Expenses first). Desktop drag-and-drop reorders the
// right column. Order persists per household; `span` is kept in the saved
// shape for compatibility but no longer read.
type CardId = "expenses" | "fixed" | "savings" | "donut";
type DropMode = "stack-before" | "stack-after";
interface LayoutItem { id: CardId; span: 1 | 2 }
// Fallback order for cards without a saved position.
const CARD_ORDER: readonly CardId[] = ["expenses", "fixed", "savings", "donut"];

// Palette for category-keyed charts (donut slices, stacked bars). Deterministic
// by index so a category keeps its colour across renders.
const CHART_PALETTE = [
  "#6366f1", "#8b5cf6", "#ec4899", "#f59e0b", "#10b981", "#06b6d4",
  "#ef4444", "#84cc16", "#f97316", "#14b8a6", "#a855f7", "#3b82f6",
  "#eab308", "#22c55e", "#e11d48", "#0ea5e9", "#d946ef", "#65a30d",
];
const color = (i: number): string => CHART_PALETTE[i % CHART_PALETTE.length]!;

// Curated quick-pick emojis for category icons (finance-flavoured + general).
// The OS emoji keyboard still works in the text field for anything else.
const EMOJI_PALETTE = [
  "🍎", "🛒", "🍕", "🍔", "☕", "🍺", "🚗", "⛽", "🏠", "💡",
  "💧", "❤️", "💊", "🏥", "🛍️", "👕", "🎬", "🎮", "🎵", "✈️",
  "🏖️", "💻", "📱", "📶", "🐤", "👶", "🎓", "🎁", "💰", "🏦",
  "📈", "🐱", "⚽", "🏋️", "🔧", "📚", "🎉", "✂️", "🌳", "🚌",
];

interface BudgetCategory {
  id: number;
  name: string;
  icon: string | null;
  active: 0 | 1;
  budget: number;
  spent: number;
  committed: number;
}
interface BudgetView {
  month: string;
  baseCurrency: string;
  income: { actual: number; committed: number; committedItems: Array<{ name: string; date: string; base: number; recurring_id: number }> };
  categories: BudgetCategory[];
  totalBudget: number;
  totalSpent: number;
  totalCommitted: number;
  leftToSpend: number;
  toAllocate: number;
  savingsGoal: number | null;
  fixedPayments: { count: number; total: number; items: Array<{ name: string; date: string; category: string | null; base: number }> };
}
interface YearView {
  year: number;
  baseCurrency: string;
  months: Array<{ month: string; income: number; spent: number; saved: number }>;
  categories: Array<{ id: number; name: string; icon: string | null; monthly: number[]; total: number }>;
  totals: { income: number; spent: number; saved: number; savingsRate: number };
}
interface Txn {
  id: number;
  type: "expense" | "income";
  date: string;
  original_amount: number;
  original_currency: string;
  name: string | null;
  base: number | null;
  baseCurrency: string;
  recurring_id: number | null;
}
interface NWAccount {
  id: number;
  name: string;
  subtype: string | null;
  type: "asset" | "debt";
  currency: string;
  original: number;
  base: number | null;
  asOf: string;
}
interface NWGroup {
  bucket: string;
  total: number;
  accounts: NWAccount[];
}
interface NetworthView {
  month: string;
  baseCurrency: string;
  total: number;
  groups: NWGroup[];
  series: Array<{ month: string; net: number; buckets: Record<string, number> }>;
}
interface Recurring {
  id: number;
  name: string;
  type: "expense" | "income";
  frequency: string;
  original_amount: number;
  original_currency: string;
  base: number | null;
  start_date: string;
  end_date: string | null;
  category_id: number | null;
  category_name: string | null;
  category_icon: string | null;
  account_name: string | null;
}

// Toggleable recurring-table columns. Name is always shown. The visible set is
// persisted per-household in finance_settings (key recurring_columns), so it syncs
// across devices.
const RECUR_COLS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "type", label: "Type" },
  { key: "category", label: "Category" },
  { key: "amount", label: "Amount" },
  { key: "frequency", label: "Frequency" },
  { key: "next", label: "Next due" },
  { key: "account", label: "Account" },
  { key: "end", label: "End" },
];
const DEFAULT_RECUR_COLS = ["type", "amount", "frequency", "next", "category"];

function ymNow(): string {
  return new Date().toISOString().slice(0, 7);
}
function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
// "2026-05" → "May 2026" (short month, full year — avoids the "26 = day" read).
function fmtYM(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
}

@customElement("finance-section")
export class FinanceSection extends TailwindElement {
  @state() private tab: Tab = "budget";
  @state() private month = ymNow();
  @state() private loading = true;
  @state() private loadError = false;
  private loadRevision = 0;
  @state() private base = "EUR";

  @state() private budget: BudgetView | null = null;
  @state() private expandedCat: number | null = null;
  @state() private catTxns: Txn[] = [];
  @state() private newCat = "";
  @state() private newCatIcon = "";
  @state() private emojiPickerFor: "new" | number | null = null;
  @state() private showHidden = false;
  // Day-of-month the quick-add logs against (month/year come from the active
  // view). Defaults to today in the current month, the 1st in other months.
  @state() private logDay = new Date().getDate();

  @state() private networth: NetworthView | null = null;
  @state() private recurring: Recurring[] = [];
  @state() private recurringLoaded = false;
  private recurringIncome: number | null = null;
  @state() private year: YearView | null = null;
  @state() private yearN = new Date().getUTCFullYear();
  @state() private expandedYearMonth: string | null = null;
  @state() private yearMonthTxns: Txn[] = [];

  @state() private editingSavings = false;
  @state() private editingGoals = false;
  @state() private editingTxnId: number | null = null;
  @state() private savingTxn = false;
  @state() private saveError = "";
  @state() private savingAccount = false;
  @state() private confirmDelete: { path: string; title: string; detail: string } | null = null;

  // income panel (opened from the header Income figure)
  @state() private showIncome = false;
  @state() private incomeTxns: Txn[] = [];

  // inline-form toggles (replacing prompt() popups)
  @state() private showAccountAdd = false;
  @state() private editingBalanceId: number | null = null;
  @state() private showRecurringAdd = false;
  @state() private editingRecurId: number | null = null;
  @state() private cancelingRecurId: number | null = null;
  @state() private recurringColumns: string[] = [...DEFAULT_RECUR_COLS];
  @state() private currencies: string[] = ["EUR"];
  @state() private supportedCurrencies: string[] = [];
  @state() private lastCurrency = "EUR";
  @state() private showSettings = false;
  @state() private demoMode = false;
  @state() private cards: CardPrefs = { savingsGoal: true, fixedPayments: true, expenseDonut: true };
  // Prepay recurring: treat the month's recurring expenses as already paid (in
  // spent/actual from day one) rather than landing when they hit the bank.
  @state() private recurringAsPaid = false;
  @state() private showEnded = false;

  // Budget card layout. null → derive the default; otherwise the saved order.
  @state() private budgetLayout: LayoutItem[] | null = null;
  @state() private dragCardId: CardId | null = null;
  @state() private dropTarget: { id: CardId; mode: DropMode } | null = null;

  // The finance-keeper's chat ops return {action:"refresh"}; chat-composer
  // re-broadcasts these as an "ops-event" on document. Refresh the open panel
  // so a chat-logged transaction shows immediately (no manual reload).
  private _onOps = (e: Event): void => {
    const action = (e as CustomEvent<{ action?: string }>).detail?.action;
    if (action === "refresh") void this.refresh();
  };

  // A currency-select picked a currency: remember it as last-used, and if it's
  // a supported currency not in the saved list yet, add it (auto-save).
  private _onCurrencyPick = (e: Event): void => {
    const code = (e as CustomEvent<string>).detail;
    if (!code) return;
    this.lastCurrency = code;
    if (!this.currencies.includes(code) && this.supportedCurrencies.includes(code)) {
      void this.saveCurrencies([...this.currencies, code]);
    }
  };

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadSettings();
    void this.refresh();
    document.addEventListener("ops-event", this._onOps);
    this.addEventListener("currency-pick", this._onCurrencyPick);
  }

  // Currency settings (saved list, last-used, base, supported set) — needed on
  // every tab (the quick-add lives on Budget), so loaded once up front.
  private async loadSettings(): Promise<void> {
    try {
      const r = await fetch("/api/finance/settings");
      if (!r.ok) return;
      const s = (await r.json()) as { baseCurrency?: string; currencies?: string[]; lastCurrency?: string; supportedCurrencies?: string[]; recurringColumns?: string[] | null; cards?: Partial<CardPrefs>; recurringAsPaid?: boolean; budgetLayout?: LayoutItem[] | null };
      if (Array.isArray(s.currencies) && s.currencies.length) this.currencies = s.currencies;
      if (Array.isArray(s.supportedCurrencies)) this.supportedCurrencies = s.supportedCurrencies;
      if (s.lastCurrency) this.lastCurrency = s.lastCurrency;
      if (s.baseCurrency) this.base = s.baseCurrency;
      if (s.recurringColumns && s.recurringColumns.length) this.recurringColumns = s.recurringColumns;
      if (s.cards) this.cards = { ...this.cards, ...s.cards };
      if (typeof s.recurringAsPaid === "boolean") this.recurringAsPaid = s.recurringAsPaid;
      if (Array.isArray(s.budgetLayout) && s.budgetLayout.length) this.budgetLayout = s.budgetLayout;
    } catch {
      /* ignore */
    }
  }

  private renderCurrencySelect(selected: string) {
    const pool = this.supportedCurrencies.length ? this.supportedCurrencies : this.currencies;
    return html`<currency-select name="currency" .value=${selected} .saved=${this.currencies}
      .options=${pool.includes(selected) ? pool : [selected, ...pool]}></currency-select>`;
  }

  private async changeBaseCurrency(cur: string): Promise<void> {
    await this.post("/base-currency", { currency: cur });
    await this.loadSettings();
    await this.refresh();
  }
  private async saveCurrencies(list: string[]): Promise<void> {
    await this.post("/currencies", { currencies: list });
    await this.loadSettings();
  }
  private addCurrency(cur: string): void {
    if (!cur || this.currencies.includes(cur)) return;
    void this.saveCurrencies([...this.currencies, cur]);
  }
  private removeCurrency(cur: string): void {
    if (cur === this.base) return; // base must stay
    void this.saveCurrencies(this.currencies.filter((c) => c !== cur));
  }

  private toggleCard(key: keyof CardPrefs): void {
    this.cards = { ...this.cards, [key]: !this.cards[key] };
    void this.post("/cards", { cards: { [key]: this.cards[key] } });
  }

  private toggleRecurringAsPaid(): void {
    this.recurringAsPaid = !this.recurringAsPaid;
    void (async () => {
      await this.post("/recurring-as-paid", { value: this.recurringAsPaid });
      await this.refresh(); // server recomputes spent/committed → repaint budget
    })();
  }

  private renderSettings() {
    const addable = this.supportedCurrencies.filter((c) => !this.currencies.includes(c));
    const settings: [keyof CardPrefs, string][] = [
      ["savingsGoal", "Savings goal"], ["fixedPayments", "Fixed payments"], ["expenseDonut", "Expense breakdown"],
    ];
    return html`
      <section class="mana-card fin-settings" id="finance-settings">
        <div class="fin-card-header">
          <h2>Finance settings</h2>
          <button type="button" class="fin-icon-btn" aria-label="Close Finance settings"
            @click=${() => { this.showSettings = false; }}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>
        </div>
        <div class="fin-settings-grid">
          <label for="finance-base">Base currency</label>
          <select id="finance-base" class="fin-field"
            @change=${(e: Event) => void this.changeBaseCurrency((e.target as HTMLSelectElement).value)}>
            ${(this.supportedCurrencies.length ? this.supportedCurrencies : this.currencies).map((c) => html`<option value=${c} ?selected=${c === this.base}>${c}</option>`)}
          </select>
          <span>My currencies</span>
          <div class="fin-currencies">
            ${this.currencies.map(c => html`<span>
              ${c}
              ${c !== this.base ? html`<button type="button" class="fin-icon-btn" aria-label=${`Remove ${c}`}
                @click=${() => this.removeCurrency(c)}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>` : nothing}
            </span>`)}
            ${addable.length ? html`<select class="fin-field" aria-label="Add currency"
              @change=${(e: Event) => { const select = e.target as HTMLSelectElement; if (select.value) this.addCurrency(select.value); select.value = ""; }}>
              <option value="">Add currency</option>
              ${addable.map(c => html`<option value=${c}>${c}</option>`)}
            </select>` : nothing}
          </div>
          <h3>Budget</h3>
          <span>Expense categories</span>
          <button type="button" class="fin-text-btn justify-self-start" aria-label="Edit categories"
            @click=${() => {
              this.showSettings = false;
              this.setTab("budget");
              if (!this.editingGoals) this.toggleEditGoals();
            }}>Edit</button>
          ${settings.map(([key, label]) => html`<span>${label}</span>
            <sc-toggle .label=${label} .checked=${this.cards[key]} @sc-change=${() => this.toggleCard(key)}></sc-toggle>`)}
          <span class="fin-settings-info">Count recurring payments as spent
            <button type="button" class="fin-icon-btn" aria-label="About counting recurring payments as spent"
              popovertarget="finance-recurring-help"><sc-icon name="lucide-info" aria-hidden="true"></sc-icon></button>
            <span id="finance-recurring-help" popover="auto" class="fin-info-popover">Include this month’s recurring expenses in Spent from day one. Otherwise, they appear as due until paid.</span>
          </span>
          <sc-toggle label="Count recurring payments as spent" .checked=${this.recurringAsPaid} @sc-change=${() => this.toggleRecurringAsPaid()}></sc-toggle>
          <h3>Recurring</h3>
          <span>Table columns</span>
          <div class="fin-column-choices" role="group" aria-label="Recurring table columns">
            ${RECUR_COLS.map(c => {
              const on = this.recurringColumns.includes(c.key);
              return html`<button type="button" class="fin-text-btn" aria-pressed=${on} @click=${() => this.toggleColumn(c.key)}>
                <sc-icon name="lucide-${on ? "check" : "plus"}" aria-hidden="true"></sc-icon>${c.label}</button>`;
            })}
          </div>
        </div>
      </section>`;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("ops-event", this._onOps);
    this.removeEventListener("currency-pick", this._onCurrencyPick);
  }

  // ── data ──
  // Keep the shared view-context in sync with whatever's on screen, so the
  // finance-keeper agent sees exactly what the user is looking at. Runs after
  // any state change that alters the visible sub-view (tab, month, year,
  // expanded category, income panel).
  protected override updated(changed: PropertyValues): void {
    const keys = ["tab", "month", "yearN", "expandedCat", "showIncome", "budget"];
    if (keys.some((k) => changed.has(k))) this.publishView();
  }

  private publishView(): void {
    const tabLabel: Record<Tab, string> = { budget: "Budget", recurring: "Recurring", networth: "Net worth", year: "Year" };
    let detail: string;
    if (this.tab === "budget") {
      detail = `${fmtYM(this.month)}`;
      if (this.showIncome) detail += ", income panel open";
      if (this.expandedCat != null) {
        const c = this.budget?.categories.find((x) => x.id === this.expandedCat);
        detail += `, expanded category "${c?.name ?? this.expandedCat}" (this month's transactions listed)`;
      }
    } else if (this.tab === "year") {
      detail = `${this.yearN} · spending-by-category chart + monthly income/spent/saved table`;
    } else if (this.tab === "networth") {
      detail = `${fmtYM(this.month)} · accounts grouped by bucket + net-worth trend`;
    } else {
      detail = "recurring income/expenses table";
    }
    manaStore.getState().setViewContext({ tool: "finance", summary: `Finance · ${tabLabel[this.tab]} tab · ${detail}` });
  }

  private async refresh(): Promise<void> {
    const revision = ++this.loadRevision;
    const { tab, month, yearN } = this;
    const current = () => revision === this.loadRevision;
    const read = async <T,>(path: string): Promise<T> => {
      const response = await fetch(`/api/finance${path}`);
      if (!response.ok) throw new Error("Finance request failed");
      return response.json() as Promise<T>;
    };
    this.loading = true;
    this.loadError = false;
    try {
      if (tab === "budget") {
        const budget = await read<BudgetView>(`/budget?month=${month}`);
        if (!current()) return;
        this.budget = budget;
        this.base = budget.baseCurrency;
        await Promise.all([
          this.expandedCat == null ? undefined : this.loadCatTxns(this.expandedCat),
          this.showIncome ? this.loadIncomeTxns() : undefined,
        ]);
      } else if (tab === "networth") {
        const networth = await read<NetworthView>(`/networth?month=${month}`);
        if (!current()) return;
        this.networth = networth;
        this.base = networth.baseCurrency;
      } else if (tab === "recurring") {
        const [recurring, settings, budget] = await Promise.all([
          read<{ items: Recurring[] }>("/recurring"),
          read<{ recurringColumns: string[] | null }>("/settings").catch(() => null),
          read<BudgetView>(`/budget?month=${ymNow()}`).catch(() => null),
        ]);
        if (!current()) return;
        this.recurring = recurring.items;
        this.recurringLoaded = true;
        if (settings?.recurringColumns?.length) this.recurringColumns = settings.recurringColumns;
        this.recurringIncome = budget ? budget.income.actual + (budget.income.committed ?? 0) : null;
        if (budget) this.base = budget.baseCurrency;
      } else {
        const year = await read<YearView>(`/year?year=${yearN}`);
        if (!current()) return;
        this.year = year;
        this.base = year.baseCurrency;
      }
    } catch {
      if (current()) this.loadError = true;
    } finally {
      if (current()) this.loading = false;
    }
  }

  private async loadCatTxns(categoryId: number): Promise<void> {
    const month = this.month;
    try {
      const r = await fetch(`/api/finance/transactions?month=${month}&categoryId=${categoryId}`);
      if (!r.ok) return;
      const { items } = await r.json() as { items: Txn[] };
      if (this.month === month && this.expandedCat === categoryId) this.catTxns = items;
    } catch { /* Keep the last loaded list for this category. */ }
  }

  private async loadIncomeTxns(): Promise<void> {
    const month = this.month;
    try {
      const r = await fetch(`/api/finance/transactions?month=${month}&type=income`);
      if (!r.ok) return;
      const { items } = await r.json() as { items: Txn[] };
      if (this.month === month && this.showIncome) this.incomeTxns = items;
    } catch { /* Keep the last loaded list for this month. */ }
  }

  private async toggleIncome(): Promise<void> {
    this.showIncome = !this.showIncome;
    if (this.showIncome) {
      this.incomeTxns = [];
      await this.loadIncomeTxns();
    }
  }

  private async post(path: string, body: Record<string, unknown>): Promise<void> {
    await fetch(`/api/finance${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  private async del(path: string): Promise<void> {
    await fetch(`/api/finance${path}`, { method: "DELETE" });
  }

  private async patch(path: string, body: Record<string, unknown>): Promise<void> {
    await fetch(`/api/finance${path}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  // ── helpers ──
  private fmt(n: number, cur = this.base, fractionDigits = 0): string {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: cur, currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: fractionDigits }).format(n);
    } catch {
      return `${Math.round(n)} ${cur}`;
    }
  }

  // Short money for axis ticks / dense labels: €1.2k, €450.
  private fmtShort(n: number): string {
    const abs = Math.abs(n);
    const sym = abs >= 1000 ? `${(n / 1000).toFixed(abs >= 10000 ? 0 : 1)}k` : String(Math.round(n));
    return `${this.base === "EUR" ? "€" : ""}${sym}`;
  }

  // Small ⓘ beside a label: the note shows on hover (title) and on tap (popover).
  private infoTip(id: string, text: string) {
    return html`<button type="button" class="fin-info-btn" title=${text} aria-label=${text} popovertarget=${id}>
        <sc-icon name="lucide-info" aria-hidden="true"></sc-icon></button>
      <span id=${id} popover="auto" class="fin-info-popover">${text}</span>`;
  }

  private stat(label: string, val: number, info = "") {
    return html`<div class="fin-stat">
      <span>${label}${info ? this.infoTip(`fin-info-${label.replace(/\W+/g, "-").toLowerCase()}`, info) : nothing}</span>
      <strong class="tabular-nums">${this.fmt(val, this.base, 2)}</strong>
    </div>`;
  }

  // Summary card: period picker, the two stats, then the headline figure, in
  // four equal columns (phone: picker on its own row, then three columns).
  // Hide-amounts and settings live in the summary card's top-right corner.
  private renderUtilities() {
    return html`<div class="fin-utilities">
      <button type="button" class="fin-icon-btn" aria-label="Hide amounts" aria-pressed=${this.demoMode}
        @click=${() => { this.demoMode = !this.demoMode; }}><sc-icon name="lucide-${this.demoMode ? "eye-off" : "eye"}" aria-hidden="true"></sc-icon></button>
      <button type="button" class="fin-icon-btn" aria-label="Finance settings" aria-expanded=${this.showSettings}
        @click=${() => this.toggleSettings()}><sc-icon name="lucide-settings" aria-hidden="true"></sc-icon></button>
    </div>`;
  }

  private summary(label: string, value: number, details: unknown = nothing, info = "") {
    return html`<section class="fin-summary" aria-label=${label}>
      ${this.renderUtilities()}
      ${this.renderPeriod()}
      ${details}
      <div class="fin-headline">
        <span>${label}${info ? this.infoTip("fin-info-headline", info) : nothing}</span>
        <strong class="tabular-nums ${value < 0 ? "fin-negative" : ""}">${this.fmt(value, this.base, 2)}</strong>
      </div>
    </section>`;
  }

  // Month (or year) picker. Recurring has no history, so it shows this month.
  private renderPeriod() {
    if (this.tab === "recurring") return html`<div class="fin-period"><span class="fin-period-label">${fmtYM(ymNow())}</span></div>`;
    const isYear = this.tab === "year";
    const period = isYear ? String(this.yearN) : fmtYM(this.month);
    const unit = isYear ? "year" : "month";
    const changePeriod = (delta: number) => isYear ? this.gotoYear(delta) : this.gotoMonth(delta);
    return html`<div class="fin-period" role="group" aria-label=${`Browse by ${unit}`}>
      <button type="button" class="fin-icon-btn" aria-label=${`Previous ${unit}`} @click=${() => changePeriod(-1)}>
        <sc-icon name="lucide-chevron-left" aria-hidden="true"></sc-icon>
      </button>
      ${!isYear && this.month !== ymNow()
        ? html`<button type="button" class="fin-period-label" aria-label=${`${period}. Jump to current month`}
            @click=${() => this.toCurrentMonth()}>${period}</button>`
        : html`<span class="fin-period-label">${period}</span>`}
      <button type="button" class="fin-icon-btn" aria-label=${`Next ${unit}`} @click=${() => changePeriod(1)}>
        <sc-icon name="lucide-chevron-right" aria-hidden="true"></sc-icon>
      </button>
    </div>`;
  }

  // Emoji → self-hosted Twemoji SVG path (colorful, consistent across devices).
  // Non-emoji strings (e.g. a stray text key) return null so we render text.
  private iconUrl(icon: string): string | null {
    if (!/\p{Extended_Pictographic}/u.test(icon)) return null;
    // Twemoji filename rule: strip the FE0F variation selector unless the
    // sequence is a ZWJ (200D) emoji, then hyphen-join the code points.
    const base = /\u200D/.test(icon) ? icon : icon.replace(/\uFE0F/g, "");
    const cp = [...base].map((c) => c.codePointAt(0)!.toString(16)).join("-");
    return cp ? `/twemoji/${cp}.svg` : null;
  }

  private renderIcon(icon: string | null) {
    if (!icon) return html`<span class="text-muted text-sm">•</span>`;
    const url = this.iconUrl(icon);
    return url
      ? html`<img src=${url} alt="" class="w-5 h-5 select-none" draggable="false"
          @error=${(e: Event) => { (e.target as HTMLElement).replaceWith(Object.assign(document.createElement("span"), { className: "text-sm", textContent: icon })); }} />`
      : html`<span class="text-sm">${icon}</span>`;
  }

  private setTab(t: Tab): void {
    if (this.tab === t) return;
    this.tab = t;
    this.saveError = "";
    this.querySelector(".fin-scroll")?.scrollTo({ top: 0 });
    void this.refresh();
  }

  private toggleSettings(): void {
    this.showSettings = !this.showSettings;
    if (this.showSettings) void this.updateComplete.then(() => {
      this.querySelector(".fin-scroll")?.scrollTo({ top: 0 });
    });
  }

  private gotoMonth(delta: number): void {
    this.month = shiftMonth(this.month, delta);
    this.logDay = this.defaultLogDay();
    this.expandedCat = null;
    this.editingSavings = false;
    void this.refresh();
  }

  private toCurrentMonth(): void {
    const now = ymNow();
    if (this.month === now) return;
    this.month = now;
    this.logDay = this.defaultLogDay();
    this.expandedCat = null;
    this.editingSavings = false;
    void this.refresh();
  }

  // ── quick-add day stepper ──
  private daysInMonth(month: string): number {
    const [y, m] = month.split("-").map(Number);
    return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  }
  private defaultLogDay(): number {
    // Current month → today. Any other month → its last day, so a back-dated
    // entry lands at the top of the (date-desc) list instead of the bottom.
    return this.month === ymNow() ? new Date().getDate() : this.daysInMonth(this.month);
  }
  private stepDay(delta: number): void {
    const max = this.daysInMonth(this.month);
    this.logDay = Math.min(max, Math.max(1, this.logDay + delta));
  }
  // "Fri 5" for the active month + selected day.
  private fmtLogDay(): string {
    const [y, m] = this.month.split("-").map(Number);
    const day = Math.min(this.logDay, this.daysInMonth(this.month));
    return new Date(Date.UTC(y!, m! - 1, day)).toLocaleDateString(undefined, { weekday: "short", day: "numeric", timeZone: "UTC" });
  }
  private renderDayPicker() {
    return html`
      <div class="fin-day-picker" role="group" aria-label="Transaction date">
        <button type="button" class="fin-icon-btn" aria-label="Earlier day"
          @click=${() => this.stepDay(-1)}>‹</button>
        <span class="min-w-[3.25rem] text-center text-sm tabular-nums text-ink select-none">${this.fmtLogDay()}</span>
        <button type="button" class="fin-icon-btn" aria-label="Later day"
          @click=${() => this.stepDay(1)}>›</button>
      </div>
    `;
  }

  // ── budget actions ──
  private async toggleCat(id: number): Promise<void> {
    if (this.expandedCat === id) {
      this.expandedCat = null;
      this.catTxns = [];
      return;
    }
    this.catTxns = [];
    this.expandedCat = id;
    await this.loadCatTxns(id);
  }

  private async addCategory(): Promise<void> {
    const name = this.newCat.trim();
    if (!name) return;
    await this.post("/category", { name, icon: this.newCatIcon || null });
    this.newCat = "";
    this.newCatIcon = "";
    this.emojiPickerFor = null;
    await this.refresh();
  }

  // Emoji picker shared by the add row ("new") and edit mode (a category id).
  private pickEmoji(target: "new" | number, emoji: string): void {
    if (target === "new") {
      this.newCatIcon = emoji;
      this.emojiPickerFor = null;
      return;
    }
    void (async () => {
      await this.patch(`/category/${target}`, { icon: emoji || null });
      this.emojiPickerFor = null;
      await this.refresh();
    })();
  }

  private saveCatName(id: number, name: string): void {
    const n = name.trim();
    if (!n) return;
    void this.patch(`/category/${id}`, { name: n }); // reconciled on Done refresh
  }

  private renderEmojiPalette(target: "new" | number) {
    return html`
      <div class="px-4 py-2 border-t border-line bg-bg/40 flex flex-wrap gap-1" @click=${(e: Event) => e.stopPropagation()}>
        ${EMOJI_PALETTE.map(
          (em) => html`<button type="button" class="w-7 h-7 rounded hover:bg-hover flex items-center justify-center text-lg leading-none"
            @click=${() => this.pickEmoji(target, em)}>${em}</button>`,
        )}
        <button type="button" class="px-2 text-[11px] text-muted hover:text-ink self-center" @click=${() => this.pickEmoji(target, "")}>none</button>
      </div>
    `;
  }

  private async logTxn(categoryId: number | null, type: "expense" | "income", amount: number, currency: string, name: string, date: string): Promise<void> {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const response = await fetch("/api/finance/transaction", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type, amount, currency: currency || this.base, categoryId, name, date }),
    });
    if (!response.ok) throw new Error("Transaction save failed");
    await this.refresh();
  }

  private async setBudget(categoryId: number, amount: number): Promise<void> {
    if (!Number.isFinite(amount)) return;
    await this.post("/budget", { categoryId, amount, month: this.month });
    await this.refresh();
  }

  // Edit mode from Finance settings turns each row into editable
  // icon + name + goal (+ archive). Saves are fire-and-forget (no per-edit
  // refresh, so tabbing between fields doesn't thrash); a single refresh
  // reconciles on exit.
  private toggleEditGoals(): void {
    this.editingGoals = !this.editingGoals;
    this.emojiPickerFor = null;
    if (this.editingGoals) {
      this.expandedCat = null;
    } else {
      void this.refresh();
    }
  }

  private saveGoalInline(categoryId: number, amount: number): void {
    if (!Number.isFinite(amount) || amount < 0) return;
    void this.post("/budget", { categoryId, amount, month: this.month });
  }

  private async deleteTxn(id: number): Promise<void> {
    await this.del(`/transaction/${id}`);
    await this.refresh();
  }

  // Inline transaction edit. Clicking a (non-recurring) row's date/name/amount
  // opens an editor in place; auto-logged recurring rows stay read-only here.
  private startEditTxn(t: Txn): void {
    if (t.recurring_id != null) return;
    this.editingTxnId = t.id;
  }

  private onSaveTxn(e: Event, t: Txn): void {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const date = (form.elements.namedItem("date") as HTMLInputElement)?.value || t.date;
    const name = (form.elements.namedItem("name") as HTMLInputElement)?.value.trim() ?? "";
    const amount = Number((form.elements.namedItem("amount") as HTMLInputElement)?.value);
    const currency = ((form.elements.namedItem("currency") as HTMLInputElement)?.value || t.original_currency).toUpperCase().trim();
    if (!Number.isFinite(amount) || amount <= 0) return;
    void this.saveTxnEdit(t.id, { date, name, amount, currency });
  }

  private async saveTxnEdit(id: number, body: { date: string; name: string; amount: number; currency: string }): Promise<void> {
    await this.patch(`/transaction/${id}`, body);
    this.editingTxnId = null;
    await this.refresh();
  }

  private async archiveCategory(c: BudgetCategory): Promise<void> {
    await this.patch(`/category/${c.id}`, { active: 0 });
    this.expandedCat = null;
    await this.refresh();
  }

  private async restoreCategory(id: number): Promise<void> {
    await this.patch(`/category/${id}`, { active: 1 });
    await this.refresh();
  }

  private deleteCategoryHard(c: { id: number; name: string }): void {
    this.confirmDelete = { path: `/category/${c.id}`, title: `Delete ${c.name}?`, detail: "This permanently removes the category." };
  }

  private async removeConfirmed(): Promise<void> {
    const confirmation = this.confirmDelete;
    if (!confirmation) return;
    try {
      const response = await fetch(`/api/finance${confirmation.path}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Delete failed");
      this.confirmDelete = null;
      this.editingRecurId = null;
      await this.refresh();
    } catch {
      this.confirmDelete = null;
      this.saveError = "Couldn’t delete the item. Try again.";
    }
  }

  // quick-add form submit: reads inputs from the expanded row
  private onQuickAdd(e: Event, categoryId: number | null, type: "expense" | "income"): void {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const amount = Number((form.elements.namedItem("amount") as HTMLInputElement)?.value);
    const currency = ((form.elements.namedItem("currency") as HTMLInputElement)?.value || this.base).toUpperCase().trim();
    const name = (form.elements.namedItem("name") as HTMLInputElement)?.value.trim() || "";
    this.lastCurrency = currency; // remember for the next quick-add (server persists too)
    const day = Math.min(this.logDay, this.daysInMonth(this.month));
    const date = `${this.month}-${String(day).padStart(2, "0")}`;
    if (!Number.isFinite(amount) || amount <= 0 || this.savingTxn) return;
    this.savingTxn = true;
    this.saveError = "";
    void this.logTxn(categoryId, type, amount, currency, name, date)
      .then(() => form.reset())
      .catch(() => { this.saveError = "Couldn’t log the transaction. Try again."; })
      .finally(() => { this.savingTxn = false; });
  }

  // ── renders ──
  private renderBar(pct: number) {
    return html`
      <div class="h-1.5 w-full rounded-full bg-line overflow-hidden">
        <div class="h-full rounded-full bg-accent-auto" style="width:${Math.min(100, pct)}%"></div>
      </div>
    `;
  }

  private renderQuickAdd(categoryId: number | null, type: "expense" | "income") {
    return html`
      <form class="fin-quick-add" @submit=${(e: Event) => this.onQuickAdd(e, categoryId, type)}>
        <div>
          <label>Amount<input name="amount" type="number" min="0.01" step="any" inputmode="decimal" required class="fin-field" /></label>
          ${this.renderCurrencySelect(this.lastCurrency)}
          ${this.renderDayPicker()}
        </div>
        <div>
          <label>Description<input name="name" type="text" class="fin-field" /></label>
          <button type="submit" class="fin-primary" ?disabled=${this.savingTxn}>Log ${type}</button>
        </div>
      </form>
    `;
  }

  // A single transaction line. Auto-logged recurring entries (recurring_id set)
  // are special: shown italic/muted with a ↻ marker and NOT deletable here —
  // they're managed (cancelled/edited) from the Recurring tab.
  private renderTxnRow(t: Txn) {
    const rec = t.recurring_id != null;
    if (this.editingTxnId === t.id) {
      return html`
        <li class="py-1">
          <form class="flex flex-wrap items-center gap-1.5 text-sm" @submit=${(e: Event) => this.onSaveTxn(e, t)}>
            <mana-date-picker name="date" label="Date" .value=${t.date}
              field-class="px-1.5 py-1 text-xs bg-surface border border-line rounded"></mana-date-picker>
            <input name="name" type="text" .value=${t.name ?? ""} placeholder="what for…"
              class="flex-1 min-w-[5rem] px-2 py-1 bg-surface border border-line rounded focus:outline-none focus:border-ink" />
            <input name="amount" type="number" step="0.01" inputmode="decimal" .value=${String(t.original_amount)}
              class="w-20 px-2 py-1 text-right bg-surface border border-line rounded focus:outline-none focus:border-ink" />
            ${this.renderCurrencySelect(t.original_currency)}
            <button type="submit" class="px-2 py-1 text-xs rounded border border-ink text-ink hover:bg-hover">Save</button>
            <button type="button" class="sm:hidden px-2 py-1 text-xs text-muted hover:text-red-500" @click=${() => { this.editingTxnId = null; void this.deleteTxn(t.id); }}>Delete</button>
            <button type="button" class="px-2 py-1 text-xs text-muted hover:text-ink" @click=${() => { this.editingTxnId = null; }}>Cancel</button>
          </form>
        </li>
      `;
    }
    return html`
      <li class="group flex items-center gap-2 py-1 text-sm ${rec ? "italic" : ""}">
        <span class="text-muted text-xs w-16 shrink-0 ${rec ? "" : "cursor-pointer"}" @click=${() => this.startEditTxn(t)}>${t.date.slice(5)}</span>
        <span class="flex-1 min-w-0 truncate ${rec ? "text-muted" : "text-ink cursor-pointer hover:underline decoration-dotted underline-offset-2"}"
          @click=${() => this.startEditTxn(t)} title=${rec ? "" : "Edit"}>
          ${rec ? html`<span class="not-italic" title="Recurring — manage in the Recurring tab">↻ </span>` : nothing}${t.name || (t.type === "income" ? "income" : "—")}
        </span>
        <span class="shrink-0 tabular-nums ${rec ? "" : "cursor-pointer"} ${t.type === "income" ? "text-green-600" : rec ? "text-muted" : "text-ink"}"
          @click=${() => this.startEditTxn(t)}>
          ${t.base != null ? this.fmt(t.base, this.base, 2) : this.fmt(t.original_amount, t.original_currency, 2)}
        </span>
        ${t.original_currency !== t.baseCurrency
          ? html`<span class="text-[10px] text-muted shrink-0">${t.original_amount} ${t.original_currency}</span>`
          : nothing}
        ${rec
          ? html`<span class="w-3 shrink-0"></span>`
          : html`<button type="button" class="text-[10px] text-muted hover:text-red-500 opacity-0 group-hover:opacity-100 shrink-0"
              @click=${() => void this.deleteTxn(t.id)} title="Delete">×</button>`}
      </li>
    `;
  }

  private renderCatTxns() {
    if (!this.catTxns.length) return html`<p class="px-3 py-2 text-xs text-muted">No transactions this month.</p>`;
    return html`
      <ul class="px-3 pb-1">
        ${this.catTxns.map((t) => this.renderTxnRow(t))}
      </ul>
    `;
  }

  // Renders one budget category row. `hidden` rows live in the collapsed Hidden
  // section: same columns and edit affordances (icon/name/goal) as visible ones
  // — hiding is a visibility flag, not a different kind of category — but their
  // last column carries Unhide/Delete instead of the spend bar, and they don't
  // expand-to-log (you log into a category by unhiding it first).
  private renderCategory(c: BudgetCategory, hidden = false) {
    const editing = this.editingGoals;
    const open = this.expandedCat === c.id && !editing && !hidden;
    const committed = c.committed ?? 0;
    const total = c.spent + committed;
    const over = c.budget > 0 && total > c.budget;
    const hasProgress = c.budget > 0 && total > 0;
    // The bar shows twice: in its own middle column on a wide card, under the
    // name on a narrow one. CSS shows one of the two.
    const bar = hasProgress ? html`<span class="fin-category-progress" aria-hidden="true">
          <span class=${over ? "fin-over" : ""} style="width:${Math.min(100, 100 * total / c.budget)}%"></span>
        </span>` : nothing;
    const identity = html`
      ${this.renderIcon(c.icon)}
      <span class="fin-category-name">${c.name}${bar}</span>`;
    return html`
      <li class="fin-row-item" data-category=${c.id}>
        <div class="fin-category-row ${open ? "fin-row-open" : ""}">
          ${editing ? html`<div class="fin-category-identity">
            <button type="button" class="fin-icon-btn" aria-label=${`Change icon for ${c.name}`}
              @click=${(e: Event) => { e.stopPropagation(); this.emojiPickerFor = this.emojiPickerFor === c.id ? null : c.id; }}>${this.renderIcon(c.icon)}</button>
            <input class="fin-field" type="text" aria-label=${`Name of ${c.name}`} .value=${c.name}
              @change=${(e: Event) => this.saveCatName(c.id, (e.target as HTMLInputElement).value)} />
          </div>` : hidden ? html`<div class="fin-category-identity">${identity}</div>`
            : html`<button type="button" class="fin-category-identity fin-category-trigger" aria-expanded=${open}
                @click=${() => void this.toggleCat(c.id)}>${identity}</button>`}
          <div class="fin-category-bar">${editing || hidden ? nothing : bar}</div>
          <div class="fin-category-actual">
            ${c.spent || committed ? html`<strong class="tabular-nums ${over ? "fin-negative" : ""}">${this.fmt(c.spent, this.base, 2)}</strong>` : nothing}
            ${committed > 0 ? html`<small class="tabular-nums">${this.fmt(committed, this.base, 2)} due</small>` : nothing}
          </div>
          ${editing ? html`<input class="fin-field fin-goal-field tabular-nums" type="number" min="0" step="any" inputmode="decimal"
            aria-label=${`Budget goal for ${c.name}`} .value=${c.budget > 0 ? String(c.budget) : ""}
            @change=${(e: Event) => this.saveGoalInline(c.id, Number((e.target as HTMLInputElement).value))} />`
            : html`<span class="fin-category-goal tabular-nums">${c.budget > 0 ? this.fmt(c.budget) : nothing}</span>`}
          ${hidden ? html`<div class="fin-category-actions">
            <button type="button" class="fin-text-btn" @click=${() => void this.restoreCategory(c.id)}>Unhide</button>
            <button type="button" class="fin-text-btn fin-negative" @click=${() => void this.deleteCategoryHard(c)}>Delete</button>
          </div>` : editing ? html`<div class="fin-category-actions">
            <button type="button" class="fin-text-btn" @click=${() => void this.archiveCategory(c)}>Hide</button>
          </div>` : nothing}
        </div>
        ${editing && this.emojiPickerFor === c.id ? this.renderEmojiPalette(c.id) : nothing}
        ${open ? html`<div class="fin-category-detail">
          ${this.renderQuickAdd(c.id, "expense")}
          ${this.renderCatTxns()}
        </div>` : nothing}
      </li>
    `;
  }

  private renderIncomePanel() {
    const committedIncome = this.budget?.income.committedItems ?? [];
    const loggedTotal = this.incomeTxns.reduce((s, t) => s + (t.base ?? 0), 0);
    const committedTotal = committedIncome.reduce((s, i) => s + i.base, 0);
    const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return html`
      <div class="mana-card overflow-hidden">
        <div class="flex items-center justify-between px-4 py-2 border-b border-line bg-bg/40">
          <span class="text-[10px] text-muted">Income · ${fmtYM(this.month)}</span>
          <span class="text-sm font-semibold tabular-nums text-emerald-600">${this.fmt(loggedTotal + committedTotal)}</span>
        </div>
        ${this.incomeTxns.length || committedIncome.length
          ? html`<ul class="px-3 py-1">
              ${this.incomeTxns.map((t) => this.renderTxnRow(t))}
              ${committedIncome.map((i) => html`
                <li class="flex items-center gap-2 py-1 text-sm italic text-muted" title="Expected recurring income">
                  <span class="text-xs w-16 shrink-0">${fmtDay(i.date)}</span>
                  <span class="flex-1 min-w-0 truncate"><span class="not-italic">↻ </span>${i.name}</span>
                  <span class="shrink-0 tabular-nums text-emerald-600/70">${this.fmt(i.base)}</span>
                  <span class="text-[10px] shrink-0">expected</span>
                </li>`)}
            </ul>`
          : html`<p class="px-4 py-2 text-xs text-muted">No income logged this month.</p>`}
        <div class="border-t border-line">${this.renderQuickAdd(null, "income")}</div>
      </div>
    `;
  }

  // ── budget card layout (desktop drag-and-drop) ──
  // Cards actually on screen right now (respecting visibility toggles + whether
  // the donut has data). Canonical order is the fallback for unsaved cards.
  private presentCards(b: BudgetView): CardId[] {
    const hasDonut = this.cards.expenseDonut && b.categories.some((c) => c.spent > 0);
    return CARD_ORDER.filter((id) =>
      id === "expenses" ? true
      : id === "savings" ? this.cards.savingsGoal
      : id === "fixed" ? this.cards.fixedPayments && b.fixedPayments.count > 0
      : hasDonut,
    );
  }

  // Reconcile the saved order against what's present: keep saved order for
  // present cards, drop absent ones, append any newly-present card.
  private effectiveLayout(b: BudgetView): LayoutItem[] {
    const present = this.presentCards(b);
    const presentSet = new Set(present);
    const out = (this.budgetLayout ?? []).filter((it) => presentSet.has(it.id)).map((it) => ({ id: it.id, span: 1 as const }));
    const seen = new Set(out.map((it) => it.id));
    for (const id of present) if (!seen.has(id)) out.push({ id, span: 1 });
    return out;
  }

  private async saveBudgetLayout(layout: LayoutItem[]): Promise<void> {
    this.budgetLayout = layout;
    await this.post("/budget-layout", { layout });
  }

  private onCardDragStart(e: DragEvent, id: CardId): void {
    this.dragCardId = id;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", id);
      // Drag the whole card as the ghost, not just the grip.
      const card = (e.currentTarget as HTMLElement).closest("[data-card]");
      if (card) e.dataTransfer.setDragImage(card as Element, 24, 16);
    }
  }

  private onCardDragEnd = (): void => {
    this.dragCardId = null;
    this.dropTarget = null;
  };

  // Top half → drop before the card, bottom half → after it.
  private dropModeFor(e: DragEvent, el: HTMLElement): DropMode {
    const r = el.getBoundingClientRect();
    return (e.clientY - r.top) / r.height < 0.5 ? "stack-before" : "stack-after";
  }

  private onCardDragOver(e: DragEvent, id: CardId): void {
    if (!this.dragCardId || id === this.dragCardId || id === "expenses") return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const mode = this.dropModeFor(e, e.currentTarget as HTMLElement);
    if (this.dropTarget?.id !== id || this.dropTarget?.mode !== mode) this.dropTarget = { id, mode };
  }

  private onCardDrop(e: DragEvent, targetId: CardId): void {
    e.preventDefault();
    const draggedId = this.dragCardId;
    const mode = this.dropTarget?.mode;
    this.dragCardId = null;
    this.dropTarget = null;
    if (!draggedId || !mode || draggedId === targetId || !this.budget) return;
    const layout = this.effectiveLayout(this.budget);
    const dragged = layout.find((x) => x.id === draggedId);
    if (!dragged) return;
    const a = layout.filter((x) => x.id !== draggedId);
    const ti = a.findIndex((x) => x.id === targetId);
    if (ti < 0) return;
    a.splice(mode === "stack-before" ? ti : ti + 1, 0, dragged);
    void this.saveBudgetLayout(a);
  }

  private cardContent(id: CardId, b: BudgetView, incomeTotal: number) {
    return id === "expenses" ? this.renderExpensesCard(b)
      : id === "savings" ? this.renderSavingsCard(b, incomeTotal)
      : id === "fixed" ? this.renderFixedCard(b, incomeTotal)
      : this.renderExpenseDonut(b);
  }

  private renderDropIndicator(mode: DropMode) {
    const base = "pointer-events-none absolute z-20 rounded-full bg-blue-500";
    const cls = mode === "stack-before" ? `${base} -top-2 left-2 right-2 h-1` : `${base} -bottom-2 left-2 right-2 h-1`;
    return html`<div class=${cls}></div>`;
  }

  private renderCardTile(id: CardId, body: unknown, draggable: boolean, fill = false) {
    const mode = this.dropTarget?.id === id ? this.dropTarget.mode : null;
    return html`
      <div data-card=${id} class="group relative min-w-0 w-full ${fill ? "fin-fill" : ""}"
        @dragover=${(e: DragEvent) => this.onCardDragOver(e, id)}
        @drop=${(e: DragEvent) => this.onCardDrop(e, id)}>
        ${body}
        ${draggable ? html`<button type="button" draggable="true" title="Drag to rearrange"
          class="hidden @2xl:flex absolute top-1.5 right-full z-10 h-6 w-4 items-center justify-center rounded-md
                 text-sm text-muted/60 hover:text-ink hover:bg-hover cursor-grab active:cursor-grabbing
                 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
          aria-label="Drag to rearrange"
          @dragstart=${(e: DragEvent) => this.onCardDragStart(e, id)}
          @dragend=${this.onCardDragEnd} @click=${(e: Event) => e.stopPropagation()}>
          <sc-icon name="lucide-grip-vertical"></sc-icon>
        </button>` : nothing}
        ${mode ? this.renderDropIndicator(mode) : nothing}
      </div>
    `;
  }

  // Expenses fills the left column; the rest stack in a right column that
  // takes about two fifths of the width, so the donut and the fixed-payment
  // names have room. Below @2xl both collapse into one column.
  private renderCardGrid(b: BudgetView, incomeTotal: number) {
    const side = this.effectiveLayout(b).filter((it) => it.id !== "expenses");
    // The Expenses card alone sets the row height; the right column is held to
    // that height and its last card takes what's left, so both columns end on
    // the same line.
    const tile = (id: CardId, fill = false) => this.renderCardTile(id, this.cardContent(id, b, incomeTotal), id !== "expenses" && side.length > 1, fill);
    return html`
      <div class="fin-card-grid ${side.length ? "" : "fin-card-grid-solo"}">
        <div class="min-w-0 w-full">${tile("expenses")}</div>
        ${side.length ? html`<div class="fin-side-column">
          ${side.map((it, i) => tile(it.id, i === side.length - 1))}
        </div>` : nothing}
      </div>
    `;
  }

  // The Expenses card body (category list + edit + hidden section). Width is
  // owned by the tile wrapper, so this returns just the card surface.
  private renderExpensesCard(b: BudgetView) {
    const activeCats = b.categories.filter((c) => c.active === 1);
    const hiddenCats = b.categories.filter((c) => c.active === 0);
    return html`
      <section class="mana-card fin-expenses" aria-label="Expenses">
        <div class="fin-card-header">
          <h2>Expenses</h2>
          ${this.editingGoals ? html`<button type="button" class="fin-text-btn"
            @click=${() => this.toggleEditGoals()}>Done</button>` : nothing}
        </div>
        ${this.editingGoals
          ? html`
              ${this.emojiPickerFor === "new" ? this.renderEmojiPalette("new") : nothing}
              <div class="flex gap-2 px-3 py-2 border-t border-line">
                <button type="button" class="w-9 h-9 shrink-0 rounded-lg border border-line flex items-center justify-center hover:bg-hover"
                  aria-label="Pick an icon" @click=${() => { this.emojiPickerFor = this.emojiPickerFor === "new" ? null : "new"; }}>
                  ${this.newCatIcon ? this.renderIcon(this.newCatIcon) : html`<sc-icon name="lucide-image-plus" class="text-muted" aria-hidden="true"></sc-icon>`}
                </button>
                <input type="text" placeholder="Category name" aria-label="Category name" .value=${this.newCat}
                  class="flex-1 min-w-0 px-3 py-1.5 text-sm bg-bg border border-line rounded-lg focus:outline-none focus:border-ink"
                  @input=${(e: Event) => { this.newCat = (e.target as HTMLInputElement).value; }}
                  @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); void this.addCategory(); } }} />
                <button type="button" class="fin-primary"
                  @click=${() => void this.addCategory()}>Add category</button>
              </div>`
          : nothing}
        ${activeCats.length ? html`<div class="fin-category-row fin-category-head">
          <span>Category</span><span class="fin-category-bar"></span><span>Spent</span><span>Goal</span>
        </div>` : nothing}
        <ul>
          ${activeCats.length ? activeCats.map((c) => this.renderCategory(c))
            : html`<li class="fin-empty">Add a category to start logging expenses.</li>`}
        </ul>
        ${hiddenCats.length
          ? html`
              <div class="fin-hidden-section">
                <button type="button" class="px-4 py-2 text-[11px] ${this.showHidden ? "text-ink" : "text-muted"} hover:text-ink"
                  @click=${() => { this.showHidden = !this.showHidden; }}>Hidden categories (${hiddenCats.length})</button>
                ${this.showHidden
                  ? html`<ul>${hiddenCats.map((c) => this.renderCategory(c, true))}</ul>`
                  : nothing}
              </div>`
          : nothing}
      </section>
    `;
  }

  private renderBudget() {
    const b = this.budget;
    if (!b) return nothing;
    const incomeTotal = b.income.actual + (b.income.committed ?? 0);
    return html`
      ${this.summary("Left to spend", b.leftToSpend, html`<div class="fin-stats">
        <button type="button" class="fin-stat fin-income" aria-expanded=${this.showIncome} aria-label="View and log income"
          @click=${() => void this.toggleIncome()}>
          <span>Income <sc-icon name="lucide-${this.showIncome ? "chevron-up" : "chevron-down"}" aria-hidden="true"></sc-icon></span>
          <strong class="tabular-nums">${this.fmt(incomeTotal)}</strong>
        </button>
        ${this.stat("Spent", b.totalSpent)}
      </div>`)}
      ${this.showIncome ? this.renderIncomePanel() : nothing}
      ${this.renderCardGrid(b, incomeTotal)}
    `;
  }

  private onSaveSavings(e: Event): void {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    const amount = Number((f.elements.namedItem("amount") as HTMLInputElement).value);
    if (!Number.isFinite(amount) || amount < 0) return;
    void (async () => {
      await this.post("/savings-goal", { month: this.month, amount });
      this.editingSavings = false;
      await this.refresh();
    })();
  }

  // Savings Goal card — projected month-end savings vs the month's goal.
  // Always shown so a goal can be set even when none exists yet; click to edit.
  private renderSavingsCard(b: BudgetView, incomeTotal: number) {
    const goal = b.savingsGoal;
    const saved = incomeTotal - b.totalSpent - b.totalCommitted;
    const goalPct = goal && goal > 0 ? Math.round((saved / goal) * 100) : 0;
    return html`
      <div class="mana-card px-4 py-3">
        <div class="flex items-baseline justify-between">
          <h2 class="fin-card-subtitle">Savings goal</h2>
          ${goal != null && !this.editingSavings
            ? html`<span class="text-[11px] tabular-nums ${saved >= goal ? "text-emerald-600" : "text-muted"}">${goalPct}%</span>`
            : nothing}
        </div>
        ${this.editingSavings
          ? html`
              <form class="mt-1 flex items-center gap-1.5" @submit=${(e: Event) => this.onSaveSavings(e)}>
                <input name="amount" type="number" step="1" inputmode="decimal" .value=${goal != null ? String(goal) : ""} placeholder="0" autofocus
                  class="w-24 px-2 py-1 text-sm bg-bg border border-line rounded focus:outline-none focus:border-ink" />
                <span class="text-xs text-muted">${this.base}</span>
                <button type="submit" class="ml-auto text-[11px] text-ink hover:underline">Save</button>
                <button type="button" class="text-[11px] text-muted hover:text-ink" @click=${() => { this.editingSavings = false; }}>cancel</button>
              </form>`
          : html`
              <button type="button" class="mt-1 block text-left group" title="Edit savings goal" @click=${() => { this.editingSavings = true; }}>
                ${goal != null
                  ? html`<span class="text-lg font-bold tabular-nums text-ink">${this.fmt(Math.max(0, saved))}</span><span class="text-xs font-normal text-muted"> / ${this.fmt(goal)}</span> <span class="text-[10px] text-muted group-hover:text-ink">✎</span>`
                  : html`<span class="text-sm text-muted group-hover:text-ink">Set a savings goal ✎</span>`}
              </button>
              ${goal != null ? html`<div class="mt-1.5">${this.renderBar(Math.max(0, goalPct))}</div>` : nothing}`}
      </div>
    `;
  }

  // Fixed Payments card — this month's recurring expense schedule.
  private renderFixedCard(b: BudgetView, incomeTotal: number) {
    const fp = b.fixedPayments;
    const incomePct = incomeTotal > 0 ? Math.round((fp.total / incomeTotal) * 100) : 0;
    const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return html`
      <div class="mana-card px-4 py-3">
        <div class="flex items-baseline justify-between gap-2">
          <h2 class="fin-chart-title">Fixed payments</h2>
          ${incomeTotal > 0 ? html`<span class="text-xs tabular-nums text-muted">${incomePct}% of income</span>` : nothing}
        </div>
        <div class="mt-1 text-lg font-bold tabular-nums text-ink">${this.fmt(fp.total)}</div>
        ${fp.items.length
          ? html`<ul class="fin-fixed-list">
              ${fp.items.map((i) => html`<li>
                <span class="text-muted tabular-nums">${fmtDay(i.date)}</span>
                <span class="truncate text-ink">${i.name}</span>
                <span class="tabular-nums text-muted text-right">${this.fmt(i.base)}</span>
              </li>`)}
            </ul>`
          : nothing}
      </div>
    `;
  }

  private renderExpenseDonut(b: BudgetView) {
    const cats = b.categories.filter((c) => c.spent > 0).sort((a, c) => c.spent - a.spent);
    if (!cats.length) return nothing;
    const cfg: ChartConfiguration<"doughnut"> = {
      type: "doughnut",
      data: {
        labels: cats.map((c) => c.name),
        datasets: [{ data: cats.map((c) => Math.round(c.spent)), backgroundColor: cats.map((_, i) => color(i)), borderWidth: 0 }],
      },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: "62%",
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 10, boxHeight: 10, font: { size: 11 }, padding: 8 } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${this.fmt(Number(ctx.parsed))}` } },
        },
      },
    };
    return html`
      <div class="mana-card px-4 py-3 flex flex-col">
        <div class="flex items-baseline justify-between mb-1">
          <h2 class="fin-card-subtitle">Expense breakdown</h2>
          <span class="text-[11px] tabular-nums text-muted">${this.fmt(b.totalSpent)}</span>
        </div>
        <finance-chart class="relative block flex-1 min-h-[200px] @2xl:min-h-[160px]" label="Spending by category" .config=${cfg} height="fill"></finance-chart>
      </div>
    `;
  }

  // ── net worth actions (inline, no prompts) ──
  private onAddAccount(e: Event): void {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    const name = (f.elements.namedItem("name") as HTMLInputElement).value.trim();
    const currency = ((f.elements.namedItem("currency") as HTMLInputElement).value || this.base).toUpperCase().trim();
    const bucket = (f.elements.namedItem("bucket") as HTMLSelectElement).value;
    const subtype = (f.elements.namedItem("subtype") as HTMLInputElement).value.trim();
    const openingBalance = Number((f.elements.namedItem("openingBalance") as HTMLInputElement).value);
    if (!name || !currency || !Number.isFinite(openingBalance) || openingBalance <= 0 || this.savingAccount) return;
    const date = `${this.month}-${String(this.month === ymNow() ? new Date().getDate() : 1).padStart(2, "0")}`;
    const type = bucket === "Debts" ? "debt" : "asset";
    void (async () => {
      this.savingAccount = true;
      this.saveError = "";
      try {
        const response = await fetch("/api/finance/account", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, currency, type, bucket, subtype: subtype || null, openingBalance, date }),
        });
        if (!response.ok) throw new Error("Account save failed");
        this.showAccountAdd = false;
        await this.refresh();
      } catch {
        this.saveError = "Couldn’t save the account. Try again.";
      } finally {
        this.savingAccount = false;
      }
    })();
  }

  private onSetBalance(accountId: number, e: Event): void {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    const amount = Number((f.elements.namedItem("amount") as HTMLInputElement).value);
    if (!Number.isFinite(amount)) return;
    void (async () => {
      await this.post("/networth", { accountId, amount }); // saves to today
      this.editingBalanceId = null;
      await this.refresh();
    })();
  }

  private renderNwAccount(a: NWAccount) {
    const editing = this.editingBalanceId === a.id;
    return html`
      <li class="border-b border-line/60 last:border-0">
        <button type="button" class="fin-account-row" aria-expanded=${editing}
          @click=${() => { this.editingBalanceId = editing ? null : a.id; }}>
          <span class="flex-1 min-w-0 truncate">
            <span class="text-sm text-ink">${a.name}</span>
            ${a.subtype ? html`<span class="ml-1.5 text-[10px] text-muted">${a.subtype}</span>` : nothing}
          </span>
          <span class="text-sm font-semibold shrink-0 tabular-nums ${a.type === "debt" ? "text-red-500" : "text-ink"}">
            ${a.base != null ? this.fmt(a.base, this.base, 2) : this.fmt(a.original, a.currency, 2)}
          </span>
        </button>
        ${editing
          ? html`
              <form class="fin-form flex gap-2 items-center flex-wrap px-4 py-2 bg-bg/40 border-t border-line"
                @submit=${(e: Event) => this.onSetBalance(a.id, e)}>
                <span class="text-[10px] text-muted">Balance</span>
                <input name="amount" type="number" step="any" inputmode="decimal" aria-label="Balance" .value=${String(a.original)}
                  class="w-28 px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink" />
                <span class="text-xs text-muted">${a.currency}</span>
                <span class="text-[10px] text-muted">last: ${a.asOf}</span>
                <button type="submit" class="ml-auto px-2.5 py-1 text-sm rounded-lg border border-ink text-ink hover:bg-hover">Save (today)</button>
              </form>`
          : nothing}
      </li>
    `;
  }

  private renderNetworth() {
    const nw = this.networth;
    if (!nw) return html`<p class="px-4 py-3 text-xs text-muted">Loading…</p>`;
    return html`
      ${this.summary("Net worth", nw.total, html`<div class="fin-stats">
        ${this.stat("Assets", nw.groups.filter(g => g.bucket !== "Debts").reduce((sum, g) => sum + g.total, 0))}
        ${this.stat("Debts", Math.abs(nw.groups.find(g => g.bucket === "Debts")?.total ?? 0))}
      </div>`)}

      <section aria-label="Accounts">
        <div class="fin-card-header fin-section-header">
          <h2>Accounts</h2>
          <button type="button" class="fin-primary" aria-expanded=${this.showAccountAdd}
            @click=${() => { this.showAccountAdd = !this.showAccountAdd; }}>
            <sc-icon name="lucide-plus" aria-hidden="true"></sc-icon> Add account</button>
        </div>
        ${this.showAccountAdd ? html`
              <form class="fin-form flex flex-wrap gap-2 items-center px-3 py-2 rounded-xl border border-line bg-bg/40" @submit=${(e: Event) => this.onAddAccount(e)}>
                <input name="name" aria-label="Account name" placeholder="Account name" required autofocus
                  class="flex-1 min-w-[8rem] px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink" />
                ${this.renderCurrencySelect(this.lastCurrency)}
                <select name="bucket" aria-label="Account group" class="px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink">
                  <option value="Liquid Assets">Liquid Assets</option>
                  <option value="Investments">Investments</option>
                  <option value="Physical Assets">Physical Assets</option>
                  <option value="Debts">Debts</option>
                </select>
                <input name="subtype" aria-label="Account type" list="nw-subtypes" placeholder="Account type (optional)"
                  class="flex-1 min-w-[7rem] px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink" />
                <datalist id="nw-subtypes">
                  <option value="Bank Account"></option><option value="Cash"></option><option value="Crypto"></option>
                  <option value="Stocks"></option><option value="Gold Investment"></option><option value="Vehicles"></option>
                  <option value="Primary Residence"></option><option value="Silver"></option>
                </datalist>
                <input name="openingBalance" type="number" inputmode="decimal" min="0.01" step="any" required
                  aria-label="Opening balance" placeholder="Opening balance" class="fin-field fin-opening-balance" />
                <button type="submit" class="fin-primary" ?disabled=${this.savingAccount}>Add account</button>
                <button type="button" class="text-[11px] text-muted hover:text-ink" @click=${() => { this.showAccountAdd = false; }}>Cancel</button>
              </form>` : nothing}
        ${nw.groups.length ? html`<div class="fin-account-grid">
          ${nw.groups.map(g => html`<section class="mana-card">
            <div class="fin-card-header"><h3>${g.bucket}</h3>
              <strong class="tabular-nums ${g.total < 0 ? "fin-negative" : ""}">${this.fmt(g.total)}</strong>
            </div>
            <ul>${g.accounts.map(a => this.renderNwAccount(a))}</ul>
          </section>`)}
        </div>` : html`<p class="fin-empty">Add an account to track its balance.</p>`}
      </section>
      ${this.renderNetworthChart(nw)}
    `;
  }

  private renderNetworthChart(nw: NetworthView) {
    if (nw.series.length < 2) return nothing;
    const series = nw.series.slice(-24); // last 2 years — bars get cramped past that
    const buckets = ["Liquid Assets", "Investments", "Physical Assets", "Debts"];
    const bucketColor: Record<string, string> = {
      "Liquid Assets": "#6366f1", Investments: "#10b981", "Physical Assets": "#f59e0b", Debts: "#ef4444",
    };
    const cfg: ChartConfiguration = {
      type: "bar",
      data: {
        labels: series.map((s) => s.month),
        datasets: buckets.map((b) => ({
          label: b,
          data: series.map((s) => Math.round(s.buckets[b] ?? 0)),
          backgroundColor: bucketColor[b],
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { display: true, position: "bottom", labels: { boxWidth: 10, font: { size: 10 } } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${this.fmt(Number(ctx.parsed.y))}` } },
        },
        scales: {
          x: { stacked: true, ticks: { maxTicksLimit: 8, font: { size: 10 } }, grid: { display: false } },
          y: { stacked: true, ticks: { callback: (v) => this.fmtShort(Number(v)), font: { size: 10 }, maxTicksLimit: 5 }, grid: { color: "rgba(0,0,0,0.05)" } },
        },
      },
    };
    return html`
      <div class="mana-card fin-chart-card">
        <h2 class="fin-chart-title">Net worth over time</h2>
        <finance-chart label="Net worth by account group over time" .config=${cfg} height="220px"></finance-chart>
      </div>
    `;
  }

  // ── recurring actions (inline, no prompts) ──
  private onAddRecurring(e: Event): void {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    const name = (f.elements.namedItem("name") as HTMLInputElement).value.trim();
    const amount = Number((f.elements.namedItem("amount") as HTMLInputElement).value);
    const currency = ((f.elements.namedItem("currency") as HTMLInputElement).value || this.base).toUpperCase().trim();
    const type = (f.elements.namedItem("type") as HTMLSelectElement).value;
    const frequency = (f.elements.namedItem("frequency") as HTMLSelectElement).value;
    const category = (f.elements.namedItem("category") as HTMLInputElement).value.trim();
    if (!name || !Number.isFinite(amount) || amount <= 0) return;
    const body: Record<string, unknown> = { name, amount, currency, type, frequency };
    if (type === "expense" && category) body.category = category;
    void (async () => {
      await this.post("/recurring", body);
      this.showRecurringAdd = false;
      await this.refresh();
    })();
  }

  // Next occurrence date (ISO) on/after today, respecting end_date. null if past end.
  private nextDue(r: Recurring): string | null {
    const today = new Date().toISOString().slice(0, 10);
    const within = (d: string) => !r.end_date || d <= r.end_date;
    const [sy, sm, sd] = r.start_date.split("-").map(Number);
    if (!sy || !sm || !sd) return null;
    const pad = (n: number) => String(n).padStart(2, "0");
    if (r.frequency === "weekly") {
      let cur = new Date(`${r.start_date}T00:00:00Z`);
      const t = new Date(`${today}T00:00:00Z`);
      if (cur < t) {
        const steps = Math.ceil((t.getTime() - cur.getTime()) / (7 * 86400000));
        cur = new Date(cur.getTime() + steps * 7 * 86400000);
      }
      const d = cur.toISOString().slice(0, 10);
      return within(d) ? d : null;
    }
    const step = r.frequency === "yearly" ? 12 : r.frequency === "quarterly" ? 3 : 1;
    let y = sy;
    let m = sm;
    for (let i = 0; i < 2400; i++) {
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const d = `${y}-${pad(m)}-${pad(Math.min(sd, lastDay))}`;
      if (d >= today) return within(d) ? d : null;
      m += step;
      while (m > 12) { m -= 12; y += 1; }
    }
    return null;
  }

  private toggleColumn(key: string): void {
    const next = this.recurringColumns.includes(key)
      ? this.recurringColumns.filter((k) => k !== key)
      : [...this.recurringColumns, key];
    this.recurringColumns = next;
    void this.post("/recurring-columns", { columns: next });
  }

  // A subscription/recurring isn't deleted — it's cancelled by setting an end
  // date. The occurrence engine already respects end_date: a payment due on or
  // before the end still fires, anything after doesn't. So picking a date before
  // the next cycle stops it cleanly; on/after lets the next payment run, then it
  // ends. Delete stays available (in edit) only for genuine mistakes.
  private toggleEditRecur(id: number): void {
    this.editingRecurId = this.editingRecurId === id ? null : id;
    this.cancelingRecurId = null;
  }
  private startCancel(id: number): void {
    this.cancelingRecurId = this.cancelingRecurId === id ? null : id;
    this.editingRecurId = null;
  }
  private onSaveRecur(e: Event, id: number): void {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
    const type = v("type") === "income" ? "income" : "expense";
    const amount = Number(v("amount"));
    if (!v("name").trim() || !Number.isFinite(amount) || amount <= 0) return;
    const body: Record<string, unknown> = {
      name: v("name").trim(), amount, currency: (v("currency") || this.base).toUpperCase().trim(),
      type, frequency: v("frequency"), start: v("start"),
      category: type === "expense" ? v("category").trim() || null : null,
      end: v("end") || null, // empty = active (resume), a date = cancel from then
    };
    void (async () => { await this.patch(`/recurring/${id}`, body); this.editingRecurId = null; await this.refresh(); })();
  }
  private onConfirmCancel(e: Event, id: number): void {
    e.preventDefault();
    const end = ((e.target as HTMLFormElement).elements.namedItem("end") as HTMLInputElement)?.value;
    if (!end) return;
    void (async () => { await this.patch(`/recurring/${id}`, { end }); this.cancelingRecurId = null; await this.refresh(); })();
  }
  private async resumeRecur(id: number): Promise<void> {
    await this.patch(`/recurring/${id}`, { end: null });
    await this.refresh();
  }
  private deleteRecur(id: number): void {
    this.confirmDelete = { path: `/recurring/${id}`, title: "Delete recurring item?", detail: "Previously logged transactions stay in your history." };
  }

  private cancelIcon() {
    return html`<svg viewBox="0 0 16 16" class="w-3.5 h-3.5 inline-block" fill="none" stroke="currentColor" stroke-width="1.5">
      <circle cx="8" cy="8" r="6"></circle><line x1="4" y1="4" x2="12" y2="12"></line></svg>`;
  }

  private renderRecurRow(r: Recurring) {
    const income = r.type === "income";
    const today = new Date().toISOString().slice(0, 10);
    const due = this.nextDue(r);
    const fmtDue = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    const ending = !!r.end_date && r.end_date >= today; // active but scheduled to end
    const inputCls = "px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink";
    const cell = ({ key, label }: { key: string; label: string }) => {
      const values: Record<string, unknown> = {
        type: income ? "Income" : "Expense",
        category: r.category_name,
        amount: `${income ? "+" : ""}${this.fmt(r.original_amount, r.original_currency, 2)}`,
        frequency: r.frequency,
        next: due ? fmtDue(due) : "Ended",
        account: r.account_name,
        end: r.end_date ? fmtDue(r.end_date) : null,
      };
      const value = values[key];
      return html`<td role="cell" class="fin-recur-cell ${key === "amount" ? "fin-recur-amount tabular-nums" : ""}
          ${value == null ? "fin-cell-empty" : ""}">
        <span class="fin-cell-label" aria-hidden="true">${label}</span>
        <span>${value ?? nothing}</span>
      </td>`;
    };
    const colSpan = 2 + RECUR_COLS.filter((c) => this.recurringColumns.includes(c.key)).length;
    const sel = (cur: string, val: string) => (cur === val ? "selected" : "");
    return html`
      <tr role="row" class="fin-recur-row ${this.editingRecurId === r.id ? "fin-row-open" : ""}">
        <th scope="row" role="rowheader" class="fin-recur-name">
          <button type="button" class="fin-row-button" aria-expanded=${this.editingRecurId === r.id}
            @click=${() => this.toggleEditRecur(r.id)}>${r.name}</button>
          ${ending ? html`<small>Ends ${fmtDue(r.end_date!)}</small>` : nothing}
        </th>
        ${RECUR_COLS.filter(c => this.recurringColumns.includes(c.key)).map(cell)}
        <td role="cell" class="fin-recur-actions">
          <button type="button" class="fin-icon-btn" aria-label=${`Set end date for ${r.name}`}
            @click=${() => this.startCancel(r.id)}>${this.cancelIcon()}</button>
        </td>
      </tr>
      ${this.cancelingRecurId === r.id
        ? html`<tr class="fin-table-detail"><td colspan=${colSpan} class="px-3 py-2 bg-bg/40 border-b border-line" @click=${(e: Event) => e.stopPropagation()}>
            <form class="fin-form flex flex-wrap items-center gap-2" @submit=${(e: Event) => this.onConfirmCancel(e, r.id)}>
              <span class="text-[11px] text-muted">Cancel from</span>
              <mana-date-picker name="end" label="Cancel from" .value=${r.end_date || due || today} field-class=${inputCls}></mana-date-picker>
              <button type="submit" class="px-2.5 py-1 text-sm rounded border border-ink text-ink hover:bg-hover">Confirm</button>
              ${r.end_date ? html`<button type="button" class="text-[11px] text-ink/60 hover:text-ink" @click=${() => void this.resumeRecur(r.id)}>resume</button>` : nothing}
              <button type="button" class="text-[11px] text-muted hover:text-ink" @click=${() => { this.cancelingRecurId = null; }}>close</button>
              <span class="text-[11px] text-muted">A payment due on/after this date still runs, then it ends.</span>
            </form>
          </td></tr>`
        : nothing}
      ${this.editingRecurId === r.id
        ? html`<tr class="fin-table-detail"><td colspan=${colSpan} class="px-3 py-2 bg-bg/40 border-b border-line" @click=${(e: Event) => e.stopPropagation()}>
            <form class="fin-form flex flex-wrap items-center gap-2" @submit=${(e: Event) => this.onSaveRecur(e, r.id)}>
              <input name="name" aria-label="Name" .value=${r.name} class="flex-1 min-w-[7rem] ${inputCls}" />
              <input name="amount" type="number" step="any" inputmode="decimal" aria-label="Amount" .value=${String(r.original_amount)} class="w-20 ${inputCls}" />
              ${this.renderCurrencySelect(r.original_currency)}
              <select name="type" aria-label="Type" class=${inputCls}><option value="expense" ?selected=${!income}>expense</option><option value="income" ?selected=${income}>income</option></select>
              <select name="frequency" aria-label="Frequency" class=${inputCls}>
                <option value="monthly" ?selected=${sel(r.frequency, "monthly") === "selected"}>monthly</option>
                <option value="weekly" ?selected=${sel(r.frequency, "weekly") === "selected"}>weekly</option>
                <option value="quarterly" ?selected=${sel(r.frequency, "quarterly") === "selected"}>quarterly</option>
                <option value="yearly" ?selected=${sel(r.frequency, "yearly") === "selected"}>yearly</option>
              </select>
              <input name="category" aria-label="Category" placeholder="category" .value=${r.category_name || ""} class="flex-1 min-w-[6rem] ${inputCls}" />
              <label class="flex items-center gap-1 text-[10px] text-muted">start<mana-date-picker name="start" label="Start" .value=${r.start_date} field-class=${inputCls}></mana-date-picker></label>
              <label class="flex items-center gap-1 text-[10px] text-muted">cancel from<mana-date-picker name="end" clearable label="Cancel from" placeholder="never" .value=${r.end_date || ""} field-class=${inputCls}></mana-date-picker></label>
              <button type="submit" class="px-3 py-1 text-sm rounded-lg border border-ink text-ink hover:bg-hover">Save</button>
              <button type="button" class="text-[11px] text-muted hover:text-ink" @click=${() => { this.editingRecurId = null; }}>close</button>
              ${r.end_date
                ? html`<button type="button" class="ml-auto text-[11px] text-muted hover:text-red-500" @click=${() => void this.deleteRecur(r.id)}>Delete</button>`
                : html`<span class="ml-auto text-[10px] text-muted">set a cancel date to enable delete</span>`}
              <span class="basis-full text-[10px] text-muted">A payment due on/after the cancel date still runs, then it ends. Deleting keeps logged transactions.</span>
            </form>
          </td></tr>`
        : nothing}
    `;
  }

  // Per-month base-currency equivalent of a recurring item (smooths frequency).
  private monthlyEquiv(r: Recurring): number {
    const amt = r.base ?? r.original_amount;
    switch (r.frequency) {
      case "weekly": return amt * (52 / 12);
      case "quarterly": return amt / 3;
      case "yearly": return amt / 12;
      default: return amt;
    }
  }

  // Recurring summary line: monthly-equivalent OUT total across a window of
  // months, past solid / future dashed. An item contributes to a month if it's
  // active then (start ≤ month-end, end ≥ month-start or open-ended).
  private renderRecurringChart() {
    const out = this.recurring.filter((r) => r.type === "expense");
    if (!out.length) return nothing;
    const now = ymNow();
    const months: string[] = [];
    for (let i = -11; i <= 5; i++) months.push(shiftMonth(now, i));
    const nowIdx = months.indexOf(now);
    const totals = months.map((m) => {
      const monthEnd = `${m}-31`;
      const monthStart = `${m}-01`;
      let sum = 0;
      for (const r of out) {
        if (r.start_date > monthEnd) continue;
        if (r.end_date && r.end_date < monthStart) continue;
        sum += this.monthlyEquiv(r);
      }
      return Math.round(sum);
    });
    const cfg: ChartConfiguration = {
      type: "line",
      data: {
        labels: months,
        datasets: [{
          data: totals, borderColor: "#8b5cf6", backgroundColor: "rgba(139,92,246,0.10)",
          borderWidth: 2, fill: true, tension: 0.25, pointRadius: 0, pointHoverRadius: 4,
          segment: { borderDash: (ctx) => (ctx.p1DataIndex > nowIdx ? [5, 4] : undefined) },
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${this.fmt(Number(ctx.parsed.y))}/mo` } } },
        scales: {
          x: { ticks: { maxTicksLimit: 6, font: { size: 10 } }, grid: { display: false } },
          y: { ticks: { callback: (v) => this.fmtShort(Number(v)), font: { size: 10 }, maxTicksLimit: 5 }, grid: { color: "rgba(0,0,0,0.05)" }, beginAtZero: true },
        },
      },
    };
    return html`
      <div class="mana-card fin-chart-card">
        <h2 class="fin-chart-title">Recurring payments over time</h2>
        <finance-chart label="Monthly recurring payments, including future projections" .config=${cfg} height="180px"></finance-chart>
      </div>
    `;
  }

  private renderRecurringHeader() {
    const monthEnd = `${ymNow()}-31`;
    const monthStart = `${ymNow()}-01`;
    const active = this.recurring.filter((r) => r.start_date <= monthEnd && (!r.end_date || r.end_date >= monthStart));
    let outMo = 0;
    let inMo = 0;
    for (const r of active) {
      if (r.type === "income") inMo += this.monthlyEquiv(r);
      else outMo += this.monthlyEquiv(r);
    }
    // % of TOTAL monthly income (actual + expected), not just recurring income.
    const totalIncome = this.recurringIncome ?? inMo;
    const pct = totalIncome > 0 ? Math.round((outMo / totalIncome) * 100) : 0;
    return this.summary("Monthly net recurring", inMo - outMo, html`<div class="fin-stats">
      ${this.stat("Monthly income", inMo)}
      ${this.stat("Monthly payments", outMo, totalIncome > 0 ? `${pct}% of income goes to recurring payments` : "")}
    </div>`);
  }

  private renderRecurring() {
    const today = new Date().toISOString().slice(0, 10);
    const isEnded = (r: Recurring) => !!r.end_date && r.end_date < today;
    const ended = this.recurring.filter(isEnded);
    const shown = this.showEnded ? this.recurring : this.recurring.filter((r) => !isEnded(r));
    return html`
      ${this.renderRecurringHeader()}
      <section class="mana-card fin-recurring" aria-label="Recurring items">
        <div class="fin-card-header fin-card-header-end">
          <div class="fin-action-group">
            <button type="button" class="fin-primary" aria-expanded=${this.showRecurringAdd}
              @click=${() => {
                this.showRecurringAdd = !this.showRecurringAdd;
                if (this.showRecurringAdd) void this.updateComplete.then(() => this.querySelector<HTMLInputElement>(".fin-recur-add input[name=name]")?.focus());
              }}>
              <sc-icon name="lucide-plus" aria-hidden="true"></sc-icon> Add recurring</button>
          </div>
        </div>
        ${this.showRecurringAdd
          ? html`
              <form class="fin-form fin-recur-add flex flex-wrap gap-2 items-center px-3 py-2 border-t border-line bg-bg/40" @submit=${(e: Event) => this.onAddRecurring(e)}>
                <input name="name" aria-label="Name" placeholder="Name" required autofocus
                  class="flex-1 min-w-[7rem] px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink" />
                <input name="amount" type="number" min="0.01" step="any" inputmode="decimal" aria-label="Amount" placeholder="Amount" required
                  class="w-20 px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink" />
                ${this.renderCurrencySelect(this.lastCurrency)}
                <select name="type" aria-label="Type" class="px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink">
                  <option value="expense">expense</option>
                  <option value="income">income</option>
                </select>
                <select name="frequency" aria-label="Frequency" class="px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink">
                  <option value="monthly">monthly</option>
                  <option value="weekly">weekly</option>
                  <option value="quarterly">quarterly</option>
                  <option value="yearly">yearly</option>
                </select>
                <input name="category" aria-label="Category" placeholder="category (expense)"
                  class="flex-1 min-w-[6rem] px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink" />
                <button type="submit" class="fin-primary">Add item</button>
                <button type="button" class="text-[11px] text-muted hover:text-ink" @click=${() => { this.showRecurringAdd = false; }}>Cancel</button>
              </form>`
          : nothing}
        ${shown.length ? html`
          <table role="table" class="fin-table fin-recur-table" aria-label="Recurring items">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Name</th>
                ${RECUR_COLS.filter(c => this.recurringColumns.includes(c.key)).map(
                  c => html`<th scope="col" role="columnheader" class=${c.key === "amount" ? "text-right" : ""}>${c.label}</th>`)}
                <th scope="col" role="columnheader"><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody role="rowgroup">${shown.map(r => this.renderRecurRow(r))}</tbody>
          </table>` : html`<p class="fin-empty">${ended.length ? "No active recurring items." : "Add a recurring income or payment."}</p>`}
        ${ended.length ? html`<div class="fin-card-footer">
          <button type="button" class="fin-text-btn" aria-expanded=${this.showEnded}
            @click=${() => { this.showEnded = !this.showEnded; }}>${this.showEnded ? "Hide ended items" : `Show ended items (${ended.length})`}</button>
        </div>` : nothing}
      </section>
      ${this.recurring.length ? this.renderRecurringChart() : nothing}
    `;
  }

  private gotoYear(delta: number): void {
    this.yearN += delta;
    this.expandedYearMonth = null;
    void this.refresh();
  }

  private async toggleYearMonth(month: string): Promise<void> {
    if (this.expandedYearMonth === month) {
      this.expandedYearMonth = null;
      return;
    }
    this.yearMonthTxns = [];
    this.expandedYearMonth = month;
    try {
      const r = await fetch(`/api/finance/transactions?month=${month}`);
      if (r.ok) {
        const { items } = await r.json() as { items: Txn[] };
        if (this.expandedYearMonth === month) this.yearMonthTxns = items;
      }
    } catch {
      /* ignore */
    }
  }

  // Read-only income/expense breakdown for an expanded Year-table month.
  private renderYearMonthDetail() {
    const txns = this.yearMonthTxns;
    if (!txns.length) return html`<p class="text-xs text-muted">No transactions.</p>`;
    const row = (t: Txn) => {
      const rec = t.recurring_id != null;
      return html`<li class="flex items-center gap-2 py-0.5 text-xs ${rec ? "italic text-muted" : ""}">
        <span class="text-muted w-11 shrink-0 tabular-nums">${t.date.slice(5)}</span>
        <span class="flex-1 min-w-0 truncate">${rec ? "↻ " : ""}${t.name || "—"}</span>
        <span class="shrink-0 tabular-nums ${t.type === "income" ? "text-emerald-600" : "text-ink"}">${t.base != null ? this.fmt(t.base, this.base, 2) : this.fmt(t.original_amount, t.original_currency, 2)}</span>
      </li>`;
    };
    const inc = txns.filter((t) => t.type === "income");
    const exp = txns.filter((t) => t.type === "expense");
    return html`
      <div class="grid sm:grid-cols-2 gap-x-6 gap-y-2">
        ${inc.length ? html`<div><h3 class="text-xs font-medium text-muted">Income</h3><ul>${inc.map(row)}</ul></div>` : nothing}
        ${exp.length ? html`<div><h3 class="text-xs font-medium text-muted">Expenses</h3><ul>${exp.map(row)}</ul></div>` : nothing}
      </div>
    `;
  }

  private renderYear() {
    const y = this.year;
    if (!y) return html`<p class="px-4 py-3 text-xs text-muted">Loading…</p>`;
    const monthLabels = y.months.map((m) => new Date(`${m.month}-01T00:00:00`).toLocaleDateString(undefined, { month: "short" }));
    // Top 8 categories stacked; the rest lumped into "Other".
    const TOP = 8;
    const top = y.categories.slice(0, TOP);
    const rest = y.categories.slice(TOP);
    const otherMonthly = rest.length ? Array.from({ length: 12 }, (_, i) => rest.reduce((s, c) => s + (c.monthly[i] ?? 0), 0)) : null;
    const barSets = top.map((c, i) => ({
      type: "bar" as const, label: c.name, data: c.monthly.map((n) => Math.round(n)),
      backgroundColor: color(i), stack: "spend", borderWidth: 0,
    }));
    if (otherMonthly) barSets.push({ type: "bar" as const, label: "Other", data: otherMonthly.map((n) => Math.round(n)), backgroundColor: "#94a3b8", stack: "spend", borderWidth: 0 });
    const incomeSet = {
      type: "line" as const, label: "Income", data: y.months.map((m) => Math.round(m.income)),
      borderColor: "#10b981", backgroundColor: "#10b981", borderWidth: 2,
      tension: 0.3, pointRadius: 0, pointHoverRadius: 4, fill: false, stack: "income",
    };
    const cfg: ChartConfiguration = {
      type: "bar",
      data: {
        labels: monthLabels,
        datasets: [...barSets, incomeSet],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 10, boxHeight: 10, font: { size: 10 }, padding: 6 } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${this.fmt(Number(ctx.parsed.y))}` } },
        },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 } } },
          y: { stacked: true, ticks: { callback: (v) => this.fmtShort(Number(v)), font: { size: 10 }, maxTicksLimit: 6 }, grid: { color: "rgba(0,0,0,0.05)" }, beginAtZero: true },
        },
      },
    };
    const t = y.totals;
    return html`
      ${this.summary("Saved", t.saved, html`<div class="fin-stats">
        ${this.stat("Income", t.income)}
        ${this.stat("Spent", t.spent)}
      </div>`, t.income > 0 ? `Savings rate ${Math.round(t.savingsRate * 100)}% of income` : "")}

      ${y.months.some(m => m.income || m.spent) ? html`
        <section class="mana-card fin-chart-card">
          <h2 class="fin-chart-title">Spending and income</h2>
          <finance-chart label="Monthly spending and income for the selected year" .config=${cfg} height="240px"></finance-chart>
        </section>
        <section class="mana-card fin-year">
          <div class="fin-card-header"><h2>Monthly breakdown</h2></div>
          <table role="table" class="fin-table fin-year-table" aria-label="Monthly breakdown">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Month</th>
                ${["Income", "Spent", "Saved", "Rate"].map(label => html`<th scope="col" role="columnheader" class="text-right">${label}</th>`)}
              </tr>
            </thead>
            <tbody role="rowgroup">${y.months.map((m, i) => {
              if (!m.income && !m.spent) return nothing;
              const open = this.expandedYearMonth === m.month;
              return html`<tr role="row" class="fin-year-row ${open ? "fin-row-open" : ""}">
                <th scope="row" role="rowheader">
                  <button type="button" class="fin-row-button" aria-expanded=${open}
                    @click=${() => void this.toggleYearMonth(m.month)}>${monthLabels[i]}</button>
                </th>
                ${[
                  ["Income", m.income ? this.fmt(m.income) : ""],
                  ["Spent", m.spent ? this.fmt(m.spent) : ""],
                  ["Saved", this.fmt(m.saved)],
                  ["Rate", m.income > 0 ? `${Math.round(100 * m.saved / m.income)}%` : ""],
                ].map(([label, value]) => html`<td role="cell" class="fin-year-value tabular-nums ${!value ? "fin-cell-empty" : ""}
                  ${label === "Saved" && m.saved < 0 ? "fin-negative" : ""}">
                  <span class="fin-cell-label" aria-hidden="true">${label}</span><span>${value}</span>
                </td>`)}
              </tr>
              ${open ? html`<tr class="fin-table-detail"><td colspan="5" class="px-4 py-3 bg-bg/40">${this.renderYearMonthDetail()}</td></tr>` : nothing}`;
            })}</tbody>
          </table>
        </section>` : html`<p class="fin-empty">No transactions recorded for ${y.year}.</p>`}

    `;
  }

  override render() {
    const tabBtn = (tab: Tab, label: string) => html`<button type="button" class="fin-tab"
      aria-pressed=${this.tab === tab} @click=${() => this.setTab(tab)}>${label}</button>`;
    const isYear = this.tab === "year";
    const ready = this.tab === "budget" ? this.budget?.month === this.month
      : this.tab === "networth" ? this.networth?.month === this.month
      : isYear ? this.year?.year === this.yearN : this.recurringLoaded;
    return html`
      ${this.confirmDelete ? html`<sc-dialog open label=${this.confirmDelete.title}
        @sc-hide=${() => { this.confirmDelete = null; }}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") this.confirmDelete = null; }}>
        <p>${this.confirmDelete.detail}</p>
        <div slot="footer" class="fin-action-group">
          <button type="button" class="fin-text-btn" autofocus @click=${() => { this.confirmDelete = null; }}>Cancel</button>
          <button type="button" class="fin-text-btn fin-negative" @click=${() => void this.removeConfirmed()}>Delete</button>
        </div>
      </sc-dialog>` : nothing}
      <div class="fin-shell ${this.demoMode ? "finance-demo" : ""}">
        <header class="fin-toolbar">
          <div class="fin-toolbar-inner by-lights [--lead:16px] [--cap:64rem]">
            <nav class="fin-tabs" aria-label="Finance views">
              ${tabBtn("budget", "Budget")} ${tabBtn("recurring", "Recurring")}
              ${tabBtn("networth", "Net worth")} ${tabBtn("year", "Year")}
            </nav>
          </div>
        </header>
        <div class="fin-scroll">
          <div class="fin-page @container" aria-busy=${this.loading}>
            ${this.showSettings ? this.renderSettings() : nothing}
            ${this.saveError ? html`<p class="fin-error" role="alert">${this.saveError}</p>` : nothing}
            ${this.loadError ? html`<div class="fin-error" role="alert">${this.renderUtilities()}
              Couldn’t load Finance. <button type="button" class="fin-text-btn" @click=${() => void this.refresh()}>Try again</button>
            </div>` : nothing}
            ${ready
              ? this.tab === "budget" ? this.renderBudget()
                : this.tab === "networth" ? this.renderNetworth()
                : isYear ? this.renderYear() : this.renderRecurring()
              : this.loading ? html`<section class="fin-summary" aria-label="Loading">${this.renderUtilities()}${this.renderPeriod()}</section>
                  <div class="fin-skeleton" role="status" aria-label="Loading finance"></div>` : nothing}
          </div>
        </div>
      </div>
    `;
  }

}

declare global {
  interface HTMLElementTagNameMap {
    "finance-section": FinanceSection;
  }
}
