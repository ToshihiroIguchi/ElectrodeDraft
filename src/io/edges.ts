import type { Pt, Vertex } from '../core/types';
import { TAU, norm } from '../core/geom';

export const vertex = (p: Pt, b: number): Vertex => (b ? { ...p, b } : p);

/** Hatch edge as vertices. A clockwise edge stores mirrored angles. */
export function arcEdge(c: Pt, r: number, a0: number, a1: number, ccw: boolean): Vertex[] {
  const s = ccw ? a0 : -a0;
  let angle = norm(a1 - a0);
  if (angle < 1e-9) angle = TAU;
  const sw = ccw ? angle : -angle;
  const n = Math.ceil(angle / Math.PI - 1e-9);
  const b = Math.tan(sw / n / 4);
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = s + (sw * i) / n;
    return vertex({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) }, i < n ? b : 0);
  });
}
export function ellipseEdge(c: Pt, major: Pt, ratio: number, a0: number, a1: number, ccw: boolean): Vertex[] {
  let angle = norm(a1 - a0);
  if (angle < 1e-9) angle = TAU;
  const n = Math.max(8, Math.ceil((angle / TAU) * 128));
  const sign = ccw ? 1 : -1;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = sign * (a0 + (angle * i) / n);
    const u = Math.cos(t);
    const v = Math.sin(t) * ratio;
    return { x: c.x + major.x * u - major.y * v, y: c.y + major.y * u + major.x * v };
  });
}
export function appendEdge(loop: Vertex[], edge: Vertex[]): void {
  const last = loop.at(-1);
  const first = edge[0];
  if (last && first && Math.hypot(last.x - first.x, last.y - first.y) < 1e-6) loop.pop();
  loop.push(...edge);
}
export function closeLoop(loop: Vertex[]): void {
  const a = loop[0];
  const b = loop.at(-1);
  if (loop.length > 1 && a && b && Math.hypot(a.x - b.x, a.y - b.y) < 1e-6) loop.pop();
}
