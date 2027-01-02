import type { Box, DimEntity, Doc, Entity, InsertEntity, Pt, Vertex } from './types';
import {
  IDENTITY,
  TAU,
  add,
  apply,
  applyVec,
  arcPoints,
  boxOf,
  corners,
  cosSin,
  det,
  dist,
  emptyBox,
  flattenVertices,
  fmt,
  growBox,
  insideEvenOdd,
  invert,
  isEmpty,
  isSimilarity,
  mid,
  mul,
  polar,
  rotation,
  segDist,
  segTouchesBox,
  sweep,
  transformBox,
  translation,
  type Mat,
} from './geom';

/** Chord tolerance used whenever curves must become polygons permanently: 0.05 um. */
export const FINE_TOL = 5e-5;

export interface Loop {
  pts: Pt[];
  closed: boolean;
}

/** Outline of an entity as straight segments. Text, points and inserts have none. */
export function flatten(e: Entity, tol: number): Loop[] {
  switch (e.type) {
    case 'line':
      return [{ pts: [e.p1, e.p2], closed: false }];
    case 'polyline':
      return [{ pts: flattenVertices(e.pts, e.closed, tol), closed: e.closed }];
    case 'circle':
      return [{ pts: arcPoints(e.c, e.r, 0, TAU, tol).slice(0, -1), closed: true }];
    case 'arc':
      return [{ pts: arcPoints(e.c, e.r, e.a0, sweep(e.a0, e.a1), tol), closed: false }];
    case 'ellipse': {
      const s = sweep(e.a0, e.a1);
      const full = s > TAU - 1e-9;
      const unit = arcPoints({ x: 0, y: 0 }, Math.hypot(e.major.x, e.major.y), e.a0, s, tol);
      const r = Math.hypot(e.major.x, e.major.y) || 1;
      const m: Mat = [
        e.major.x / r,
        e.major.y / r,
        (-e.major.y * e.ratio) / r,
        (e.major.x * e.ratio) / r,
        e.c.x,
        e.c.y,
      ];
      const pts = unit.map((p) => apply(m, p));
      return [{ pts: full ? pts.slice(0, -1) : pts, closed: full }];
    }
    case 'hatch':
      return e.loops.map((l) => ({ pts: flattenVertices(l, true, tol), closed: true }));
    default:
      return [];
  }
}

export const isClosedShape = (e: Entity): boolean =>
  (e.type === 'polyline' && e.closed && e.pts.length > 1) ||
  e.type === 'circle' ||
  e.type === 'hatch' ||
  (e.type === 'ellipse' && sweep(e.a0, e.a1) > TAU - 1e-9);

/** Matrix of one cell of an insert (block coordinates to parent coordinates). */
export function cellMatrix(e: InsertEntity, base: Pt, col = 0, row = 0): Mat {
  const [c, s] = cosSin(e.rot);
  const ox = e.p.x + c * col * e.dx - s * row * e.dy;
  const oy = e.p.y + s * col * e.dx + c * row * e.dy;
  return mul([c * e.sx, s * e.sx, -s * e.sy, c * e.sy, ox, oy], translation(-base.x, -base.y));
}
/** Matrix of the grid frame: cell (i, j) has its origin at (i dx, j dy). */
export const gridMatrix = (e: InsertEntity): Mat => mul(translation(e.p.x, e.p.y), rotation(e.rot));

