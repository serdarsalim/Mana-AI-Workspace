#!/usr/bin/env python3
"""Import SB monthly budget targets + savings goals into Mana finance.

SB stores budgets keyed by category index (0-based = SB category ID - 1) plus a
"savings" key for the monthly savings goal. This maps index -> category name,
links to the already-imported finance_categories (creating any missing), and
writes finance_budgets rows + savings goals into finance_settings.

  python3 import-budgets.py --json budgets.json --db <cockpit database> [--dry-run]
"""
import argparse, json, os, sqlite3, sys

OWNER = os.environ.get("MANA_OWNER_LOGIN") or sys.exit("set MANA_OWNER_LOGIN to the owner login")

# Budget key (ID - 1) -> (category name, emoji). From SB category settings.
INDEX_MAP = {
    0: ("Housing", "🏡"), 1: ("Transport", "🚗"), 2: ("Groceries", "🍎"),
    3: ("Dining Out", "🍕"), 4: ("Personal Care", "❤️"), 5: ("Shopping", "🛍️"),
    6: ("Utilities", "💡"), 7: ("Fun", "🎬"), 8: ("Business", "💻️"),
    9: ("Other", "❓"), 10: ("Donation", "🕌"), 11: ("Childcare", "🐣"),
    12: ("Travel", "✈️"), 13: ("Zakat", "🌟"), 14: ("Debt Payment", "💸"),
    15: ("Fitness", "💪"), 16: ("Family Support", "🏘️"), 17: ("Taxes", "🧾"),
    18: ("Maintenance", "🧰"), 19: ("Painting", "🎨"), 20: ("TestGround", "🧁"),
    21: ("Learning", "📚"), 22: ("Sports", "🏀"), 23: ("Pet", "🐶"),
    24: ("Gifts", "🎁"), 25: ("Special Occasions", "🥰"), 26: ("Dress", "👗"),
    27: ("Hobby", "🪂"), 28: ("Insurance", "🛡️"), 29: ("Medical", "🩺"),
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", required=True)
    ap.add_argument("--db", required=True)
    ap.add_argument("--owner", default=OWNER)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    budgets = json.load(open(a.json))["budgets"]
    con = sqlite3.connect(a.db)
    u = a.owner

    # existing categories by lowercase name
    cat_id = {}
    for cid, name in con.execute("SELECT id, name FROM finance_categories WHERE user_login=?", (u,)):
        cat_id[name.lower()] = cid

    def ensure_cat(name, icon):
        key = name.lower()
        if key in cat_id:
            return cat_id[key]
        if a.dry_run:
            cat_id[key] = -1
            return -1
        order = (con.execute("SELECT COALESCE(MAX(display_order),0) FROM finance_categories WHERE user_login=?", (u,)).fetchone()[0]) + 1
        cur = con.execute("INSERT INTO finance_categories(user_login,name,icon,display_order) VALUES(?,?,?,?)", (u, name, icon, order))
        cat_id[key] = cur.lastrowid
        return cur.lastrowid

    n_budget, n_savings, created = 0, 0, []
    for month, entries in budgets.items():
        for key, amount in entries.items():
            if key == "savings":
                if not a.dry_run:
                    con.execute(
                        "INSERT INTO finance_settings(user_login,key,value,updated_at) VALUES(?,?,?,strftime('%s','now')) "
                        "ON CONFLICT(user_login,key) DO UPDATE SET value=excluded.value",
                        (u, f"savings_goal:{month}", str(amount)))
                n_savings += 1
                continue
            idx = int(key)
            if idx not in INDEX_MAP:
                print(f"  ! unknown index {idx} in {month}, skipping")
                continue
            name, icon = INDEX_MAP[idx]
            if name.lower() not in cat_id:
                created.append(name)
            cid = ensure_cat(name, icon)
            if not a.dry_run:
                con.execute(
                    "INSERT INTO finance_budgets(user_login,month,category_id,amount) VALUES(?,?,?,?) "
                    "ON CONFLICT(user_login,month,category_id) DO UPDATE SET amount=excluded.amount",
                    (u, month, cid, float(amount)))
            n_budget += 1

    if not a.dry_run:
        con.commit()
    con.close()
    print(f"budgets: {n_budget} rows across {len(budgets)} months | savings goals: {n_savings}")
    if created:
        print("categories created (had budget but no transactions):", sorted(set(created)))
    print("DRY RUN — nothing written." if a.dry_run else "BUDGET IMPORT COMPLETE.")

if __name__ == "__main__":
    main()
