// Finding a card in the lap book: by the first letter of its word (a key
// press) or by typing part of the word (Find). Turkish, Malay and German
// letters fold into plain ones, so an English keyboard reaches every card.

/** A letter as a plain keyboard reaches it: upper case, no accents (Ç→C, Ğ→G, İ and ı→I, Ö→O, Ş→S, Ü→U, Ä→A). */
export function foldLetter(ch: string): string {
  return ch.toLocaleUpperCase("tr").normalize("NFD").replace(/\p{M}/gu, "").charAt(0);
}

/** The letter a word files under: its first letter, so "¡Hola" is an H. */
export function firstLetter(word: string): string {
  const letter = word.match(/\p{L}/u)?.[0];
  return letter ? foldLetter(letter) : "";
}

/**
 * Where a key press goes: the first card starting with that letter or, when
 * the open card already starts with it, the next one, round and round. A key
 * no card starts with picks another card at random.
 */
export function cardForKey(words: readonly string[], cur: number, key: string, random: () => number = Math.random): number {
  const letter = key.length === 1 ? foldLetter(key) : "";
  const hits = letter ? words.flatMap((w, i) => (firstLetter(w) === letter ? [i] : [])) : [];
  if (hits.length) {
    const next = hits.find(i => i > cur);
    return firstLetter(words[cur] ?? "") === letter ? next ?? hits[0]! : hits[0]!;
  }
  if (words.length < 2) return 0;
  const i = Math.floor(random() * (words.length - 1));
  return i >= cur ? i + 1 : i;
}

/** Text as Find compares it: lower case, no accents, dotless ı as i, ß as ss. */
export function plain(text: string): string {
  return text.toLocaleLowerCase("tr").normalize("NFD").replace(/\p{M}/gu, "").replace(/ı/g, "i").replace(/ß/g, "ss");
}

/** The cards whose word holds the search, with their page, and the words still waiting for a picture that do. */
export function findCards<T extends { w: string }>(cards: readonly T[], todo: readonly string[], query: string): { hits: Array<[T, number]>; soon: string[] } {
  const q = plain(query.trim());
  return {
    hits: cards.flatMap((card, i): Array<[T, number]> => (!q || plain(card.w).includes(q) ? [[card, i]] : [])),
    soon: todo.filter(w => !q || plain(w).includes(q)),
  };
}

/** The cards in a random order; the greeting stays first and good night stays last. */
export function mixCards<T>(cards: readonly T[]): T[] {
  if (cards.length < 4) return [...cards];
  const mid = cards.slice(1, -1);
  for (let i = mid.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [mid[i], mid[j]] = [mid[j]!, mid[i]!];
  }
  return [cards[0]!, ...mid, cards[cards.length - 1]!];
}
