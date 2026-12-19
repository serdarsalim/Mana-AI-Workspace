#!/usr/bin/env python3
"""Seed/sync the full SB category list (from the owner's category-settings screenshot).

Upserts all 30 categories with the correct emoji, SB display order, and active
flag (active = SB "Active?" checkbox). Categories not already present are created
archived; existing ones have their icon/active/order corrected. Matches by name.

  python3 seed-categories.py --db <cockpit database> [--dry-run]
"""
import argparse, os, sqlite3, sys

OWNER = os.environ.get("MANA_OWNER_LOGIN") or sys.exit("set MANA_OWNER_LOGIN to the owner login")

# (name, emoji, sb_order, active)  — from the SB category settings screenshot.
CATS = [
    ("Groceries", "🍎", 1, 1),
    ("Dining Out", "🍕", 2, 1),
    ("Transport", "🚗", 3, 1),
    ("Housing", "🏡", 4, 1),
    ("Personal Care", "❤️", 5, 1),
    ("Shopping", "🛍️", 6, 1),
    ("Utilities", "💡", 7, 1),
    ("Fun", "🎬", 8, 1),
    ("Business", "💻️", 9, 1),
    ("Childcare", "🐣", 10, 1),
    ("Hobby", "🪂", 11, 1),
    ("Donation", "🕌", 12, 0),
    ("Travel", "✈️", 13, 0),
    ("Zakat", "🌟", 14, 0),
    ("Debt Payment", "💸", 15, 0),
    ("Fitness", "💪", 16, 0),
    ("Family Support", "🏘️", 17, 0),
    ("Taxes", "🧾", 18, 0),
    ("Maintenance", "🧰", 19, 0),
    ("Painting", "🎨", 20, 0),
    ("TestGround", "🧁", 21, 0),
    ("Learning", "📚", 22, 0),
    ("Sports", "🏀", 23, 0),
    ("Pet", "🐶", 24, 0),
    ("Gifts", "🎁", 25, 0),
    ("Special Occasions", "🥰", 26, 0),
    ("Dress", "👗", 27, 0),
    ("Other", "❓", 28, 0),
    ("Insurance", "🛡️", 29, 0),
    ("Medical", "🩺", 30, 0),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--owner", default=OWNER)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    con = sqlite3.connect(a.db)
    u = a.owner
    existing = {name.lower(): cid for cid, name in con.execute(
        "SELECT id, name FROM finance_categories WHERE user_login = ?", (u,))}

    created, updated = [], []
    for name, icon, order, active in CATS:
        key = name.lower()
        if key in existing:
            updated.append(name)
            if not a.dry_run:
                con.execute(
                    "UPDATE finance_categories SET icon = ?, active = ?, display_order = ? WHERE id = ? AND user_login = ?",
                    (icon, active, order, existing[key], u))
        else:
            created.append(f"{name}{' (archived)' if not active else ''}")
            if not a.dry_run:
                con.execute(
                    "INSERT INTO finance_categories (user_login, name, icon, active, display_order) VALUES (?, ?, ?, ?, ?)",
                    (u, name, icon, active, order))
    if not a.dry_run:
        con.commit()
    nactive = sum(1 for *_, act in CATS if act)
    print(f"{'DRY ' if a.dry_run else ''}seeded: {len(created)} created, {len(updated)} updated | {nactive} active, {len(CATS) - nactive} archived")
    if created:
        print("created:", ", ".join(created))
    con.close()


if __name__ == "__main__":
    main()
