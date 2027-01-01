import type { Block, Doc, Entity, Layer, LineType, Pt, Vertex } from '../core/types';
import { MAX_COUNT, makeLayer, newDoc } from '../core/doc';
import { rescaleUnits } from '../core/entity';
import { boxOf, dist } from '../core/geom';

export interface ImportResult {
  doc: Doc;
  /** Human-readable notes about anything that was converted or dropped. */
  notes: string[];
}

/** Millimetres per drawing unit for $INSUNITS; undefined when the file does not say. */
export function unitScale(insunits: number | undefined): number | undefined {
  return (
    {
      1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 2.54e-5, 9: 0.0254, 10: 914.4, 11: 1e-7, 12: 1e-6, 13: 1e-3, 14: 100,
    } as Record<number, number>
  )[insunits ?? 0];
}

export function lineTypeOf(name: string | undefined): LineType {
  const n = (name ?? '').toUpperCase();
  if (/CENTER|DASHDOT|CHAIN|PHANTOM|DIVIDE/.test(n)) return 'center';
  if (/DASH|HIDDEN|DOT/.test(n)) return 'dashed';
  return 'continuous';
}

/** Evaluate a (rational) B-spline by de Boor's algorithm. */
export function splinePoints(degree: number, knots: readonly number[], ctrl: readonly Pt[], weights?: readonly number[]): Pt[] {
  const n = ctrl.length;
  if (n < 2 || knots.length < n + degree + 1) return ctrl.map((p) => ({ x: p.x, y: p.y }));
  const w = (i: number): number => weights?.[i] || 1;
  const at = (t: number, k: number): Pt => {
    const d = Array.from({ length: degree + 1 }, (_, j) => {
      const i = j + k - degree;
      return [ctrl[i]!.x * w(i), ctrl[i]!.y * w(i), w(i)] as [number, number, number];
    });
    for (let r = 1; r <= degree; r++)
      for (let j = degree; j >= r; j--) {
        const i = j + k - degree;
        const den = knots[i + degree - r + 1]! - knots[i]!;
        const a = den ? (t - knots[i]!) / den : 0;
        for (let c = 0; c < 3; c++) d[j]![c] = (1 - a) * d[j - 1]![c]! + a * d[j]![c]!;
      }
    const q = d[degree]!;
    return { x: q[0] / q[2], y: q[1] / q[2] };
  };
  const out: Pt[] = [];
  const steps = degree === 1 ? 1 : 24;
  for (let k = degree; k < n; k++) {
    const a = knots[k]!;
    const b = knots[k + 1]!;
    if (b - a < 1e-12) continue;
    for (let s = out.length ? 1 : 0; s <= steps; s++) out.push(at(a + ((b - a) * s) / steps, k));
  }
  return out;
}

/** Turn a spline into a polyline entity; ends that meet make a closed shape. */
export function splineEntity(common: { layer: string; color?: number }, pts: Pt[]): Entity | null {
  if (pts.length < 2) return null;
  const closed = pts.length > 3 && dist(pts[0]!, pts.at(-1)!) < 1e-9;
  return { type: 'polyline', ...common, pts: closed ? pts.slice(0, -1) : pts, closed };
}

/** Many programs repeat the first point instead of setting the closed flag. */
export function polylineEntity(common: { layer: string; color?: number }, pts: Vertex[], closed: boolean): Entity | null {
  if (pts.length < 2) return null;
  const rest = pts.slice(0, -1);
  const b = boxOf(pts);
  const meets = dist(pts[0]!, pts.at(-1)!) <= 1e-6 * Math.max(b.x1 - b.x0, b.y1 - b.y0);
  if (meets && (rest.length > 2 || (rest.length === 2 && rest.some((v) => v.b)))) return { type: 'polyline', ...common, pts: rest, closed: true };
  return { type: 'polyline', ...common, pts, closed };
}

