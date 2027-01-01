import type { PolylineEntity, Pt, Vertex } from '../core/types';
import { dist } from '../core/geom';

export type ElectrodeShape = 'rect' | 'lead' | 'through' | 'coil';

export interface ElectrodeParams {
  shape: ElectrodeShape;
  /** Body size along X. */
  length: number;
  /** Body size along Y. */
  width: number;
  cornerRadius: number;
  /** Lead (extraction) part for `lead` and `through`. */
  leadLength: number;
  leadWidth: number;
  /** Conductor width and opening for `coil`. */
  lineWidth: number;
  gap: number;
}

/** Round the corners of a straight polygon; radii shrink where an edge is too short. */
export function filletPolygon(pts: readonly Pt[], radii: readonly number[]): Vertex[] {
  const n = pts.length;
  const out: Vertex[] = [];
  const corner = pts.map((p, i) => {
    const a = pts[(i + n - 1) % n]!;
    const b = pts[(i + 1) % n]!;
    const la = dist(p, a);
    const lb = dist(p, b);
    const ua = { x: (a.x - p.x) / la, y: (a.y - p.y) / la };
    const ub = { x: (b.x - p.x) / lb, y: (b.y - p.y) / lb };
    const cross = -(ua.x * ub.y - ua.y * ub.x);
    const angle = Math.acos(Math.max(-1, Math.min(1, ua.x * ub.x + ua.y * ub.y)));
    return { ua, ub, la, lb, cross, angle, trim: (radii[i] ?? 0) / Math.tan(angle / 2) };
  });
  // Scale the trims so that neighbours never overlap on their shared edge.
  const scale = corner.map(() => 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const need = corner[i]!.trim + corner[j]!.trim;
    const room = corner[i]!.lb;
    if (need > room) {
      const f = room / need;
      scale[i] = Math.min(scale[i]!, f);
      scale[j] = Math.min(scale[j]!, f);
    }
  }
  pts.forEach((p, i) => {
    const c = corner[i]!;
    const t = c.trim * scale[i]!;
    if (t < 1e-9 || !Number.isFinite(t)) {
      out.push({ x: p.x, y: p.y });
      return;
    }
    const b = Math.tan((Math.PI - c.angle) / 4) * Math.sign(c.cross);
    out.push({ x: p.x + c.ua.x * t, y: p.y + c.ua.y * t, b }, { x: p.x + c.ub.x * t, y: p.y + c.ub.y * t });
  });
  // Full round ends leave coincident points; keep the one that carries the bulge.
  return out.filter((v, i) => v.b || dist(v, out[(i + 1) % out.length]!) > 1e-9);
}

/** Outline of one electrode, centred on the middle of its overall bounding box. */
export function makeElectrode(p: ElectrodeParams): PolylineEntity {
  const positive = (v: number, label: string): void => {
    if (!(v > 0)) throw new Error(`${label} must be greater than zero.`);
  };
  positive(p.length, 'Body length');
  positive(p.width, 'Body width');
  if (p.cornerRadius < 0) throw new Error('Corner radius cannot be negative.');
  const r = p.cornerRadius;
  const L = p.length;
  const W = p.width;
  let pts: Pt[];
  let radii: number[];
  if (p.shape === 'rect') {
    pts = [
      { x: -L / 2, y: -W / 2 },
      { x: L / 2, y: -W / 2 },
      { x: L / 2, y: W / 2 },
      { x: -L / 2, y: W / 2 },
    ];
    radii = [r, r, r, r];
  } else if (p.shape === 'coil') {
    positive(p.lineWidth, 'Line width');
    positive(p.gap, 'Gap');
    const t = p.lineWidth;
    if (2 * t >= Math.min(L, W)) throw new Error('Line width is too large for the coil size.');
    if (p.gap + 2 * t > W) throw new Error('The gap does not fit on the right side of the coil.');
    const g = p.gap / 2;
    const ri = Math.max(0, r - t);
    pts = [
      { x: L / 2, y: g },
      { x: L / 2, y: W / 2 },
      { x: -L / 2, y: W / 2 },
      { x: -L / 2, y: -W / 2 },
      { x: L / 2, y: -W / 2 },
      { x: L / 2, y: -g },
      { x: L / 2 - t, y: -g },
      { x: L / 2 - t, y: -W / 2 + t },
      { x: -L / 2 + t, y: -W / 2 + t },
      { x: -L / 2 + t, y: W / 2 - t },
      { x: L / 2 - t, y: W / 2 - t },
      { x: L / 2 - t, y: g },
    ];
    radii = [0, r, r, r, r, 0, 0, ri, ri, ri, ri, 0];
  } else {
    positive(p.leadLength, 'Lead length');
    positive(p.leadWidth, 'Lead width');
    if (p.leadWidth >= W) throw new Error('Lead width must be smaller than the body width.');
    const l = p.leadLength;
    const w = p.leadWidth / 2;
    const left = p.shape === 'through' ? l : 0;
    const x0 = -(L + l + left) / 2 + left;
    const x1 = x0 + L;
    pts = [
      { x: x0, y: -W / 2 },
      { x: x1, y: -W / 2 },
      { x: x1, y: -w },
      { x: x1 + l, y: -w },
      { x: x1 + l, y: w },
      { x: x1, y: w },
      { x: x1, y: W / 2 },
      { x: x0, y: W / 2 },
    ];
    radii = [r, r, 0, 0, 0, 0, r, r];
    if (left) {
      pts.push({ x: x0, y: w }, { x: x0 - l, y: w }, { x: x0 - l, y: -w }, { x: x0, y: -w });
      radii.push(0, 0, 0, 0);
    }
  }
  return { type: 'polyline', layer: 'PATTERN', closed: true, pts: filletPolygon(pts, radii) };
}
