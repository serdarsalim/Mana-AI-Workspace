#!/usr/bin/env python3
"""One-off importer: Simplify Budget xlsx export -> Mana finance SQLite.

Reads the SB workbook directly (stdlib only — no openpyxl), maps the four tabs
(transactions, Income, Recurring, Net Worth) into the finance_* tables.

  Dry run (no writes, just a summary):
    python3 import-sb.py --xlsx <file.xlsx> --dry-run
  Real import (cockpit must be STOPPED — direct sqlite write):
    python3 import-sb.py --xlsx <file.xlsx> --db <cockpit database> --schema <schema.sql>

All amounts are EUR (single-currency SB). Dates are Excel serials -> ISO.
Categories carry an emoji -> split into name + icon. Recurring 'Type' (TRUE/FALSE)
is ignored; income vs expense comes from the category (Income 💵 -> income).
"""
import argparse, os, re, sqlite3, zipfile, sys
import xml.etree.ElementTree as ET
from datetime import date, timedelta

OWNER = os.environ.get("MANA_OWNER_LOGIN") or sys.exit("set MANA_OWNER_LOGIN to the owner login")
EMOJI = re.compile(r"[\U0001F000-\U0001FAFF☀-➿⬀-⯿←-⇿❤️‍Ⓜ㊗㊙]")

# Net-worth account cleanup (decided with the owner 2026-05-29).
ACCT_MERGE = {
    "BitStamp": "Bitstamp",
    "Bist": "BIST", "Kuveyt": "BIST", "Kuveyt Bist": "BIST", "Ziraat Bist": "BIST",
    "twtr": "Twitter stocks",
}
ACCT_DROP = {"For 2025", "2025.0", "2026.0", "Outstanding", "Bist + Gold"}

def norm_acct(name):
    name = (name or "").strip()
    if not name or name in ACCT_DROP:
        return None
    return ACCT_MERGE.get(name, name)

# ── xlsx (stdlib) ──
def _ln(t): return t.split("}")[-1]

def read_workbook(path):
    z = zipfile.ZipFile(path)
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")):
            shared.append("".join(t.text or "" for t in si.iter() if _ln(t.tag) == "t"))
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    rid2tgt = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
    name2path = {}
    for s in wb.iter():
        if _ln(s.tag) == "sheet":
            rid = [v for k, v in s.attrib.items() if k.endswith("}id")][0]
            tgt = rid2tgt[rid]
            name2path[s.attrib["name"]] = ("xl/" + tgt) if not tgt.startswith("/") else tgt[1:]
    def rows_of(name):
        root = ET.fromstring(z.read(name2path[name]))
        out = []
        for row in root.iter():
            if _ln(row.tag) != "row":
                continue
            cells = {}
            for c in row:
                if _ln(c.tag) != "c":
                    continue
                ref = c.attrib.get("r", ""); col = re.match(r"[A-Z]+", ref).group(); t = c.attrib.get("t"); v = ""
                for ch in c:
                    if _ln(ch.tag) == "v": v = ch.text or ""
                    if _ln(ch.tag) == "is": v = "".join(x.text or "" for x in ch.iter() if _ln(x.tag) == "t")
                if t == "s" and v.isdigit(): v = shared[int(v)]
                cells[col] = v
            out.append(cells)
        return out
    return {n: rows_of(n) for n in name2path}

def serial_to_iso(v):
    try:
        n = int(float(v))
    except (TypeError, ValueError):
        return None
    if n <= 0:
        return None
    return (date(1899, 12, 30) + timedelta(days=n)).isoformat()

def num(v):
    try:
        return float(str(v).replace("€", "").replace(",", "").strip())
    except (TypeError, ValueError):
        return None

def split_emoji(cat):
    cat = (cat or "").strip()
    if not cat:
        return (None, None)
    parts = cat.rsplit(" ", 1)
    if len(parts) == 2 and EMOJI.search(parts[1]):
        return (parts[0].strip(), parts[1].strip())
    return (cat, None)

def find_header(rows, *markers):
    """Return (index, {label: colletter}) for the first row containing all markers."""
    for i, r in enumerate(rows):
        vals = {(v or "").strip(): k for k, v in r.items()}
        if all(m in vals for m in markers):
            return i, vals
    return None, None