export interface CellRange {
  i0: number;
  i1: number;
  j0: number;
  j1: number;
}
/** Range of grid cells whose content may touch `view` (parent coordinates). Empty when i1 < i0. */
export function cellsInBox(e: InsertEntity, base: Pt, blockBox: Box, view: Box): CellRange {
  const inv = invert(gridMatrix(e))!;
  const v = transformBox(inv, view);
  const c = transformBox([e.sx, 0, 0, e.sy, -base.x * e.sx, -base.y * e.sy], blockBox);
  const axis = (n: number, d: number, c0: number, c1: number, v0: number, v1: number): [number, number] => {
    if (n <= 1 || Math.abs(d) < 1e-12) return c0 <= v1 && c1 >= v0 ? [0, n - 1] : [0, -1];
    const a = (v0 - c1) / d;
    const b = (v1 - c0) / d;
    return [Math.max(0, Math.ceil(Math.min(a, b) - 1e-9)), Math.min(n - 1, Math.floor(Math.max(a, b) + 1e-9))];
  };
  const [i0, i1] = axis(e.cols, e.dx, c.x0, c.x1, v.x0, v.x1);
  const [j0, j1] = axis(e.rows, e.dy, c.y0, c.y1, v.y0, v.y1);
  return { i0, i1, j0, j1 };
}

/** Approximate advance width of text in multiples of its cap height. */
export function textWidth(line: string): number {
  let w = 0;
  for (const ch of line) w += (ch.codePointAt(0)! > 0x2e7f ? 1 : 0.56) / 0.72;
  return w;
}
export const LINE_SPACING = 5 / 3;

const boxCache = new WeakMap<Entity, Box>();
const blockBoxCache = new WeakMap<object, Map<string, Box>>();

export function blockBounds(blocks: Doc['blocks'], name: string): Box {
  let cache = blockBoxCache.get(blocks);
  if (!cache) blockBoxCache.set(blocks, (cache = new Map()));
  const hit = cache.get(name);
  if (hit) return hit;
  const box = emptyBox();
  cache.set(name, box); // Also stops runaway recursion on cyclic references.
  for (const e of blocks[name]?.entities ?? []) growBox(box, bounds(blocks, e));
  return box;
}

export function bounds(blocks: Doc['blocks'], e: Entity): Box {
  if (e.type === 'insert') {
    const block = blocks[e.block];
    if (!block) return emptyBox();
    const bb = blockBounds(blocks, e.block);
    const out = emptyBox();
    for (const i of [0, e.cols - 1])
      for (const j of [0, e.rows - 1]) growBox(out, transformBox(cellMatrix(e, block.base, i, j), bb));
    return out;
  }
  const hit = boxCache.get(e);
  if (hit) return hit;
  let box: Box;
  if (e.type === 'point') box = boxOf([e.p]);
  else if (e.type === 'circle') {
    const r = Math.abs(e.r);
    box = { x0: e.c.x - r, y0: e.c.y - r, x1: e.c.x + r, y1: e.c.y + r };
  } else if (e.type === 'arc') {
    // Both ends, and every quadrant point the arc passes.
    const s = sweep(e.a0, e.a1);
    const at = [e.a0, e.a0 + s];
    for (let q = Math.ceil(e.a0 / (TAU / 4)); q * (TAU / 4) < e.a0 + s; q++) at.push(q * (TAU / 4));
    box = boxOf(at.map((a) => polar(e.c, e.r, a)));
  }
  else if (e.type === 'text') {
    const lines = e.text.split('\n');
    const w = Math.max(...lines.map(textWidth)) * e.h;
    const total = e.h * (1 + (lines.length - 1) * LINE_SPACING);
    const x0 = -(w * e.ha) / 2;
    const top = e.va === 3 ? 0 : e.va === 2 ? total / 2 : total;
    const m = mul(translation(e.p.x, e.p.y), rotation(e.rot));
    box = boxOf(corners({ x0, x1: x0 + w, y0: top - total, y1: top }).map((p) => apply(m, p)));
  } else if (e.type === 'dim') {
    box = emptyBox();
    for (const g of dimGeometry(e)) growBox(box, bounds(blocks, g));
  } else box = boxOf(flatten(e, 1e-4).flatMap((l) => l.pts));
  boxCache.set(e, box);
  return box;
}
export function extents(doc: Doc, entities: readonly Entity[] = doc.entities): Box {
  const b = emptyBox();
  for (const e of entities) growBox(b, bounds(doc.blocks, e));
  return b;
}

