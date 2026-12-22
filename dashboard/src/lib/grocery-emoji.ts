// Guess an emoji for a grocery item from its name. Server-side so both the web
// add (POST /api/grocery) and the keeper's add_grocery land the same icon, and
// it's stored once on the row. Two tiers, mirroring shelf-life:
//   1. this synchronous keyword map → instant, covers common items
//   2. an async claude -p pass (grocery-emoji-fill.ts) fills the misses
//
// Matching is longest-keyword-first on word boundaries, so "almond milk" beats
// "milk" and "ground beef" beats "ground". Keys are English; the LLM fallback
// covers other languages (e.g. Turkish) and anything not listed here.

// keyword → emoji. Order within the object doesn't matter; we sort by keyword
// length at match time. Keep keywords lowercase, singular where natural.
const EMOJI_MAP: Record<string, string> = {
  // produce — fruit
  apple: "🍎", "green apple": "🍏", banana: "🍌", grape: "🍇", grapes: "🍇",
  watermelon: "🍉", melon: "🍈", orange: "🍊", tangerine: "🍊", lemon: "🍋",
  lime: "🍋", mango: "🥭", pineapple: "🍍", strawberry: "🍓", strawberries: "🍓",
  blueberry: "🫐", blueberries: "🫐", cherry: "🍒", cherries: "🍒", peach: "🍑",
  pear: "🍐", kiwi: "🥝", coconut: "🥥", avocado: "🥑",
  // produce — veg
  tomato: "🍅", potato: "🥔", potatoes: "🥔", carrot: "🥕", "bell pepper": "🫑",
  pepper: "🌶️", chili: "🌶️", cucumber: "🥒", pickle: "🥒", lettuce: "🥬",
  salad: "🥬", spinach: "🥬", kale: "🥬", broccoli: "🥦", garlic: "🧄",
  onion: "🧅", onions: "🧅", scallion: "🧅", scallions: "🧅",
  mushroom: "🍄", mushrooms: "🍄", eggplant: "🍆",
  aubergine: "🍆", corn: "🌽", "sweet potato": "🍠", ginger: "🫚", peas: "🫛",
  beans: "🫘", "green beans": "🫛", okra: "🥒", bittergourd: "🥒", "bitter gourd": "🥒",
  pandan: "🌿",
  // bakery / grains
  bread: "🍞", loaf: "🍞", baguette: "🥖", croissant: "🥐", bagel: "🥯",
  pretzel: "🥨", pancake: "🥞", waffle: "🧇", rice: "🍚", pasta: "🍝",
  spaghetti: "🍝", noodle: "🍜", noodles: "🍜", flour: "🌾", oats: "🌾",
  oatmeal: "🌾", cereal: "🥣", "corn flakes": "🥣",
  // dairy & eggs
  milk: "🥛", "almond milk": "🥛", "oat milk": "🥛", cheese: "🧀",
  butter: "🧈", egg: "🥚", eggs: "🥚", yogurt: "🥛", yoghurt: "🥛",
  "ice cream": "🍦", cream: "🥛",
  // protein
  chicken: "🍗", "chicken breast": "🍗", turkey: "🦃", beef: "🥩",
  "ground beef": "🥩", steak: "🥩", meat: "🥩", pork: "🥓", bacon: "🥓",
  ham: "🍖", sausage: "🌭", "hot dog": "🌭", fish: "🐟", salmon: "🐟",
  tuna: "🐟", shrimp: "🦐", prawn: "🦐", crab: "🦀", lobster: "🦞",
  tofu: "🧊",
  // pantry / condiments
  honey: "🍯", jam: "🍓", "peanut butter": "🥜", peanut: "🥜", peanuts: "🥜",
  nuts: "🥜", almond: "🥜", salt: "🧂", sugar: "🍬", oil: "🫒",
  "olive oil": "🫒", olive: "🫒", olives: "🫒", soup: "🥫", "canned": "🥫",
  sauce: "🥫", ketchup: "🍅", honeycomb: "🍯",
  // snacks & sweets
  cookie: "🍪", cookies: "🍪", chocolate: "🍫", candy: "🍬", lollipop: "🍭",
  cake: "🍰", "birthday cake": "🎂", pie: "🥧", donut: "🍩", doughnut: "🍩",
  popcorn: "🍿", chips: "🍟", fries: "🍟", crisps: "🍟",
  // prepared / meals
  pizza: "🍕", burger: "🍔", hamburger: "🍔", sandwich: "🥪", taco: "🌮",
  burrito: "🌯", sushi: "🍣", dumpling: "🥟", "french fries": "🍟",
  // drinks
  water: "💧", coffee: "☕", tea: "🍵", juice: "🧃", soda: "🥤", cola: "🥤",
  beer: "🍺", wine: "🍷", whiskey: "🥃", "soft drink": "🥤", smoothie: "🥤",
  // household / non-food
  "toilet paper": "🧻", "paper towel": "🧻", "paper towels": "🧻",
  tissue: "🧻", tissues: "🧻", napkin: "🧻", soap: "🧼", "dish soap": "🧼",
  detergent: "🧴", shampoo: "🧴", conditioner: "🧴", lotion: "🧴",
  toothpaste: "🪥", toothbrush: "🪥", "trash bag": "🗑️", "trash bags": "🗑️",
  "garbage bag": "🗑️", battery: "🔋", batteries: "🔋", "light bulb": "💡",
  candle: "🕯️", matches: "🔥", foil: "🧻", sponge: "🧽", bleach: "🧴",
  medicine: "💊", pill: "💊", vitamin: "💊", vitamins: "💊", bandage: "🩹",
  // a few common Turkish staples (LLM covers the rest)
  ekmek: "🍞", süt: "🥛", peynir: "🧀", yumurta: "🥚", domates: "🍅",
  soğan: "🧅", patates: "🥔", elma: "🍎", muz: "🍌", çay: "🍵",
  kahve: "☕", su: "💧", tavuk: "🍗", balık: "🐟", pirinç: "🍚",
  zeytin: "🫒", bal: "🍯",
};

