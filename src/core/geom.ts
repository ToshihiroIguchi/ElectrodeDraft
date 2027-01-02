import type { Box, Pt, Vertex } from './types';

export const TAU = Math.PI * 2;

/** Affine matrix: x' = a x + c y + e, y' = b x + d y + f. */
export type Mat = readonly [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
export const apply = (m: Mat, p: Pt): Pt => ({
  x: m[0] * p.x + m[2] * p.y + m[4],
  y: m[1] * p.x + m[3] * p.y + m[5],
});
export const applyVec = (m: Mat, p: Pt): Pt => ({ x: m[0] * p.x + m[2] * p.y, y: m[1] * p.x + m[3] * p.y });
export const det = (m: Mat): number => m[0] * m[3] - m[1] * m[2];
export function invert(m: Mat): Mat | null {
  const d = det(m);
  // Relative to the axes, so that a tiny scale alone does not count as singular.
  const size = Math.hypot(m[0], m[1]) * Math.hypot(m[2], m[3]);
  if (!Number.isFinite(d) || !(Math.abs(d) > 1e-12 * size)) return null;
  return [
    m[3] / d,
    -m[1] / d,
    -m[2] / d,
    m[0] / d,
    (m[2] * m[5] - m[3] * m[4]) / d,
    (m[1] * m[4] - m[0] * m[5]) / d,
  ];
}

export const translation = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scaling = (sx: number, sy = sx, o: Pt = { x: 0, y: 0 }): Mat => [
  sx,
  0,
  0,
  sy,
  o.x - sx * o.x,
  o.y - sy * o.y,
];
export function rotation(a: number, o: Pt = { x: 0, y: 0 }): Mat {
  const [c, s] = cosSin(a);
  return [c, s, -s, c, o.x - c * o.x + s * o.y, o.y - s * o.x - c * o.y];
}
/** Mirror about the line through a and b. */
export function mirroring(a: Pt, b: Pt): Mat {
  const t = 2 * Math.atan2(b.y - a.y, b.x - a.x);
  const [c, s] = cosSin(t);
  return [c, s, s, -c, a.x - c * a.x - s * a.y, a.y - s * a.x + c * a.y];
}

/** Cosine and sine that are exact at multiples of 90 degrees. */
export function cosSin(a: number): [number, number] {
  const q = a / (Math.PI / 2);
  const r = Math.round(q);
  if (Math.abs(q - r) < 1e-12) {
    const k = ((r % 4) + 4) % 4;
    return k === 0 ? [1, 0] : k === 1 ? [0, 1] : k === 2 ? [-1, 0] : [0, -1];
  }
  return [Math.cos(a), Math.sin(a)];
}

/** True when the matrix preserves shape (rotation, uniform scale, mirror, translation). */
export function isSimilarity(m: Mat): boolean {
  const l0 = m[0] * m[0] + m[1] * m[1];
  const l1 = m[2] * m[2] + m[3] * m[3];
  const dot = m[0] * m[2] + m[1] * m[3];
  const eps = 1e-9 * Math.max(l0, l1);
  return Math.abs(l0 - l1) <= eps && Math.abs(dot) <= eps;
}

export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const polar = (c: Pt, r: number, a: number): Pt => {
  const [cs, sn] = cosSin(a);
  return { x: c.x + r * cs, y: c.y + r * sn };
};
export const rad = (deg: number): number => (deg * Math.PI) / 180;
export const deg = (r: number): number => (r * 180) / Math.PI;
/** Normalise to [0, 2 pi). */
export const norm = (a: number): number => {
  const r = a % TAU;
  return r < 0 ? r + TAU : r;
};
/** Counter-clockwise sweep from a0 to a1 in (0, 2 pi]. */
export const sweep = (a0: number, a1: number): number => {
  const s = norm(a1 - a0);
  return s < 1e-12 ? TAU : s;
};

function arcSteps(r: number, angle: number, tol: number): number {
  if (r <= tol) return Math.max(1, Math.ceil(Math.abs(angle) / (Math.PI / 2)));
  const step = 2 * Math.acos(1 - tol / r);
  return Math.min(2000, Math.max(1, Math.ceil(Math.abs(angle) / Math.min(step, Math.PI / 4))));
}

/** Points on a circular arc including both ends. `angle` is signed. */
export function arcPoints(c: Pt, r: number, a0: number, angle: number, tol: number): Pt[] {
  const n = arcSteps(r, angle, tol);
  return Array.from({ length: n + 1 }, (_, i) => polar(c, r, a0 + (angle * i) / n));
}

export interface BulgeArc {
  c: Pt;
  r: number;
  a0: number;
  /** Signed sweep. */
  angle: number;
}
export function bulgeArc(p: Pt, q: Pt, b: number): BulgeArc {
  const angle = 4 * Math.atan(b);
  const k = (1 - b * b) / (4 * b);
  const c = { x: (p.x + q.x) / 2 - (q.y - p.y) * k, y: (p.y + q.y) / 2 + (q.x - p.x) * k };
  return { c, r: dist(c, p), a0: Math.atan2(p.y - c.y, p.x - c.x), angle };
}

/** Flatten a vertex list with bulges. A closed result does not repeat the first point. */
export function flattenVertices(pts: readonly Vertex[], closed: boolean, tol: number): Pt[] {
  const out: Pt[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    out.push({ x: p.x, y: p.y });
    if (!p.b || (!closed && i === n - 1)) continue;
    const q = pts[(i + 1) % n]!;
    if (dist(p, q) < 1e-12) continue;
    const a = bulgeArc(p, q, p.b);
    out.push(...arcPoints(a.c, a.r, a.a0, a.angle, tol).slice(1, -1));
  }
  return out;
}

export const emptyBox = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
export const isEmpty = (b: Box): boolean => !(b.x1 >= b.x0 && b.y1 >= b.y0);
export function growPt(b: Box, p: Pt): void {
  if (p.x < b.x0) b.x0 = p.x;
  if (p.y < b.y0) b.y0 = p.y;
  if (p.x > b.x1) b.x1 = p.x;
  if (p.y > b.y1) b.y1 = p.y;
}
export function growBox(b: Box, o: Box): void {
  if (isEmpty(o)) return;
  growPt(b, { x: o.x0, y: o.y0 });
  growPt(b, { x: o.x1, y: o.y1 });
}
export const boxOf = (pts: readonly Pt[]): Box => {
  const b = emptyBox();
  for (const p of pts) growPt(b, p);
  return b;
};
export const corners = (b: Box): Pt[] => [
  { x: b.x0, y: b.y0 },
  { x: b.x1, y: b.y0 },
  { x: b.x1, y: b.y1 },
  { x: b.x0, y: b.y1 },
];
export const transformBox = (m: Mat, b: Box): Box => (isEmpty(b) ? b : boxOf(corners(b).map((p) => apply(m, p))));
export const boxesTouch = (a: Box, b: Box): boolean =>
  a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
export const boxInside = (a: Box, b: Box): boolean =>
  !isEmpty(a) && a.x0 >= b.x0 && a.x1 <= b.x1 && a.y0 >= b.y0 && a.y1 <= b.y1;

export function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
export function insideEvenOdd(p: Pt, loop: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!;
    const b = loop[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
/** Liang-Barsky test: does the segment touch the box? */
export function segTouchesBox(a: Pt, b: Pt, box: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - box.x0],
    [dx, box.x1 - a.x],
    [-dy, a.y - box.y0],
    [dy, box.y1 - a.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  return t0 <= t1;
}

/** Round away binary noise (1e-9 mm) for display and file output. */
export function fmt(v: number, digits = 9): string {
  if (!Number.isFinite(v)) return '0';
  const s = v.toFixed(digits);
  const t = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  return t === '-0' ? '0' : t;
}