# ── build records ──
def build(wb):
    cats = {}      # name -> icon
    accts = {}     # name -> subtype
    txns, income, recurring, networth = [], [], [], []

    # transactions: A=Date B=Category C=Name D=Amount E=Label
    rows = wb["transactions"]
    hi, hdr = find_header(rows, "Date", "Category", "Amount")
    for r in rows[hi + 1:]:
        d = serial_to_iso(r.get(hdr["Date"])); amt = num(r.get(hdr["Amount"]))
        if not d or amt is None or amt <= 0:
            continue
        name, icon = split_emoji(r.get(hdr["Category"]))
        if name and name.lower() != "income" and name not in cats: cats[name] = icon
        txns.append({"type": "expense", "date": d, "amount": amt, "category": name,
                     "name": r.get(hdr["Name"], "") or None, "label": r.get(hdr["Label"], "") or None})

    # Income: Date, Amount, Name, Account, Source, Category
    rows = wb["Income"]
    hi, hdr = find_header(rows, "transactionId", "Amount", "Category")
    for r in rows[hi + 1:]:
        d = serial_to_iso(r.get(hdr["Date"])); amt = num(r.get(hdr["Amount"]))
        if not d or amt is None or amt <= 0:
            continue
        acct = norm_acct(r.get(hdr["Account"]))
        if acct: accts.setdefault(acct, {"subtype": None, "bucket": None})
        income.append({"type": "income", "date": d, "amount": amt,
                       "name": r.get(hdr["Name"], "") or None, "account": acct,
                       "source": r.get(hdr["Source"], "") or None})

    # Recurring: Start Date, Name, Category, Frequency, Amount, Account, End date, Notes
    rows = wb["Recurring"]
    hi, hdr = find_header(rows, "Frequency", "Amount", "Category")
    for r in rows[hi + 1:]:
        amt = num(r.get(hdr["Amount"])); name = (r.get(hdr["Name"], "") or "").strip()
        if amt is None or amt <= 0 or not name:
            continue
        cat_raw = (r.get(hdr["Category"], "") or "")
        is_income = cat_raw.lower().startswith("income")
        cname, icon = split_emoji(cat_raw)
        if cname and not is_income and cname not in cats: cats[cname] = icon
        acct = norm_acct(r.get(hdr["Account"]))
        if acct: accts.setdefault(acct, {"subtype": None, "bucket": None})
        recurring.append({
            "type": "income" if is_income else "expense",
            "name": name,
            "category": None if is_income else cname,
            "frequency": (r.get(hdr["Frequency"], "") or "monthly").strip().lower(),
            "amount": amt,
            "account": acct,
            "start": serial_to_iso(r.get(hdr["Start Date"])),
            "end": serial_to_iso(r.get(hdr["End date"])),
            "notes": (r.get(hdr["Notes"], "") or "").strip() or None,
        })

    # Net Worth: assetId, Date, Asset(group), Type(subtype), Name(account), Amount
    rows = wb["Net Worth"]
    hi, hdr = find_header(rows, "assetId", "Amount", "Name")
    for r in rows[hi + 1:]:
        d = serial_to_iso(r.get(hdr["Date"])); amt = num(r.get(hdr["Amount"]))
        acct = norm_acct(r.get(hdr["Name"]))
        if not d or amt is None or not acct:
            continue
        subtype = (r.get(hdr["Type"], "") or "").strip() or None
        bucket = (r.get(hdr["Asset"], "") or "").strip() or None
        meta = accts.setdefault(acct, {"subtype": None, "bucket": None})
        if meta.get("subtype") is None: meta["subtype"] = subtype
        if meta.get("bucket") is None: meta["bucket"] = bucket
        networth.append({"account": acct, "date": d, "amount": amt})

    return cats, accts, txns, income, recurring, networth