// category → fallback emoji when no name keyword matches but a category is set.
const CATEGORY_FALLBACK: Record<string, string> = {
  produce: "🥬", fruit: "🍎", fruits: "🍎", vegetable: "🥦", vegetables: "🥦",
  veg: "🥦", dairy: "🥛", bakery: "🍞", bread: "🍞", meat: "🥩",
  seafood: "🐟", fish: "🐟", protein: "🥩", pantry: "🥫", canned: "🥫",
  snacks: "🍪", snack: "🍪", sweets: "🍬", candy: "🍬", drinks: "🥤",
  beverages: "🥤", beverage: "🥤", frozen: "🧊", spices: "🧂", spice: "🧂",
  household: "🧻", cleaning: "🧼", "personal care": "🧴", toiletries: "🧴",
  health: "💊", baby: "🍼", pet: "🐾",
};

// Sorted longest-first so multi-word keys win over their substrings.
const KEYWORDS = Object.keys(EMOJI_MAP).sort((a, b) => b.length - a.length);

function normalize(s: string): string {
  // lowercase, drop anything that isn't a letter/space (qty, punctuation, digits)
  return s
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Best-effort emoji for a grocery item. Returns null when nothing matches —
 * caller leaves emoji unset and the async LLM pass fills it in later.
 */
export function guessGroceryEmoji(name: string, category?: string | null): string | null {
  const n = normalize(name);
  if (n) {
    // Whole-phrase exact match first (handles single-word names cleanly).
    if (EMOJI_MAP[n]) return EMOJI_MAP[n];
    // Then longest keyword that appears as a whole word in the name.
    for (const kw of KEYWORDS) {
      const re = new RegExp(`(^|\\s)${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`);
      if (re.test(n)) return EMOJI_MAP[kw]!;
    }
  }
  if (category) {
    const c = normalize(category);
    if (CATEGORY_FALLBACK[c]) return CATEGORY_FALLBACK[c];
  }
  return null;
}
