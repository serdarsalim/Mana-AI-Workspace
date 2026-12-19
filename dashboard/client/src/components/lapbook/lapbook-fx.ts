// Lap Book's little celebrations (2026-12-06: "it's a kid game"). A card
// can rain something over its page when it opens or is tapped (confetti for a
// hello, snow for snow, hearts for family, bubbles for the sea) and its picture
// can move in its own way (animals hop, birds float, the sun glows). Plain DOM
// and CSS: a few dozen spans in an overlay, removed when they land. Nothing runs
// when the device asks for reduced motion.

export type Rain = "confetti" | "hearts" | "snow" | "rain" | "stars" | "bubbles" | "petals" | "leaves" | "notes" | "sparkles" | "butterflies" | "sun" | "rainbow";
export type Move = "hop" | "float" | "drive" | "spin" | "swing" | "glow";

const group = <T>(fx: T, keys: string): Record<string, T> => Object.fromEntries(keys.split(/\s+/).filter(Boolean).map((k) => [k, fx]));

/** What falls or rises over a card, by card key (all three books). */
const RAIN: Record<string, Rain> = {
  ...group<Rain>("confetti", "merhaba servus selamatpagi hariraya bayramsekeri balon iftar pamuksekeri dondurma sachertorte krapfen riesenrad kuihlapis baklava lokum mozartkugel aiskacang cendol karpuz kiraz"),
  ...group<Rain>("hearts", "anne baba dede nine abla bebek ibu ayah atuk nenek kakak bayi mama papa opa schwester baby"),
  ...group<Rain>("snow", "kar kardanadam schnee schneemann ski schlitten grossglockner kinabalu"),
  ...group<Rain>("rain", "yagmur hujan regen wolke"),
  ...group<Rain>("stars", "gece hilal bulan bulansabit mond gutenacht selamatmalam kelipkelip kabe minare"),
  ...group<Rain>("bubbles", "deniz hamsi balikekmek ikan penyu see donau pantai pulau vapur kayik perahu kapal balikci dere selale uzungol hallstatt kerang"),
  ...group<Rain>("petals", "lale bungaraya rafflesia blume edelweiss pamukkale"),
  ...group<Rain>("leaves", "orman hutan wald tanne kestane findik caytarlasi yayla alm sawahpadi pokokkelapa"),
  ...group<Rain>("notes", "davul saz darbuka kemence tulum horon geige ziehharmonika kuhglocke"),
  ...group<Rain>("butterflies", "kelebek ramarama"),
  ...group<Rain>("sun", "gunes matahari sonne"),
  ...group<Rain>("rainbow", "pelangi regenbogen"),
};

/** How a card's picture moves when its page opens. */
const MOVE: Record<string, Move> = {
  ...group<Move>("hop", "kedi kopek kucing hund katze vankedisi kuzu koyun keci inek at esek tavuk horoz ordek kuh pferd schaf ziege huhn hahn ente igel eichhornchen murmeltier steinbock reh fuchs kancil kambing ayam itik kerbau cicak orangutan monyetbelanda ayi gajah harimau tapir lotong"),
  ...group<Move>("float", "marti leylek bangau adler kenyalang rajaudang ari kelebek ramarama ucurtma wau balon"),
  ...group<Move>("drive", "tramvay vapur bim zug bas beca fahrrad traktor keretalumba kapal perahu kayik fiaker seilbahn"),
  ...group<Move>("spin", "gasing riesenrad simit brezel"),
  ...group<Move>("swing", "salincak buaian kuhglocke tespih tasbih"),
  ...group<Move>("glow", "gunes matahari sonne hilal bulan bulansabit mond kabe"),
};

export const rainFor = (key: string): Rain | null => RAIN[key] ?? null;
export const moveFor = (key: string): Move | null => MOVE[key] ?? null;

const CONFETTI = ["#ff5d73", "#ffb703", "#3ec300", "#2ec4f1", "#8b5cf6", "#ff8fab", "#ffd60a"];
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)]!;
const between = (a: number, b: number) => a + Math.random() * (b - a);

/** Twemoji, the flat emoji look Mana uses everywhere (never the system emoji font). Served from Mana's /twemoji route. */
export const twemoji = (emoji: string): string =>
  `/twemoji/${[...emoji.replace(/\uFE0F/g, "")].map((c) => c.codePointAt(0)!.toString(16)).join("-")}.svg`;

