export function plannerTextFilter(query: string): ((text: string) => boolean) | null {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return null;
  const terms = normalized.split(/\s+/);
  return (text) => {
    const normalizedText = text.toLocaleLowerCase();
    return terms.every((term) => normalizedText.includes(term));
  };
}
