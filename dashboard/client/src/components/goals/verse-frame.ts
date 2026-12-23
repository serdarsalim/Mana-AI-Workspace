// The frame around the day's verse: two square gold lines, and at both ends the
// eight-pointed star geometry of Seljuk and Ottoman work, fading out before it
// reaches the words. Drawn to the box's exact size, so whole stars always land
// on the inner line's corners.

import { html, svg } from "lit";

const round = (v: number): number => Number(v.toFixed(2));

// Octagons and small squares tile the plane. Every edge midpoint sends out two
// lines at 67.5 degrees, so each line runs straight on through its neighbours.
// One repeat of that, `p` wide, as a path:
function star(x0: number, y0: number, p: number): string {
  const half = p / 2;
  const at = (i: number): string => {
    const angle = ((i % 8) * Math.PI) / 4;
    return `${round(x0 + half + half * Math.cos(angle))} ${round(y0 + half + half * Math.sin(angle))}`;
  };
  let d = "";
  for (let i = 0; i < 8; i++) d += `M${at(i)}L${at(i + 3)}`;
  const side = p * (Math.SQRT2 - 1);
  const out = (side / 2) * Math.SQRT1_2;
  const near = (side / 2) * (Math.SQRT2 - 1);
  for (const [cx, cy, sx, sy] of [[0, 0, 1, 1], [p, 0, -1, 1], [p, p, -1, -1], [0, p, 1, -1]] as const) {
    const x = x0 + cx, y = y0 + cy;
    d += `M${round(x + sx * near)} ${round(y)}L${round(x + sx * out)} ${round(y + sy * out)}L${round(x)} ${round(y + sy * near)}`;
  }
  return d;
}

export interface VerseBox {
  width: number;
  height: number;
  /** The space between the box's edge and the widest line of the verse. */
  clear: number;
}

/** The numbers the frame is drawn from: the gap between its lines, the size of a star, how far the stars reach in. */
export function verseGeometry({ width, height, clear }: VerseBox): { gap: number; rows: number; size: number; reach: number } {
  const small = width < 600;
  const gap = small ? 6.5 : 9.5;
  const inner = height - 2 * gap;
  const rows = Math.max(2, Math.round(inner / (small ? 40 : 42)));
  return { gap, rows, size: inner / rows, reach: Math.min(0.2 * width, Math.max(36, clear - gap - (small ? 4 : 28))) };
}

export function verseFrame(box: VerseBox) {
  const { width, height } = box;
  const { gap, rows, size, reach } = verseGeometry(box);
  let d = "";
  for (let x = 0; x * size < reach; x++) for (let y = 0; y < rows; y++) d += star(gap + x * size, gap + y * size, size);
  const line = (inset: number, cls: string) => svg`<rect class=${cls} x=${inset} y=${inset} width=${width - 2 * inset} height=${height - 2 * inset} />`;
  const end = svg`<path class="verse-stars" d=${d} mask="url(#verse-fade)" />`;
  return html`<svg class="verse-frame" viewBox="0 0 ${width} ${height}" aria-hidden="true">
    <defs>
      <linearGradient id="verse-fade-out">
        <stop offset="0" stop-color="#fff" /><stop offset=".4" stop-color="#fff" stop-opacity=".55" /><stop offset="1" stop-color="#fff" stop-opacity="0" />
      </linearGradient>
      <mask id="verse-fade" maskUnits="userSpaceOnUse" x=${gap} y=${gap} width=${round(reach)} height=${height - 2 * gap}>
        <rect x=${gap} y=${gap} width=${round(reach)} height=${height - 2 * gap} fill="url(#verse-fade-out)" />
      </mask>
    </defs>
    ${end}<g transform="translate(${width} 0) scale(-1 1)">${end}</g>
    ${line(0.5, "verse-line")}${line(gap, "verse-line is-inner")}
  </svg>`;
}
