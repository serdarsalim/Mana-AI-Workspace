// Published articles in Notes: the small facts shown above them (date, read time).
//
// In Mana an article is published when its blog link says so (blog.published).
// The public demo (the website build) has no blog link: its published articles
// come from the site's backend, and mocks/handlers/notes.ts keeps their file
// names in DEMO_PUBLISHED_KEY.

const DEMO_PUBLISHED_KEY = "mana.demo.notes.published.v1";

export function isPublishedArticle(file: { name: string; blog?: { published: boolean } | null } | undefined): boolean {
  if (!file) return false;
  if (file.blog?.published) return true;
  if (!import.meta.env.VITE_DEMO) return false;
  try { return file.name in (JSON.parse(localStorage.getItem(DEMO_PUBLISHED_KEY) || "{}") as Record<string, string>); }
  catch { return false; }
}

/** Minutes to read, at 230 words a minute, never under 1. */
export function readingMinutes(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 230));
}

/** "December 3, 2026", from a timestamp in seconds (the notes API's unit). */
export function articleDate(seconds: number): string {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}