/** Points where the extension lines meet the dimension line. */
export function dimFeet(e: DimEntity): [Pt, Pt] {
  const [c, s] = cosSin(e.angle);
  const foot = (p: Pt): Pt => {
    const t = (p.x - e.at.x) * c + (p.y - e.at.y) * s;
    return { x: e.at.x + t * c, y: e.at.y + t * s };
  };
  return [foot(e.p1), foot(e.p2)];
}
export function dimText(e: DimEntity): string {
  const [a, b] = dimFeet(e);
  const value = fmt(dist(a, b) * (e.factor ?? 1), 4);
  return e.text ? e.text.replaceAll('<>', value) : value;
}
/** Explode a dimension into lines, arrow heads and text. */
export function dimGeometry(e: DimEntity): Entity[] {
  const common = { layer: e.layer, color: e.color };
  const [a, b] = dimFeet(e);
  const out: Entity[] = [];
  const len = dist(a, b);
  const gap = e.h * 0.25;
  for (const [p, f] of [
    [e.p1, a],
    [e.p2, b],
  ] as const) {
    const l = dist(p, f);
    if (l <= gap) continue;
    const u = { x: (f.x - p.x) / l, y: (f.y - p.y) / l };
    out.push({
      ...common,
      type: 'line',
      p1: { x: p.x + u.x * gap, y: p.y + u.y * gap },
      p2: { x: f.x + u.x * gap * 2, y: f.y + u.y * gap * 2 },
    });
  }
  const size = e.h;
  const [c, s] = cosSin(e.angle);
  const sign = (b.x - a.x) * c + (b.y - a.y) * s >= 0 ? 1 : -1;
  const ux = c * sign;
  const uy = s * sign;
  const outside = len < size * 2.5;
  const ext = outside ? size * 2 : 0;
  out.push({
    ...common,
    type: 'line',
    p1: { x: a.x - ux * ext, y: a.y - uy * ext },
    p2: { x: b.x + ux * ext, y: b.y + uy * ext },
  });
  for (const [tip, dir] of [
    [a, outside ? -1 : 1],
    [b, outside ? 1 : -1],
  ] as const) {
    const bx = tip.x + ux * size * dir;
    const by = tip.y + uy * size * dir;
    const w = size / 6;
    out.push({
      ...common,
      type: 'hatch',
      solid: true,
      loops: [[tip, { x: bx - uy * w, y: by + ux * w }, { x: bx + uy * w, y: by - ux * w }]],
    });
  }
  let rot = Math.atan2(s, c);
  if (rot > Math.PI / 2 + 1e-9) rot -= Math.PI;
  if (rot <= -Math.PI / 2 + 1e-9) rot += Math.PI;
  const m = mid(a, b);
  const [tc, ts] = cosSin(rot);
  out.push({
    ...common,
    type: 'text',
    p: { x: m.x - ts * gap * 1.6, y: m.y + tc * gap * 1.6 },
    h: e.h,
    rot,
    text: dimText(e),
    ha: 1,
    va: 0,
  });
  return out;
}

const mapVertices = (pts: readonly Vertex[], m: Mat, flip: boolean): Vertex[] =>
  pts.map((v) => {
    const p: Vertex = apply(m, v);
    if (v.b) p.b = flip ? -v.b : v.b;
    return p;
  });
const hasBulge = (pts: readonly Vertex[]): boolean => pts.some((p) => p.b);

/**
 * Transform an entity. Curves that cannot keep their type under a non-uniform scale become
 * ellipses or fine polygons. Returns null for an insert that a shear would distort.
 */
