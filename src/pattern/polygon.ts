import { EndType, FillRule, JoinType, areaPathsD, differenceD, inflatePathsD, intersectD, unionD, type PathsD } from 'clipper2-ts';
import type { Doc, Entity, HatchEntity, PolylineEntity, Pt } from '../core/types';
import { FINE_TOL, effectiveLayer, flatten, isClosedShape } from '../core/entity';
import { insideEvenOdd, segDist } from '../core/geom';

/** Decimal places kept by the clipping library: 1 nm. */
const PRECISION = 6;

const evenOdd = (entities: readonly Entity[]): PathsD =>
  unionD(entities.flatMap((e) => flatten(e, FINE_TOL).map((l) => l.pts)), FillRule.EvenOdd, PRECISION);

/**
 * Printed region of a group of closed shapes. Outlines combine under the even-odd rule. A hatch
 * is a complete filled region and is added, so that it does not cancel an outline drawn around it.
 */
export function region(entities: readonly Entity[]): PathsD {
  const shapes = entities.filter(isClosedShape);
  const outlines = evenOdd(shapes.filter((e) => e.type !== 'hatch'));
  const hatches = shapes.filter((e) => e.type === 'hatch');
  if (!hatches.length) return outlines;
  return unionD([...outlines, ...hatches.flatMap((e) => evenOdd([e]))], FillRule.NonZero, PRECISION);
}

const strip = (path: readonly Pt[]): Pt[] => path.map((p) => ({ x: p.x, y: p.y }));

/** Convert clipping output to entities: one hatch for each outline that has holes, else polylines. */
export function toEntities(paths: PathsD, layer: string, color?: number): (PolylineEntity | HatchEntity)[] {
  const outer = paths.filter((p) => areaPathsD([p]) > 0).map(strip);
  const holes = paths.filter((p) => areaPathsD([p]) < 0).map(strip);
  const groups = outer.map((o) => ({ o, area: areaPathsD([o]), holes: [] as Pt[][] }));
  groups.sort((a, b) => a.area - b.area);
  for (const h of holes) groups.find((g) => h.every((p) => insideEvenOdd(p, g.o) || onEdge(p, g.o)))?.holes.push(h);
  return groups.map((g) =>
    g.holes.length
      ? { type: 'hatch', layer, color, solid: true, loops: [g.o, ...g.holes] }
      : { type: 'polyline', layer, color, closed: true, pts: g.o },
  );
}
/** Clipping rounds to 1 nm, so a hole that touches the outline can lie slightly outside of it. */
const onEdge = (p: Pt, loop: readonly Pt[]): boolean => loop.some((q, i) => segDist(p, q, loop[(i + 1) % loop.length]!) < 2e-6);

export type Corner = 'sharp' | 'round';

/** Grow (positive) or shrink (negative) closed shapes by `delta` on every side. */
export function offsetShapes(entities: readonly Entity[], delta: number, corner: Corner): PathsD {
  return inflatePathsD(
    region(entities),
    delta,
    corner === 'round' ? JoinType.Round : JoinType.Miter,
    EndType.Polygon,
    4,
    PRECISION,
    FINE_TOL,
  );
}

export const unite = (entities: readonly Entity[]): PathsD =>
  entities.reduce<PathsD>((acc, e) => unionD(acc, region([e]), FillRule.NonZero, PRECISION), []);

export const subtract = (from: Entity, tools: readonly Entity[]): PathsD =>
  differenceD(region([from]), unite(tools), FillRule.NonZero, PRECISION);

export const clipTo = (shapes: PathsD, bounds: PathsD): PathsD =>
  intersectD(shapes, bounds, FillRule.NonZero, PRECISION);

export const area = (paths: PathsD): number => Math.abs(areaPathsD(paths));

export interface AreaReport {
  area: number;
  shapes: number;
}
/** Printed area and number of closed shapes per filled layer, counting every array cell. */
export function printedArea(doc: Doc, entities: readonly Entity[]): Map<string, AreaReport> {
  const filled = new Set(doc.layers.filter((l) => l.fill).map((l) => l.name));
  const memo = new Map<string, Map<string, AreaReport>>();
  const of = (list: readonly Entity[], parent: string | null, depth: number): Map<string, AreaReport> => {
    const out = new Map<string, AreaReport>();
    const bump = (layer: string, a: number, n: number): void => {
      const r = out.get(layer) ?? { area: 0, shapes: 0 };
      out.set(layer, { area: r.area + a, shapes: r.shapes + n });
    };
    const groups = new Map<string, Entity[]>();
    for (const e of list) {
      const layer = effectiveLayer(e, parent);
      if (e.type === 'insert') {
        const block = doc.blocks[e.block];
        if (!block || depth > 16) continue;
        const key = `${e.block}|${layer}`;
        let inner = memo.get(key);
        if (!inner) memo.set(key, (inner = of(block.entities, layer, depth + 1)));
        const n = e.cols * e.rows;
        for (const [l, r] of inner) bump(l, r.area * n * Math.abs(e.sx * e.sy), r.shapes * n);
      } else if (filled.has(layer) && isClosedShape(e)) {
        const g = groups.get(layer);
        if (g) g.push(e);
        else groups.set(layer, [e]);
      }
    }
    for (const [l, g] of groups) bump(l, area(region(g)), g.length);
    return out;
  };
  return of(entities, null, 0);
}
