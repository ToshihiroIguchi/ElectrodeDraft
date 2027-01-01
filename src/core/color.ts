/** AutoCAD Color Index palette, computed from the published HSV structure of the table. */
const BASIC = [
  [0, 0, 0],
  [255, 0, 0],
  [255, 255, 0],
  [0, 255, 0],
  [0, 255, 255],
  [0, 0, 255],
  [255, 0, 255],
  [255, 255, 255],
  [128, 128, 128],
  [192, 192, 192],
] as const;
const GREYS = [51, 91, 132, 173, 214, 255];
const LEVELS = [255, 189, 129, 104, 79];

type RGB = readonly [number, number, number];

function build(): RGB[] {
  const out: RGB[] = BASIC.map((c) => c);
  for (let i = 10; i < 250; i++) {
    const hue = (Math.floor(i / 10) - 1) * 15;
    const v = LEVELS[Math.floor((i % 10) / 2)]!;
    const s = i % 2 ? 0.5 : 1;
    const ch = (n: number): number => {
      const k = (n + hue / 60) % 6;
      return Math.round(v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))));
    };
    out.push([ch(5), ch(3), ch(1)]);
  }
  for (const g of GREYS) out.push([g, g, g]);
  return out;
}
const TABLE = build();

export const aciRgb = (i: number): RGB => TABLE[i] ?? TABLE[7]!;
export const aciHex = (i: number): string =>
  '#' + aciRgb(i).map((v) => v.toString(16).padStart(2, '0')).join('');

/** Nearest palette index for a 24-bit colour. */
export function nearestAci(rgb: number): number {
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  let best = 7;
  let bd = Infinity;
  for (let i = 1; i < 256; i++) {
    const c = TABLE[i]!;
    const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}