export function transform(e: Entity, m: Mat): Entity | null {
  const flip = det(m) < 0;
  const similar = isSimilarity(m);
  const k = Math.sqrt(Math.abs(det(m)));
  switch (e.type) {
    case 'line':
      return { ...e, p1: apply(m, e.p1), p2: apply(m, e.p2) };
    case 'point':
      return { ...e, p: apply(m, e.p) };
    case 'polyline': {
      if (similar || !hasBulge(e.pts)) return { ...e, pts: mapVertices(e.pts, m, flip) };
      return { ...e, pts: flattenVertices(e.pts, e.closed, FINE_TOL).map((p) => apply(m, p)) };
    }
    case 'hatch':
      return {
        ...e,
        loops: e.loops.map((l) =>
          similar || !hasBulge(l)
            ? mapVertices(l, m, flip)
            : flattenVertices(l, true, FINE_TOL).map((p) => apply(m, p)),
        ),
      };
    case 'circle':
      if (similar) return { ...e, c: apply(m, e.c), r: e.r * k };
      return transform(
        { type: 'ellipse', layer: e.layer, color: e.color, c: e.c, major: { x: e.r, y: 0 }, ratio: 1, a0: 0, a1: TAU },
        m,
      );
    case 'arc': {
      if (!similar)
        return transform(
          {
            type: 'ellipse',
            layer: e.layer,
            color: e.color,
            c: e.c,
            major: { x: e.r, y: 0 },
            ratio: 1,
            a0: e.a0,
            a1: e.a1,
          },
          m,
        );
      const ang = (a: number): number => {
        const v = applyVec(m, polar({ x: 0, y: 0 }, 1, a));
        return Math.atan2(v.y, v.x);
      };
      return { ...e, c: apply(m, e.c), r: e.r * k, a0: ang(flip ? e.a1 : e.a0), a1: ang(flip ? e.a0 : e.a1) };
    }
    case 'ellipse': {
      // Conjugate radii stay conjugate under an affine map; rotate the parameter to find the axes.
      const u = applyVec(m, e.major);
      const v = applyVec(m, { x: -e.major.y * e.ratio, y: e.major.x * e.ratio });
      const t = 0.5 * Math.atan2(2 * (u.x * v.x + u.y * v.y), u.x ** 2 + u.y ** 2 - v.x ** 2 - v.y ** 2);
      const c = Math.cos(t);
      const s = Math.sin(t);
      const major = { x: u.x * c + v.x * s, y: u.y * c + v.y * s };
      const minor = { x: -u.x * s + v.x * c, y: -u.y * s + v.y * c };
      const full = sweep(e.a0, e.a1) > TAU - 1e-9;
      let a0 = e.a0 - t;
      let a1 = e.a1 - t;
      if (major.x * minor.y - major.y * minor.x < 0) [a0, a1] = [-a1, -a0];
      if (full) [a0, a1] = [0, TAU];
      const ratio = Math.hypot(minor.x, minor.y) / (Math.hypot(major.x, major.y) || 1);
      return { ...e, c: apply(m, e.c), major, ratio, a0, a1 };
    }
    case 'text': {
      const d = applyVec(m, polar({ x: 0, y: 0 }, 1, e.rot));
      let rot = Math.atan2(d.y, d.x);
      let { ha, va } = e;
      if (flip) {
        // Mirrored text stays readable: adjust its alignment instead of reversing glyphs.
        if (Math.cos(rot) < -1e-9) {
          rot += Math.PI;
          ha = (2 - ha) as 0 | 1 | 2;
        } else va = va === 3 ? 1 : va === 2 ? 2 : 3;
      }
      return { ...e, p: apply(m, e.p), h: e.h * k, rot, ha, va };
    }
    case 'dim': {
      const d = applyVec(m, polar({ x: 0, y: 0 }, 1, e.angle));
      return {
        ...e,
        p1: apply(m, e.p1),
        p2: apply(m, e.p2),
        at: apply(m, e.at),
        angle: Math.atan2(d.y, d.x),
        h: e.h * k,
      };
    }
    case 'insert': {
      const l = mul(m, rotation(e.rot));
      const lx = Math.hypot(l[0], l[1]);
      const ly = Math.hypot(l[2], l[3]);
      if (Math.abs(l[0] * l[2] + l[1] * l[3]) > 1e-9 * lx * ly) return null;
      const sy = flip ? -ly : ly;
      return {
        ...e,
        p: apply(m, e.p),
        rot: Math.atan2(l[1], l[0]),
        sx: e.sx * lx,
        sy: e.sy * sy,
        dx: e.dx * lx,
        dy: e.dy * sy,
      };
    }
  }
}