# ── main ──
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", required=True)
    ap.add_argument("--db")
    ap.add_argument("--schema")
    ap.add_argument("--owner", default=OWNER)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    wb = read_workbook(a.xlsx)
    cats, accts, txns, income, recurring, networth = build(wb)

    print(f"\n=== SB import summary (owner={a.owner}, currency=EUR) ===")
    print(f"categories : {len(cats)}")
    print(f"accounts   : {len(accts)}")
    print(f"expenses   : {len(txns)}")
    print(f"income     : {len(income)}")
    print(f"recurring  : {len(recurring)}")
    print(f"networth   : {len(networth)} snapshots")
    alldates = [t["date"] for t in txns] + [i["date"] for i in income]
    if alldates:
        print(f"date range : {min(alldates)} .. {max(alldates)}")
    print("\ncategories:", ", ".join(f"{n}{(' '+i) if i else ''}" for n, i in sorted(cats.items())))
    print("\naccounts:", ", ".join(f"{n} [{s or '?'}]" for n, s in sorted(accts.items())))
    print("\nsample expenses:")
    for t in txns[:4]: print("  ", t)
    print("sample income:")
    for t in income[:3]: print("  ", t)
    print("sample recurring:")
    for t in recurring[:4]: print("  ", t)
    print("sample networth:")
    for t in networth[:4]: print("  ", t)
    freqs = sorted(set(r["frequency"] for r in recurring))
    print("\nrecurring frequencies seen:", freqs)

    if a.dry_run:
        print("\nDRY RUN — nothing written.")
        return
    if not a.db or not a.schema:
        sys.exit("real import needs --db and --schema")

    con = sqlite3.connect(a.db)
    con.executescript(
        "DROP TABLE IF EXISTS finance_categories; DROP TABLE IF EXISTS finance_accounts;"
        "DROP TABLE IF EXISTS finance_transactions; DROP TABLE IF EXISTS finance_budgets;"
        "DROP TABLE IF EXISTS finance_networth; DROP TABLE IF EXISTS finance_recurring;"
        "DROP TABLE IF EXISTS finance_settings;"
    )
    con.executescript(open(a.schema).read())
    u = a.owner

    con.execute("INSERT INTO finance_settings(user_login,key,value) VALUES(?,?,?)", (u, "base_currency", "EUR"))

    cat_id, acct_id = {}, {}
    order = 0
    for name, icon in cats.items():
        order += 1
        cur = con.execute("INSERT INTO finance_categories(user_login,name,icon,display_order) VALUES(?,?,?,?)", (u, name, icon, order))
        cat_id[name] = cur.lastrowid
    for name, meta in accts.items():
        bucket = meta.get("bucket") if isinstance(meta, dict) else None
        subtype = meta.get("subtype") if isinstance(meta, dict) else None
        typ = "debt" if bucket == "Debts" else "asset"
        cur = con.execute("INSERT INTO finance_accounts(user_login,name,type,bucket,subtype,currency) VALUES(?,?,?,?,?,?)", (u, name, typ, bucket, subtype, "EUR"))
        acct_id[name] = cur.lastrowid

    con.executemany(
        "INSERT INTO finance_transactions(user_login,type,date,original_amount,original_currency,category_id,name,label) VALUES(?,?,?,?,?,?,?,?)",
        [(u, t["type"], t["date"], t["amount"], "EUR", cat_id.get(t["category"]), t["name"], t["label"]) for t in txns],
    )
    con.executemany(
        "INSERT INTO finance_transactions(user_login,type,date,original_amount,original_currency,account_id,name,source) VALUES(?,?,?,?,?,?,?,?)",
        [(u, t["type"], t["date"], t["amount"], "EUR", acct_id.get(t["account"]), t["name"], t["source"]) for t in income],
    )
    # Floor imported recurring at the current period so they auto-log only going
    # FORWARD (their past months are already in the imported transactions, so we
    # must not back-fill and double-count).
    now_month = date.today().strftime("%Y-%m")
    now_year = date.today().strftime("%Y")
    def lfp(freq):
        return now_year if freq == "yearly" else now_month
    con.executemany(
        "INSERT INTO finance_recurring(user_login,name,type,category_id,account_id,frequency,original_amount,original_currency,start_date,end_date,last_fired_period,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        [(u, r["name"], r["type"], cat_id.get(r["category"]), acct_id.get(r["account"]),
          (r["frequency"] if r["frequency"] in ("weekly", "monthly", "quarterly", "yearly") else "monthly"),
          r["amount"], "EUR", r["start"] or "2025-01-01", r["end"],
          lfp(r["frequency"] if r["frequency"] in ("weekly", "monthly", "quarterly", "yearly") else "monthly"),
          r["notes"]) for r in recurring],
    )
    # net worth: keep the latest amount per (account, month)
    nw = {}
    for n in networth:
        nw[(n["account"], n["date"])] = n["amount"]
    con.executemany(
        "INSERT INTO finance_networth(user_login,date,account_id,original_amount,original_currency) VALUES(?,?,?,?,?)",
        [(u, dt, acct_id[acct], amt, "EUR") for (acct, dt), amt in nw.items() if acct in acct_id],
    )
    con.commit()
    con.close()
    print("\nIMPORT COMPLETE.")

if __name__ == "__main__":
    main()
