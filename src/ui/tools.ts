import type { Entity, PolylineEntity, Pt } from '../core/types';
import { extents, transform } from '../core/entity';
import { deg, dist, fmt, mid, mirroring, norm, rad, rotation, scaling, sub, translation, type Mat } from '../core/geom';
import { transformAll } from '../core/doc';
import { keep } from '../core/text';
import type { Store } from './store';
import { openForm } from './dialog';

export interface Request {
  kind: 'point' | 'select';
  prompt: string;
  /** Reference for relative input, ortho and the rubber band. */
  base?: Pt;
  /** Typed plain numbers are returned as numbers instead of distances along the cursor. */
  number?: boolean;
  /** Typing 0 is a command of its own here; other numbers are distances. */
  zero?: boolean;
  preview?: (p: Pt) => Entity[];
}
/** null means "finish" (Enter or right click). */
export type Reply = Pt | number | null;
export type Tool = Generator<Request, void, Reply>;

export interface ToolContext {
  store: Store;
  status: (text: string) => void;
}
const rectangle = (layer: string, c: Pt, w: number, h: number): PolylineEntity => ({
  type: 'polyline',
  layer,
  closed: true,
  pts: [
    { x: c.x - w / 2, y: c.y - h / 2 },
    { x: c.x + w / 2, y: c.y - h / 2 },
    { x: c.x + w / 2, y: c.y + h / 2 },
    { x: c.x - w / 2, y: c.y + h / 2 },
  ],
});
const isPt = (r: Reply): r is Pt => r !== null && typeof r === 'object';

function* point(prompt: string, base?: Pt, preview?: (p: Pt) => Entity[]): Generator<Request, Pt | null, Reply> {
  const r = yield { kind: 'point', prompt, ...(base ? { base } : {}), ...(preview ? { preview } : {}) };
  return isPt(r) ? r : null;
}
/** Use the current selection, or ask for one. */
function* picked(c: ToolContext, verb: string): Generator<Request, Entity[], Reply> {
  if (!c.store.selection.size) yield { kind: 'select', prompt: `${verb}: select objects, then press Enter` };
  return [...c.store.selection];
}

/** Transform entities for the preview; anything that cannot follow is left out. */
const ghost = (list: readonly Entity[], m: Mat): Entity[] =>
  list.slice(0, 2000).flatMap((e) => transform(e, m) ?? []);

function applyTo(c: ToolContext, list: readonly Entity[], m: Mat, keep: boolean): void {
  const moved = transformAll(list, m);
  if (keep) c.store.add(moved);
  else c.store.replace(new Map(list.map((e, i) => [e, [moved[i]!]])));
}

