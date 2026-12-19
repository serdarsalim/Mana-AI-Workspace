// How old a project's State block is, against the viewer's own date. The MCP
// stamps blocks with the date on the owner's clock.

const pad = (n: number) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function ageInDays(updated: string | null): number | null {
  if (!updated) return null;
  const days = Math.round((Date.parse(today()) - Date.parse(updated)) / 86_400_000);
  return Number.isFinite(days) ? Math.max(0, days) : null;
}

/** The MCP's rule: older than staleDays, or undated, and an agent checks it against the repo before relying on it. */
export function staleBlock(updated: string | null, staleDays: number): boolean {
  const age = ageInDays(updated);
  return age === null || age > staleDays;
}

/** "today", "yesterday", "12 days ago". */
export function blockAge(updated: string | null): string {
  const age = ageInDays(updated);
  if (age === null) return "on an unknown date";
  if (age === 0) return "today";
  if (age === 1) return "yesterday";
  return `${age} days ago`;
}