/** Convert the length unit of an entity. Unlike `transform`, block scale factors stay untouched. */
export function rescaleUnits(e: Entity, s: number): Entity {
  if (e.type === 'insert') return { ...e, p: { x: e.p.x * s, y: e.p.y * s }, dx: e.dx * s, dy: e.dy * s };
  return transform(e, [s, 0, 0, s, 0, 0])!;
}

/** Entities of a block on layer "0" take the layer of the insert. */
export const effectiveLayer = (e: Entity, parent: string | null): string =>
  e.layer === '0' && parent !== null ? parent : e.layer;

const MAX_DEPTH = 16;

function nearCells(
  doc: Doc,
  e: InsertEntity,
  p: Pt,
  tol: number,
  visit: (entities: Entity[], m: Mat) => boolean,
): boolean {
  const block = doc.blocks[e.block];
  if (!block) return false;
  const view = { x0: p.x - tol, y0: p.y - tol, x1: p.x + tol, y1: p.y + tol };
  const r = cellsInBox(e, block.base, blockBounds(doc.blocks, e.block), view);
  let budget = 64;
  for (let i = r.i0; i <= r.i1; i++)
    for (let j = r.j0; j <= r.j1; j++) {
      if (budget-- <= 0) return false;
      if (visit(block.entities, cellMatrix(e, block.base, i, j))) return true;
    }
  return false;
}

/** Is the point within `tol` of the entity (or inside it when its layer is filled)? */
export function hit(doc: Doc, e: Entity, p: Pt, tol: number, parent: string | null = null, depth = 0): boolean {
  const bb = bounds(doc.blocks, e);
  if (isEmpty(bb) || p.x < bb.x0 - tol || p.x > bb.x1 + tol || p.y < bb.y0 - tol || p.y > bb.y1 + tol) return false;
  const name = effectiveLayer(e, parent);
  if (e.type === 'insert') {
    if (depth > MAX_DEPTH) return false;
    return nearCells(doc, e, p, tol, (entities, m) => {
      const inv = invert(m);
      if (!inv) return false;
      const q = apply(inv, p);
      const k = Math.sqrt(Math.abs(det(inv)));
      return entities.some((c) => hit(doc, c, q, tol * k, name, depth + 1));
    });
  }
  if (e.type === 'text' || e.type === 'point') return true;
  if (e.type === 'dim') return dimGeometry(e).some((g) => hit(doc, g, p, tol, parent, depth + 1));
  const loops = flatten(e, tol / 4);
  for (const l of loops) {
    const n = l.pts.length;
    for (let i = l.closed ? 0 : 1; i < n; i++)
      if (segDist(p, l.pts[(i + n - 1) % n]!, l.pts[i]!) <= tol) return true;
  }
  const filled = e.type === 'hatch' ? e.solid : doc.layers.find((l) => l.name === name)?.fill;
  if (!filled || !isClosedShape(e)) return false;
  return loops.reduce((n, l) => n + (insideEvenOdd(p, l.pts) ? 1 : 0), 0) % 2 === 1;
}

/** Does the entity cross or lie in the box? Inserts are tested by their bounds. */
export function touchesBox(doc: Doc, e: Entity, box: Box): boolean {
  const bb = bounds(doc.blocks, e);
  if (isEmpty(bb) || bb.x0 > box.x1 || bb.x1 < box.x0 || bb.y0 > box.y1 || bb.y1 < box.y0) return false;
  if (e.type === 'insert' || e.type === 'text' || e.type === 'point') return true;
  if (e.type === 'dim') return dimGeometry(e).some((g) => touchesBox(doc, g, box));
  return flatten(e, 1e-3).some((l) => {
    const n = l.pts.length;
    for (let i = l.closed ? 0 : 1; i < n; i++)
      if (segTouchesBox(l.pts[(i + n - 1) % n]!, l.pts[i]!, box)) return true;
    return false;
  });
}