/** Assemble an imported document: units, missing layers, broken or cyclic references. */
export function finish(
  layers: Layer[],
  blocks: Block[],
  entities: Entity[],
  insunits: number | undefined,
  skipped: Map<string, number>,
  notes: string[],
): ImportResult {
  const scale = unitScale(insunits);
  if (scale === undefined) notes.push('The file does not state its unit; millimetres were assumed.');
  else if (scale !== 1) notes.push(`Converted to millimetres (1 file unit = ${scale} mm).`);
  const k = scale ?? 1;
  const map: Record<string, Block> = Object.create(null) as Record<string, Block>;
  for (const b of blocks) map[b.name] = b;

  // Names are case-insensitive in DXF, so point references at the defined spelling.
  const blockNames = new Map(blocks.map((b) => [b.name.toUpperCase(), b.name]));
  const layerList = layers.length ? [...layers] : [];
  const layerNames = new Map(layerList.map((l) => [l.name.toUpperCase(), l.name]));
  let missing = 0;
  const fix = (list: Entity[]): Entity[] =>
    list.flatMap((e): Entity[] => {
      let layer = layerNames.get(e.layer.toUpperCase());
      if (layer === undefined) {
        layer = e.layer;
        layerNames.set(layer.toUpperCase(), layer);
        layerList.push(makeLayer(layer));
      }
      let out: Entity = { ...e, layer };
      if (out.type === 'insert') {
        const block = blockNames.get(out.block.toUpperCase());
        if (block === undefined) {
          missing++;
          return [];
        }
        out = { ...out, block };
      }
      return [k === 1 ? out : rescaleUnits(out, k)];
    });
  if (!layerNames.has('0')) {
    layerNames.set('0', '0');
    layerList.unshift(makeLayer('0'));
  }
  for (const b of Object.values(map))
    map[b.name] = { ...b, base: { x: b.base.x * k, y: b.base.y * k }, entities: fix(b.entities) };
  const top = fix(entities);

  // Break reference cycles, which would make the drawing infinitely deep.
  const state = new Map<string, 1 | 2>();
  const visit = (name: string): void => {
    state.set(name, 1);
    map[name] = {
      ...map[name]!,
      entities: map[name]!.entities.filter((e) => {
        if (e.type !== 'insert') return true;
        if (state.get(e.block) === 1) {
          missing++;
          return false;
        }
        if (!state.has(e.block)) visit(e.block);
        return true;
      }),
    };
    state.set(name, 2);
  };
  for (const n of Object.keys(map)) if (!state.has(n)) visit(n);
  if (missing) notes.push(`${missing} block reference(s) without a valid definition were dropped.`);

  // Anonymous and layout blocks that nothing references are leftovers of the source program.
  const used = new Set<string>();
  const mark = (list: Entity[]): void => {
    for (const e of list)
      if (e.type === 'insert' && !used.has(e.block)) {
        used.add(e.block);
        mark(map[e.block]!.entities);
      }
  };
  mark(top);
  for (const n of Object.keys(map)) if (!n.startsWith('*')) mark(map[n]!.entities);
  const kept: Record<string, Block> = {};
  for (const [n, b] of Object.entries(map)) if (used.has(n) || !n.startsWith('*')) kept[n] = b;

  if (skipped.size)
    notes.push('Not supported and skipped: ' + [...skipped].map(([t, n]) => `${t} (${n})`).join(', ') + '.');
  return { doc: { ...newDoc(), layers: layerList, blocks: kept, entities: top }, notes };
}

export const hiddenNote = (n: number): string => `${n} hidden object(s) were left out.`;

/** Width is part of the printed artwork, so losing it must never go unnoticed. */
export const wideNote = (n: number): string =>
  `Warning: ${n} polyline(s) with a line width were imported as zero-width centre lines. Check the printed shape.`;

export const arrayCount = (n: number | undefined): number => Math.max(1, Math.min(MAX_COUNT, Math.floor(n || 1)));
export const scaleOr1 = (n: number | undefined): number => (n ? n : 1);