function* line(c: ToolContext): Tool {
  let a = yield* point('Line: first point');
  while (a) {
    const from: Pt = a;
    const make = (p: Pt): Entity => ({ type: 'line', layer: c.store.layer, p1: from, p2: p });
    const b: Pt | null = yield* point('Line: next point (Enter to finish)', from, (p) => [make(p)]);
    if (b && dist(from, b) > 0) c.store.add([make(b)], false);
    a = b;
  }
}
function* polyline(c: ToolContext): Tool {
  const pts: Pt[] = [];
  const make = (list: Pt[], closed: boolean): Entity => ({ type: 'polyline', layer: c.store.layer, pts: list, closed });
  for (;;) {
    const base = pts.at(-1);
    const r: Reply = yield {
      kind: 'point',
      prompt: pts.length < 3 ? 'Polyline: next point' : 'Polyline: next point (Enter to close, type 0 to finish open)',
      ...(base ? { base, preview: (p: Pt) => [make([...pts, p], false)] } : {}),
      zero: pts.length >= 3,
    };
    if (isPt(r)) {
      // Clicking the start point closes the outline.
      if (pts.length >= 3 && dist(r, pts[0]!) < 1e-9) break;
      if (!base || dist(r, base) > 0) pts.push(r);
      continue;
    }
    if (typeof r === 'number') {
      c.store.add([make(pts, false)]);
      return;
    }
    break;
  }
  if (pts.length >= 3) c.store.add([make(pts, true)]);
  else if (pts.length === 2) c.store.add([make(pts, false)]);
}
function* rect(c: ToolContext): Tool {
  const a = yield* point('Rectangle: first corner');
  if (!a) return;
  const make = (p: Pt): Entity => rectangle(c.store.layer, mid(a, p), Math.abs(p.x - a.x), Math.abs(p.y - a.y));
  const b = yield* point('Rectangle: opposite corner (type @width,height)', a, (p) => [make(p)]);
  if (!b) return;
  if (a.x === b.x || a.y === b.y) throw new Error('A rectangle needs a width and a height.');
  c.store.add([make(b)]);
}
function* circle(c: ToolContext): Tool {
  const o = yield* point('Circle: centre');
  if (!o) return;
  const make = (r: number): Entity => ({ type: 'circle', layer: c.store.layer, c: o, r });
  const r = yield { kind: 'point', prompt: 'Circle: radius', base: o, number: true, preview: (p) => [make(dist(o, p))] };
  const value = isPt(r) ? dist(o, r) : r;
  if (value === null) return;
  if (!(value > 0)) throw new Error('The radius must be greater than zero.');
  c.store.add([make(value)]);
}
function arcThrough(a: Pt, b: Pt, q: Pt): { c: Pt; r: number; a0: number; a1: number } | null {
  const u = sub(b, a);
  const v = sub(q, a);
  const d = 2 * (u.x * v.y - u.y * v.x);
  if (Math.abs(d) < 1e-12) return null;
  const uu = u.x * u.x + u.y * u.y;
  const vv = v.x * v.x + v.y * v.y;
  const o = { x: a.x + (v.y * uu - u.y * vv) / d, y: a.y + (u.x * vv - v.x * uu) / d };
  const ang = (p: Pt): number => norm(Math.atan2(p.y - o.y, p.x - o.x));
  const [s, e] = d > 0 ? [ang(a), ang(q)] : [ang(q), ang(a)];
  return { c: o, r: dist(o, a), a0: s, a1: e };
}
function* arc(c: ToolContext): Tool {
  const a = yield* point('Arc: start point');
  if (!a) return;
  const b = yield* point('Arc: point on the arc', a, (p) => [{ type: 'line', layer: c.store.layer, p1: a, p2: p }]);
  if (!b) return;
  const make = (p: Pt): Entity[] => {
    const g = arcThrough(a, b, p);
    return g ? [{ type: 'arc', layer: c.store.layer, ...g }] : [];
  };
  const q = yield* point('Arc: end point', b, make);
  if (!q) return;
  const out = make(q);
  if (!out.length) throw new Error('The three points lie on a line.');
  c.store.add(out);
}
function* text(c: ToolContext): Tool {
  const p = yield* point('Text: insertion point');
  if (!p) return;
  openForm({
    title: 'Text',
    submit: 'Place text',
    remember: true,
    fields: [
      { key: 'text', label: 'Text', type: 'text', value: '' },
      { key: 'h', label: 'Height', type: 'number', value: 2.5, unit: 'mm' },
      { key: 'rot', label: 'Rotation', type: 'number', value: 0, unit: 'deg' },
    ],
    onSubmit: (v) => {
      if (!String(v['text']).trim()) throw new Error('Enter some text.');
      if (!((v['h'] as number) > 0)) throw new Error('The height must be greater than zero.');
      c.store.add([{ type: 'text', layer: c.store.layer, p, h: v['h'] as number, rot: rad(v['rot'] as number), text: String(v['text']), ha: 0, va: 0 }]);
    },
  });
}
function* dimension(c: ToolContext): Tool {
  const a = yield* point('Dimension: first point');
  if (!a) return;
  const b = yield* point('Dimension: second point', a, (p) => [{ type: 'line', layer: c.store.layer, p1: a, p2: p }]);
  if (!b) return;
  if (dist(a, b) === 0) throw new Error('Pick two different points.');
  const h = dimHeight(dist(a, b));
  const make = (p: Pt): Entity => {
    // The side on which the dimension line is pulled out decides its direction.
    const inX = p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x);
    const inY = p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
    let angle = Math.abs(p.y - (a.y + b.y) / 2) >= Math.abs(p.x - (a.x + b.x) / 2) ? 0 : Math.PI / 2;
    if (inX && !inY) angle = 0;
    else if (inY && !inX) angle = Math.PI / 2;
    if (a.x === b.x) angle = Math.PI / 2;
    if (a.y === b.y) angle = 0;
    return { type: 'dim', layer: 'NOTES', p1: a, p2: b, at: p, angle, h };
  };
  const at = yield* point('Dimension: position of the dimension line', b, (p) => [make(p)]);
  if (at) c.store.add([make(at)]);
}
/** Text height that suits the measured size, from a 1-1.5-2-2.5-3.5-5-7 series. */
function dimHeight(length: number): number {
  const raw = length / 12;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 1.5, 2, 2.5, 3.5, 5, 7].reduce((best, s) => (s * p <= raw * 1.0001 ? s * p : best), p);
}
function* move(c: ToolContext): Tool {
  const list = yield* picked(c, 'Move');
  if (!list.length) return;
  const a = yield* point('Move: base point');
  if (!a) return;
  const by = (p: Pt): Mat => translation(p.x - a.x, p.y - a.y);
  const b = yield* point('Move: target point (or @dx,dy)', a, (p) => ghost(list, by(p)));
  if (b) applyTo(c, list, by(b), false);
}
function* copy(c: ToolContext): Tool {
  const list = yield* picked(c, 'Copy');
  if (!list.length) return;
  const a = yield* point('Copy: base point');
  if (!a) return;
  const by = (p: Pt): Mat => translation(p.x - a.x, p.y - a.y);
  for (;;) {
    const b = yield* point('Copy: target point (Enter to finish)', a, (p) => ghost(list, by(p)));
    if (!b) return;
    applyTo(c, list, by(b), true);
  }
}
function* rotate(c: ToolContext): Tool {
  const list = yield* picked(c, 'Rotate');
  if (!list.length) return;
  const o = yield* point('Rotate: centre');
  if (!o) return;
  const ang = (p: Pt): number => Math.atan2(p.y - o.y, p.x - o.x);
  const r = yield { kind: 'point', prompt: 'Rotate: angle in degrees, or pick a direction', base: o, number: true, preview: (p) => ghost(list, rotation(ang(p), o)) };
  if (r === null) return;
  applyTo(c, list, rotation(isPt(r) ? ang(r) : rad(r), o), false);
}
function* scale(c: ToolContext): Tool {
  const list = yield* picked(c, 'Scale');
  if (!list.length) return;
  const o = yield* point('Scale: base point');
  if (!o) return;
  for (;;) {
    const r = yield { kind: 'point', prompt: 'Scale: type the factor', base: o, number: true };
    if (r === null) return;
    if (typeof r !== 'number') continue;
    if (!(r > 0)) throw new Error('The factor must be greater than zero.');
    applyTo(c, list, scaling(r, r, o), false);
    return;
  }
}
function* mirror(c: ToolContext): Tool {
  const list = yield* picked(c, 'Mirror');
  if (!list.length) return;
  const a = yield* point('Mirror: first point of the axis');
  if (!a) return;
  const b = yield* point('Mirror: second point of the axis', a, (p) => (dist(a, p) ? ghost(list, mirroring(a, p)) : []));
  if (!b) return;
  if (dist(a, b) === 0) throw new Error('The axis needs two different points.');
  applyTo(c, list, mirroring(a, b), true);
}
function* measure(c: ToolContext): Tool {
  const a = yield* point('Measure: first point');
  if (!a) return;
  const b = yield* point('Measure: second point', a, (p) => [{ type: 'dim', layer: 'NOTES', p1: a, p2: p, at: p, angle: Math.atan2(p.y - a.y, p.x - a.x), h: Math.max(dist(a, p) / 15, 1e-6) }]);
  if (!b) return;
  c.status(`Distance ${keep(`${fmt(dist(a, b), 5)} mm   dX ${fmt(b.x - a.x, 5)}   dY ${fmt(b.y - a.y, 5)}`)}   angle ${fmt(deg(norm(Math.atan2(b.y - a.y, b.x - a.x))), 4)} deg`);
}
function* paste(c: ToolContext, items: Entity[]): Tool {
  const b = extents(c.store.doc, items);
  const o = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
  const by = (p: Pt): Mat => translation(p.x - o.x, p.y - o.y);
  const p = yield* point('Paste: centre of the copied objects', undefined, (q) => ghost(items, by(q)));
  if (p) applyTo(c, items, by(p), true);
}
export const pasteTool = (items: Entity[]) => (c: ToolContext): Tool => paste(c, items);
/** Place one entity repeatedly, for example a block. */
export const placeTool = (make: (p: Pt) => Entity, name: string) =>
  function* (c: ToolContext): Tool {
    for (;;) {
      const p = yield* point(`${name}: insertion point (Enter to finish)`, undefined, (q) => [make(q)]);
      if (!p) return;
      c.store.add([make(p)]);
    }
  };

export const TOOLS: Record<string, { label: string; alias: string; run: (c: ToolContext) => Tool }> = {
  line: { label: 'Line', alias: 'L', run: line },
  polyline: { label: 'Polyline', alias: 'PL', run: polyline },
  rect: { label: 'Rectangle', alias: 'REC', run: rect },
  circle: { label: 'Circle', alias: 'C', run: circle },
  arc: { label: 'Arc', alias: 'A', run: arc },
  text: { label: 'Text', alias: 'T', run: text },
  dim: { label: 'Dimension', alias: 'DIM', run: dimension },
  measure: { label: 'Measure', alias: 'DI', run: measure },
  move: { label: 'Move', alias: 'M', run: move },
  copy: { label: 'Copy', alias: 'CO', run: copy },
  rotate: { label: 'Rotate', alias: 'RO', run: rotate },
  scale: { label: 'Scale', alias: 'SC', run: scale },
  mirror: { label: 'Mirror', alias: 'MI', run: mirror },
};
