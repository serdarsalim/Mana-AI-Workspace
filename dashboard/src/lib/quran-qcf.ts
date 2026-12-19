import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import type { QuranQcfLine as QcfLine, QuranQcfPage } from "../types";

// The printed-mushaf script: the King Fahd Complex's per-page QCF V1 fonts
// and which words sit on each of a page's lines, from
// dashboard/data/quran/qcf (built once by tools/quran/build-qcf.py). The
// reader fetches one page's lines and font at a time, each at a versioned URL
// cached for a year.

export class QuranQcf {
  private data: { version: string; pages: QcfLine[][] } | null = null;
  constructor(private readonly dir: string) {}

  private load(): { version: string; pages: QcfLine[][] } {
    this.data ??= JSON.parse(readFileSync(path.join(this.dir, "lines.json"), "utf8")) as { version: string; pages: QcfLine[][] };
    return this.data;
  }

  /** Null when the data was never built on this box. */
  get version(): string | null {
    return existsSync(path.join(this.dir, "lines.json")) ? this.load().version : null;
  }

  page(n: number): QuranQcfPage | null {
    if (!Number.isInteger(n) || n < 1 || n > 604) return null;
    const { version, pages } = this.load();
    return { version, page: n, lines: pages[n - 1]! };
  }

  fontFile(n: number): string | null {
    if (!Number.isInteger(n) || n < 1 || n > 604) return null;
    const file = path.join(this.dir, `p${String(n).padStart(3, "0")}.woff2`);
    return existsSync(file) ? file : null;
  }
}