export type SnapKind = 'end' | 'mid' | 'center' | 'insert';
export interface Snap {
  p: Pt;
  kind: SnapKind;
}
function snapCandidates(e: Entity): Snap[] {
  const out: Snap[] = [];
  const seg = (pts: readonly Vertex[], closed: boolean): void => {
    pts.forEach((p, i) => {
      out.push({ p, kind: 'end' });
      if (!closed && i === pts.length - 1) return;
      const q = pts[(i + 1) % pts.length]!;
      if (p.b) {
        const k = p.b / 2;
        out.push({ p: { x: (p.x + q.x) / 2 + (q.y - p.y) * k, y: (p.y + q.y) / 2 - (q.x - p.x) * k }, kind: 'mid' });
      } else out.push({ p: mid(p, q), kind: 'mid' });
    });
  };
  switch (e.type) {
    case 'line':
      seg([e.p1, e.p2], false);
      break;
    case 'polyline':
      seg(e.pts, e.closed);
      if (e.closed) {
        const b = boxOf(flattenVertices(e.pts, true, 1e-3));
        out.push({ p: { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, kind: 'center' });
      }
      break;
    case 'hatch':
      for (const l of e.loops) seg(l, true);
      break;
    case 'circle':
      out.push({ p: e.c, kind: 'center' });
      for (let i = 0; i < 4; i++) out.push({ p: polar(e.c, e.r, (i * Math.PI) / 2), kind: 'end' });
      break;
    case 'arc':
      out.push({ p: e.c, kind: 'center' });
      out.push({ p: polar(e.c, e.r, e.a0), kind: 'end' }, { p: polar(e.c, e.r, e.a1), kind: 'end' });
      out.push({ p: polar(e.c, e.r, e.a0 + sweep(e.a0, e.a1) / 2), kind: 'mid' });
      break;
    case 'ellipse':
      out.push({ p: e.c, kind: 'center' }, { p: add(e.c, e.major), kind: 'end' });
      break;
    case 'text':
    case 'point':
      out.push({ p: e.p, kind: 'insert' });
      break;
    case 'dim':
      out.push({ p: e.p1, kind: 'end' }, { p: e.p2, kind: 'end' });
      break;
    case 'insert':
      break;
  }
  return out;
}

/** Nearest snap point within `tol`, looking into the block cells around the cursor. */
export function findSnap(doc: Doc, entities: readonly Entity[], p: Pt, tol: number): Snap | null {
  let best: Snap | null = null;
  let bd = tol;
  const consider = (s: Snap, m: Mat): void => {
    const w = apply(m, s.p);
    const d = dist(w, p);
    if (d < bd) {
      bd = d;
      best = { p: w, kind: s.kind };
    }
  };
  const visit = (e: Entity, m: Mat, q: Pt, t: number, depth: number): void => {
    const bb = bounds(doc.blocks, e);
    if (q.x < bb.x0 - t || q.x > bb.x1 + t || q.y < bb.y0 - t || q.y > bb.y1 + t) {
      // The centre of a closed shape is inside its bounds, so nothing outside can match.
      return;
    }
    if (e.type !== 'insert') {
      for (const s of snapCandidates(e)) consider(s, m);
      return;
    }
    if (depth > MAX_DEPTH) return;
    nearCells(doc, e, q, t, (children, cm) => {
      consider({ p: { x: cm[4], y: cm[5] }, kind: 'insert' }, m);
      const inv = invert(cm);
      if (inv) {
        const k = Math.sqrt(Math.abs(det(inv)));
        for (const c of children) visit(c, mul(m, cm), apply(inv, q), t * k, depth + 1);
      }
      return false;
    });
  };
  const layers = new Map(doc.layers.map((l) => [l.name, l]));
  for (const e of entities) if (layers.get(e.layer)?.visible !== false) visit(e, IDENTITY, p, tol, 0);
  return best;
}
