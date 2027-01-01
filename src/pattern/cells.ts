import type { PathsD } from 'clipper2-ts';
import { EndType, FillRule, JoinType, areaPathsD, inflatePathsD, unionD } from 'clipper2-ts';
import type { Entity, Pt } from '../core/types';
import { apply, boxOf, insideEvenOdd, invert, rotation } from '../core/geom';
import { area, clipTo } from './polygon';

export type CellShape = 'square' | 'hex' | 'stripe';

export interface CellParams {
  shape: CellShape;
  /** Distance between cell centres. */
  pitch: number;
  /** Width of the wall (bank) between cells. */
  wall: number;
  /** Screen angle in radians. */
  angle: number;
  /** Solid wall kept along the pattern outline. */
  rim: number;
  /** Clipped cells smaller than this share of a full cell are dropped (0 to 1). */
  minShare: number;
}

export const MAX_CELLS = 40_000;

export interface CellResult {
  /** Cell outlines, and with the opposite direction the holes inside them. */
  cells: PathsD;
  /** Number of cells without the holes. */
  count: number;
  /** Cell area divided by pattern area. */
  openRatio: number;
}

/**
 * Shapes that define the pattern. Cells from an earlier run are left out, because
 * together with the kept outline they would describe the walls.
 */
export function cellSource(shapes: readonly Entity[]): Entity[] {
  const source = shapes.filter((e) => e.layer !== 'CELLS');
  if (!source.length) throw new Error('Only cells were found. The original outline is needed to divide the pattern again.');
  return source;
}

/** Divide a printed region into gravure cells separated by walls. */
export function gravureCells(pattern: PathsD, p: CellParams): CellResult {
  if (!(p.pitch > 0)) throw new Error('Cell pitch must be greater than zero.');
  if (!(p.wall > 0) || p.wall >= p.pitch) throw new Error('Wall width must be between zero and the cell pitch.');
  if (p.rim < 0) throw new Error('Outline wall cannot be negative.');
  const inner = p.rim > 0 ? inflatePathsD(pattern, -p.rim, JoinType.Miter, EndType.Polygon, 4, 6) : pattern;
  if (!inner.length) throw new Error('The outline wall leaves no room for cells.');
  const toLocal = invert(rotation(p.angle))!;
  const box = boxOf(inner.flat().map((q) => apply(toLocal, q)));
  const rowPitch = p.shape === 'hex' ? (p.pitch * Math.sqrt(3)) / 2 : p.pitch;
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  const nx = p.shape === 'stripe' ? 0 : Math.ceil((box.x1 - box.x0) / 2 / p.pitch + 0.5);
  const ny = Math.ceil((box.y1 - box.y0) / 2 / rowPitch + 0.5);
  if ((2 * nx + 1) * (2 * ny + 1) > MAX_CELLS)
    throw new Error(`More than ${MAX_CELLS.toLocaleString('en-US')} cells. Use a larger pitch or a single pattern block.`);
  const open = p.pitch - p.wall;
  const shape: Pt[] =
    p.shape === 'hex'
      ? Array.from({ length: 6 }, (_, k) => {
          const a = Math.PI / 6 + (k * Math.PI) / 3;
          const r = open / Math.sqrt(3);
          return { x: r * Math.cos(a), y: r * Math.sin(a) };
        })
      : p.shape === 'stripe'
        ? rect((box.x1 - box.x0) / 2 + p.pitch, open / 2)
        : rect(open / 2, open / 2);
  const m = rotation(p.angle);
  const raw: PathsD = [];
  for (let j = -ny; j <= ny; j++)
    for (let i = -nx; i <= nx; i++) {
      const ox = cx + i * p.pitch + (p.shape === 'hex' && j & 1 ? p.pitch / 2 : 0);
      const oy = cy + j * rowPitch;
      raw.push(shape.map((q) => apply(m, { x: q.x + ox, y: q.y + oy })));
    }
  const full = p.shape === 'stripe' ? open * open : area([shape]);
  const clipped = clipTo(raw, unionD(inner, FillRule.NonZero, 6)).map((path) => ({ path, size: areaPathsD([path]) }));
  const kept = clipped.filter((c) => c.size > 1e-9 && c.size >= full * p.minShare).map((c) => c.path);
  // A hole of the pattern inside one cell stays, however small it is.
  const holes = clipped.filter((c) => c.size < 0 && kept.some((k) => c.path.some((q) => insideEvenOdd(q, k)))).map((c) => c.path);
  const cells = [...kept, ...holes];
  const total = area(pattern);
  return { cells, count: kept.length, openRatio: total ? area(cells) / total : 0 };
}

const rect = (hx: number, hy: number): Pt[] => [
  { x: -hx, y: -hy },
  { x: hx, y: -hy },
  { x: hx, y: hy },
  { x: -hx, y: hy },
];
