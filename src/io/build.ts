import type { Block, Doc, Entity, Layer, LineType, Pt, Vertex } from '../core/types';
import { MAX_COUNT, makeLayer, newDoc } from '../core/doc';
import { rescaleUnits } from '../core/entity';
import { boxOf, dist } from '../core/geom';
import { keep } from '../core/text';

export interface ImportResult {
  doc: Doc;
  /** Human-readable notes about anything that was converted or dropped. */
  notes: string[];
  /** Millimetres per file unit that the file states; undefined when it does not say or the unit is unknown. */
  unit?: number;
  /** Read the same file with another unit, for files that state a wrong one. */
  withUnit: (mm: number) => ImportResult;
}

/** DWG files start with their version, for example "AC1032", or "AC2.10" before 1987. */
export const isDwg = (bytes: Uint8Array): boolean => /^AC\d[\d.]/.test(String.fromCharCode(...bytes.subarray(0, 4)));

/** Millimetres per drawing unit for $INSUNITS; undefined when the file does not say or the code is unknown. */
export function unitScale(insunits: number | undefined): number | undefined {
  return (
    {
      1: 25.4, 2: 304.8, 3: 1_609_344, 4: 1, 5: 10, 6: 1000, 7: 1e6, 8: 2.54e-5, 9: 0.0254, 10: 914.4,
      11: 1e-7, 12: 1e-6, 13: 1e-3, 14: 100, 15: 1e4, 16: 1e5,
      // US survey units: 1 foot = 1200/3937 m.
      21: 1.2e6 / 3937, 22: 1e5 / 3937, 23: 3.6e6 / 3937, 24: 6.336e9 / 3937,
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

/**
 * Cubic spline through fit points, for files that store no control points. Like in the usual CAD
 * programs the parameter is the chord length; ends without a tangent have no curvature. A spline
 * of degree 1 consists of straight lines.
 */
export function fitSplinePoints(fit: readonly Pt[], closed = false, start?: Pt, end?: Pt, degree = 3): Pt[] {
  let p = fit.filter((q, i) => !i || dist(q, fit[i - 1]!) > 0).map((q) => ({ x: q.x, y: q.y }));
  if (closed && p.length > 1 && dist(p[0]!, p.at(-1)!) === 0) p.pop();
  if (p.length < 3) return p;
  if (degree === 1) return closed ? [...p, p[0]!] : p;
  let from = 0;
  let to = p.length - 1;
  if (closed) {
    // Repeat the loop on both sides: the influence of the far ends fades out within a few points.
    const n = p.length;
    from = 24;
    to = from + n;
    const loop = p;
    p = Array.from({ length: n + 49 }, (_, i) => loop[(((i - from) % n) + n) % n]!);
  }
  const last = p.length - 1;
  const h = Array.from({ length: last }, (_, i) => dist(p[i]!, p[i + 1]!));
  const unit = (t: Pt | undefined): Pt | null => {
    const l = t ? Math.hypot(t.x, t.y) : 0;
    return t && l > 0 && !closed ? { x: t.x / l, y: t.y / l } : null;
  };
  const t0 = unit(start);
  const t1 = unit(end);
  const slope = (i: number, k: 'x' | 'y'): number => (p[i + 1]![k] - p[i]![k]) / h[i]!;
  /** Derivatives at the points: a tridiagonal system, solved by elimination. */
  const solve = (k: 'x' | 'y'): number[] => {
    const c: number[] = [];
    const d: number[] = [];
    for (let i = 0; i <= last; i++) {
      let [lower, diag, upper, right] = [0, 1, 0, 0];
      if (i === 0) [diag, upper, right] = t0 ? [1, 0, t0[k]] : [2, 1, 3 * slope(0, k)];
      else if (i === last) [lower, diag, right] = t1 ? [0, 1, t1[k]] : [1, 2, 3 * slope(last - 1, k)];
      else {
        const [a, b] = [h[i - 1]!, h[i]!];
        [lower, diag, upper, right] = [b, 2 * (a + b), a, 3 * (b * slope(i - 1, k) + a * slope(i, k))];
      }
      const m = diag - lower * (c[i - 1] ?? 0);
      c.push(upper / m);
      d.push((right - lower * (d[i - 1] ?? 0)) / m);
    }
    for (let i = last - 1; i >= 0; i--) d[i]! -= c[i]! * d[i + 1]!;
    return d;
  };
  const dx = solve('x');
  const dy = solve('y');
  const steps = 24;
  const out: Pt[] = [p[from]!];
  for (let i = from; i < to; i++)
    for (let s = 1; s <= steps; s++) {
      const u = s / steps;
      const at = (a: number, b: number, da: number, db: number): number =>
        a * (1 + 2 * u) * (1 - u) ** 2 + b * u * u * (3 - 2 * u) + h[i]! * u * (1 - u) * (da * (1 - u) - db * u);
      const [a, b] = [p[i]!, p[i + 1]!];
      out.push(s === steps ? b : { x: at(a.x, b.x, dx[i]!, dx[i + 1]!), y: at(a.y, b.y, dy[i]!, dy[i + 1]!) });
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
  before: readonly string[],
  chosen?: number,
): ImportResult {
  const notes = [...before];
  const unit = unitScale(insunits);
  const scale = chosen ?? unit;
  if (chosen !== undefined && chosen !== unit) notes.push(`Read with the chosen unit (1 file unit = ${chosen} mm).`);
  else if (scale === undefined)
    notes.push(insunits ? `Warning: the unit of the file (code ${insunits}) is not supported; millimetres were assumed.` : 'The file does not state its unit; millimetres were assumed.');
  else if (scale !== 1) notes.push(`Converted to millimetres (1 file unit = ${scale} mm).`);
  const k = scale ?? 1;
  const map: Record<string, Block> = Object.create(null) as Record<string, Block>;
  for (const b of blocks) map[b.name] = b;

  // Names are case-insensitive in DXF, so point references at the defined spelling.
  const blockNames = new Map(blocks.map((b) => [b.name.toUpperCase(), b.name]));
  // Some old files define a layer twice. The first definition counts.
  const layerNames = new Map<string, string>();
  const layerList = layers.filter((l) => {
    const key = l.name.toUpperCase();
    return !layerNames.has(key) && layerNames.set(key, l.name);
  });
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
  if (!top.length) notes.push('The drawing area is empty: the file has no supported objects in model space.');
  return { doc: { ...newDoc(), layers: layerList, blocks: kept, entities: top }, notes, unit, withUnit: (mm) => finish(layers, blocks, entities, insunits, skipped, before, mm) };
}

/** Notes about parts of a drawing that are deliberately not imported. */
export function omittedNotes(xrefs: readonly string[], paper: number, usePaper: boolean): string[] {
  const notes: string[] = [];
  if (xrefs.length) notes.push(`Warning: external reference(s) are not part of the file and are missing: ${xrefs.map(keep).join(', ')}. Bind them in the source program.`);
  if (usePaper) notes.push('Model space is empty, so the objects of the current paper space layout were imported instead.');
  else if (paper) notes.push(`${paper} object(s) in paper space layouts were left out.`);
  return notes;
}

export const hiddenNote = (n: number): string => `${n} hidden object(s) were left out.`;

/** Width is part of the printed artwork, so losing it must never go unnoticed. */
export const wideNote = (n: number): string =>
  `Warning: ${n} polyline(s) with a line width were imported as zero-width centre lines. Check the printed shape.`;

/** Only solid hatches are filled, so the missing pattern must be named. */
export const patternNote = (n: number): string =>
  `${n} pattern hatch(es) were imported as outlines without their pattern lines.`;

export const arrayCount = (n: number | undefined): number => Math.max(1, Math.min(MAX_COUNT, Math.floor(n || 1)));
export const scaleOr1 = (n: number | undefined): number => (n ? n : 1);