interface Look { glyphs?: string[]; dir: "fall" | "rise" | "burst" | "drift"; count: number; size: [number, number]; secs: [number, number] }
const LOOKS: Record<Rain, Look> = {
  confetti: { dir: "burst", count: 70, size: [8, 14], secs: [1.6, 2.6] },
  hearts: { glyphs: ["❤️", "💕", "💖", "💗"], dir: "rise", count: 18, size: [22, 40], secs: [2.4, 3.6] },
  snow: { glyphs: ["❄️"], dir: "fall", count: 32, size: [14, 30], secs: [3, 5] },
  rain: { glyphs: ["💧"], dir: "fall", count: 36, size: [12, 22], secs: [0.9, 1.5] },
  // Night cards: flat stars drift down the page.
  stars: { glyphs: ["⭐", "⭐", "🌟", "✨"], dir: "fall", count: 26, size: [14, 34], secs: [3.2, 5.2] },
  bubbles: { dir: "rise", count: 26, size: [12, 40], secs: [2.4, 4] },
  petals: { glyphs: ["🌸", "🌼", "🌺"], dir: "fall", count: 20, size: [18, 32], secs: [2.8, 4.4] },
  leaves: { glyphs: ["🍃", "🍂", "🍁"], dir: "fall", count: 18, size: [18, 32], secs: [2.8, 4.4] },
  notes: { glyphs: ["🎵", "🎶", "🎼"], dir: "rise", count: 16, size: [22, 38], secs: [2.2, 3.4] },
  sparkles: { glyphs: ["✨", "⭐"], dir: "burst", count: 26, size: [16, 30], secs: [1.2, 2] },
  butterflies: { glyphs: ["🦋"], dir: "rise", count: 9, size: [26, 44], secs: [3, 4.4] },
  sun: { glyphs: ["✨", "☀️"], dir: "burst", count: 18, size: [16, 30], secs: [1.4, 2.2] },
  rainbow: { glyphs: ["🌈", "✨", "⭐"], dir: "burst", count: 22, size: [20, 38], secs: [1.6, 2.6] },
};

/** Throws one effect over `host` (an element that can hold absolutely placed children). Big doubles it, for easter eggs. */
export function rain(host: HTMLElement, kind: Rain, big = false): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  host.querySelector(":scope > .lbfx")?.remove();
  const look = LOOKS[kind], layer = document.createElement("div");
  layer.className = `lbfx is-${look.dir}`;
  layer.setAttribute("aria-hidden", "true");
  let longest = 0;
  for (let n = 0; n < look.count * (big ? 2 : 1); n++) {
    const p = document.createElement("span"), secs = between(...look.secs), delay = between(0, look.dir === "burst" ? 0.15 : 0.9);
    longest = Math.max(longest, secs + delay);
    const size = between(...look.size);
    if (kind === "confetti") {
      p.className = "lbfx-bit is-paper";
      p.style.setProperty("--c", pick(CONFETTI));
      p.style.width = `${size * 0.6}px`;
      p.style.height = `${size}px`;
    } else if (kind === "bubbles") {
      p.className = "lbfx-bit is-bubble";
      p.style.width = p.style.height = `${size}px`;
    } else {
      p.className = "lbfx-bit is-svg";
      p.style.backgroundImage = `url("${twemoji(pick(look.glyphs!))}")`;
      p.style.width = p.style.height = `${size}px`;
    }
    // Where it starts and how far it travels, in % of the page and degrees.
    const angle = between(0, Math.PI * 2), reach = between(25, 60);
    p.style.setProperty("--x", `${look.dir === "burst" ? 50 : between(2, 98)}%`);
    p.style.setProperty("--y", look.dir === "drift" ? `${between(5, 70)}%` : "45%");
    p.style.setProperty("--dx", `${look.dir === "burst" ? Math.cos(angle) * reach : between(-12, 12)}cqw`);
    p.style.setProperty("--dy", `${look.dir === "burst" ? Math.sin(angle) * reach - 10 : 0}cqh`);
    p.style.setProperty("--r", `${between(-540, 540)}deg`);
    p.style.animationDuration = `${secs}s`;
    p.style.animationDelay = `${delay}s`;
    layer.append(p);
  }
  host.append(layer);
  setTimeout(() => layer.remove(), (longest + 0.2) * 1000);
}

/** Restarts a picture move on a page (an animation class on the page). */
export function move(page: HTMLElement, kind: Move | "twirl"): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const c of [...page.classList]) if (c.startsWith("mv-")) page.classList.remove(c);
  void page.offsetWidth; // restarts the animation
  page.classList.add(`mv-${kind}`);
}

/** Cards whose picture says something in a speech bubble: where its mouth is (in % of the picture) and which way it faces. */
const SPEAK: Record<string, { x: number; y: number; face: "left" | "right"; text: string }> = {
  ikan: { x: 72, y: 54, face: "right", text: "blub blub" },
  hamsi: { x: 22, y: 68, face: "left", text: "blub blub" },
};

export const speaks = (key: string): boolean => key in SPEAK;

/** The picture's speech bubble grows out of its mouth, floats a little, then pops. */
export function speak(art: HTMLElement, key: string): void {
  const say = SPEAK[key];
  if (!say || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  art.querySelector(":scope > .lb-speech")?.remove();
  const b = document.createElement("span");
  b.className = `lb-speech is-${say.face}`;
  b.setAttribute("aria-hidden", "true");
  b.textContent = say.text;
  b.style.setProperty("--mx", `${say.x}%`);
  b.style.setProperty("--my", `${say.y}%`);
  art.append(b);
  setTimeout(() => b.remove(), 2600);
}

/** "Blub blub": two bubbly bloops made in the browser (no recording yet; the lap-book repo could add a voiced one). */
export function blub(ctx: AudioContext): void {
  const t0 = ctx.currentTime + 0.05;
  for (const [at, from, to] of [[0, 260, 720], [0.32, 300, 820]] as const) {
    const osc = ctx.createOscillator(), gain = ctx.createGain(), t = t0 + at;
    osc.type = "sine";
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + 0.14);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.25);
  }
}
