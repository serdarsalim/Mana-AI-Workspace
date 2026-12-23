// Pexels stock photos for the notes image library. The key stays on the
// server (~/.config/mana/pexels.json or PEXELS_API_KEY); the browser only sees
// search results. A picked photo is downloaded into the library like an upload,
// so publishing treats it as any other image and nothing hotlinks Pexels.
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";

export type PexelsCredit = { source: "pexels"; name: string; url: string; page: string };
export type PexelsPhoto = { id: number; alt: string; width: number; height: number; thumb: string; credit: PexelsCredit };

async function pexelsKey(): Promise<string> {
  if (process.env.PEXELS_API_KEY) return process.env.PEXELS_API_KEY;
  try {
    const saved = JSON.parse(await fs.readFile(path.join(os.homedir(), ".config/mana/pexels.json"), "utf8")) as { key?: string };
    if (saved.key) return saved.key;
  } catch { /* not configured */ }
  throw new Error("Pexels is not connected.");
}

type RawPhoto = {
  id: number; width: number; height: number; url: string; alt?: string;
  photographer: string; photographer_url: string; src: Record<string, string>;
};

async function call<T>(route: string): Promise<T> {
  const res = await fetch(`https://api.pexels.com/v1${route}`, {
    headers: { Authorization: await pexelsKey() }, redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(res.status === 429 ? "Pexels rate limit reached. Try again in a while." : `Pexels request failed (${res.status}).`);
  return await res.json() as T;
}

const out = (p: RawPhoto): PexelsPhoto => ({
  id: p.id, alt: (p.alt || "").trim(), width: p.width, height: p.height, thumb: p.src.medium || p.src.small || "",
  credit: { source: "pexels", name: p.photographer, url: p.photographer_url, page: p.url },
});

export async function searchPexels(query: string, page = 1): Promise<{ photos: PexelsPhoto[]; hasMore: boolean }> {
  const q = query.trim().slice(0, 100);
  if (!q) return { photos: [], hasMore: false };
  const data = await call<{ photos: RawPhoto[]; next_page?: string }>(`/search?query=${encodeURIComponent(q)}&per_page=24&page=${Math.max(1, Math.min(50, page))}`);
  return { photos: data.photos.map(out), hasMore: !!data.next_page };
}

/** The photo's bytes at a size worth publishing (≤1880px wide), or up to `width` when that is too small, plus its credit. */
export async function downloadPexels(id: number, width?: number): Promise<{ bytes: Buffer; photo: PexelsPhoto }> {
  if (!Number.isInteger(id) || id <= 0) throw new Error("Choose a photo from the results.");
  const raw = await call<RawPhoto>(`/photos/${id}`);
  const src = (width ? raw.src.original : raw.src.large2x) || raw.src.original;
  if (!src || new URL(src).hostname !== "images.pexels.com") throw new Error("Pexels returned an unexpected image address.");
  const at = new URL(src);
  // The same resizing Pexels' own sizes use. The original itself can be 20 MB.
  if (width) at.search = new URLSearchParams({ auto: "compress", cs: "tinysrgb", w: String(width) }).toString();
  const res = await fetch(at, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`The photo download failed (${res.status}).`);
  return { bytes: Buffer.from(await res.arrayBuffer()), photo: out(raw) };
}

/** The photo a credit is for: its page's address ends in its number. */
export const pexelsId = (credit: PexelsCredit): number => Number(credit.page.match(/(\d+)\/?$/)?.[1]) || 0;
