-- Finance tool schema. Additive only — runs every cockpit startup (tools.ts).
-- Private mode: every table is scoped by user_login (each resident has their
-- own ledger). The one exception is finance_fx_rates, which is a global,
-- immutable cache of historical exchange rates shared by everyone.
--
-- Currency model (see 50_Knowledge/finance-tool-spec.md, DEFINITIVE section):
-- we NEVER store a converted base amount. Every monetary row stores its
-- original_amount + original_currency + a date. The base-currency value is
-- derived on read via lib/fx.ts against finance_fx_rates. Changing the base
-- currency is then a pure recompute, no migration.

-- Categories: the substance of the zero-based budget. No manager tab; created
-- inline / by the keeper. icon is a Lucide key (keeper-assigned). active=0 is
-- archived (kept so historical transactions still resolve to a name).
CREATE TABLE IF NOT EXISTS finance_categories (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login    TEXT NOT NULL,
  name          TEXT NOT NULL,
  icon          TEXT,                                    -- Lucide icon key
  active        INTEGER NOT NULL DEFAULT 1,              -- 0 = archived
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_fin_cat_user ON finance_categories(user_login, active, display_order);

-- Accounts: first-class, each with its own native currency. A managed account
-- IS a net-worth line. type signs the net-worth sum: assets add, debts subtract.
CREATE TABLE IF NOT EXISTS finance_accounts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login    TEXT NOT NULL,
  name          TEXT NOT NULL,
  type          TEXT NOT NULL DEFAULT 'asset' CHECK (type IN ('asset','debt')),
  bucket        TEXT,                                    -- Liquid Assets, Investments, Physical Assets, Debts
  subtype       TEXT,                                    -- e.g. Bank Account, Cash, Crypto, Stocks, Vehicles
  currency      TEXT NOT NULL,                           -- native currency, e.g. 'EUR'
  archived      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_fin_acct_user ON finance_accounts(user_login, archived);

-- Transactions: income + expense unified. NO stored base amount — derive on read
-- from original_amount + original_currency at `date`. category_id is null for
-- income. account_id is which pot it hit (optional). recurring_id + period are
-- set when a recurring item auto-fires, and are unique-guarded (partial index
-- below) so a recurring transaction for a given period exists at most once.
CREATE TABLE IF NOT EXISTS finance_transactions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login        TEXT NOT NULL,
  type              TEXT NOT NULL CHECK (type IN ('expense','income')) DEFAULT 'expense',
  date              TEXT NOT NULL,                       -- ISO YYYY-MM-DD
  original_amount   REAL NOT NULL,
  original_currency TEXT NOT NULL,                       -- defaults to base at app layer
  category_id       INTEGER,                             -- null for income
  account_id        INTEGER,
  name              TEXT,
  source            TEXT,                                -- income provenance (salary, freelance)
  label             TEXT,
  notes             TEXT,
  recurring_id      INTEGER,                             -- set when auto-fired from a template
  period            TEXT,                                -- the period it covers, e.g. '2026-05'
  created_at        INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_fin_tx_user_date ON finance_transactions(user_login, date);
CREATE INDEX IF NOT EXISTS idx_fin_tx_user_cat ON finance_transactions(user_login, category_id);
-- Idempotency guard for recurring auto-log: one fired transaction per (recurring item, period).
CREATE UNIQUE INDEX IF NOT EXISTS uniq_fin_tx_recurring_period
  ON finance_transactions(user_login, recurring_id, period)
  WHERE recurring_id IS NOT NULL;

-- Budgets: zero-based monthly allocations per category. Targets are set in base
-- currency (no FX). Copy-forward-previous-month is an INSERT...SELECT.
CREATE TABLE IF NOT EXISTS finance_budgets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  month       TEXT NOT NULL,                             -- 'YYYY-MM'
  category_id INTEGER NOT NULL,
  amount      REAL NOT NULL,                             -- base currency target
  UNIQUE(user_login, month, category_id)
);

-- Net worth: per-account DAILY balance snapshots. You can save an account once
-- a month or every day; the latest snapshot on/before a month is what shows for
-- that month (and feeds the total). original_amount in the account's native
-- currency; base value + carry-forward derived on read. Upsert per (account, day).
CREATE TABLE IF NOT EXISTS finance_networth (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login        TEXT NOT NULL,
  date              TEXT NOT NULL,                       -- 'YYYY-MM-DD'
  account_id        INTEGER NOT NULL,
  original_amount   REAL NOT NULL,
  original_currency TEXT NOT NULL,
  notes             TEXT,
  created_at        INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE(user_login, account_id, date)
);
CREATE INDEX IF NOT EXISTS idx_fin_nw_user_date ON finance_networth(user_login, date);

-- Recurring: bidirectional templates that auto-log on their due date. Entered in
-- their own currency (derive-on-read like everything else). end_date null = indefinite.
CREATE TABLE IF NOT EXISTS finance_recurring (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login        TEXT NOT NULL,
  name              TEXT NOT NULL,
  type              TEXT NOT NULL CHECK (type IN ('expense','income')) DEFAULT 'expense',
  category_id       INTEGER,
  account_id        INTEGER,
  frequency         TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('weekly','monthly','quarterly','yearly')),
  original_amount   REAL NOT NULL,
  original_currency TEXT NOT NULL,
  start_date        TEXT NOT NULL,                       -- ISO YYYY-MM-DD
  end_date          TEXT,                                -- null = indefinite
  last_fired_period TEXT,                                -- bookkeeping for catch-up
  notes             TEXT,
  created_at        INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_fin_recur_user ON finance_recurring(user_login);

-- Global immutable cache of historical daily FX rates (frankfurter.app / ECB).
-- Not user-scoped: a rate on a date is the same for everyone. Fetched once per
-- (date, base, quote) and never changes.
CREATE TABLE IF NOT EXISTS finance_fx_rates (
  date   TEXT NOT NULL,                                  -- ISO YYYY-MM-DD (the rate's effective date)
  base   TEXT NOT NULL,
  quote  TEXT NOT NULL,
  rate   REAL NOT NULL,                                  -- 1 base = rate quote
  PRIMARY KEY (date, base, quote)
);

-- Per-user settings (base_currency, etc.). Key-value, scoped by user_login.
CREATE TABLE IF NOT EXISTS finance_settings (
  user_login TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT,
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (user_login, key)
);
