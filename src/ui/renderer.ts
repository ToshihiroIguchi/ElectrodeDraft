import type { Block, Box, Doc, Entity, Pt, TextEntity } from '../core/types';
import {
  LINE_SPACING, blockBounds, bounds, cellMatrix, cellsInBox, dimGeometry, effectiveLayer, flatten, gridMatrix, isClosedShape, type CellRange,
  type Loop,
} from '../core/entity';
import { aciHex } from '../core/color';
import { IDENTITY, apply, boxesTouch, det, invert, isEmpty, mul, rotation, transformBox, translation, type Mat } from '../core/geom';

/** Pixels per millimetre. The lower limit still fits site plans with coordinates of many kilometres. */
const clampZoom = (z: number): number => Math.max(1e-9, Math.min(1e6, z));

/** World to screen mapping: world is Y-up millimetres, screen is Y-down CSS pixels. */
export class View {
  x = 0;
  y = 0;
  zoom = 4;
  w = 1;
  h = 1;
  get matrix(): Mat {
    return [this.zoom, 0, 0, -this.zoom, this.w / 2 - this.x * this.zoom, this.h / 2 + this.y * this.zoom];
  }
  toWorld(p: Pt): Pt {
    return { x: this.x + (p.x - this.w / 2) / this.zoom, y: this.y - (p.y - this.h / 2) / this.zoom };
  }
  toScreen(p: Pt): Pt {
    return apply(this.matrix, p);
  }
  box(): Box {
    const a = this.toWorld({ x: 0, y: this.h });
    const b = this.toWorld({ x: this.w, y: 0 });
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  }
  zoomAt(p: Pt, factor: number): void {
    const before = this.toWorld(p);
    this.zoom = clampZoom(this.zoom * factor);
    const after = this.toWorld(p);
    this.x += before.x - after.x;
    this.y += before.y - after.y;
  }
  fit(b: Box): void {
    if (isEmpty(b)) {
      this.x = this.y = 0;
      this.zoom = Math.min(this.w, this.h) / 20;
      return;
    }
    const w = Math.max(b.x1 - b.x0, 1e-3);
    const h = Math.max(b.y1 - b.y0, 1e-3);
    this.x = (b.x0 + b.x1) / 2;
    this.y = (b.y0 + b.y1) / 2;
    this.zoom = clampZoom(0.9 * Math.min(this.w / w, this.h / h));
  }
}

const flatCache = new WeakMap<Entity, { key: number; loops: Loop[] }>();
function loopsFor(e: Entity, tol: number): Loop[] {
  const key = Math.floor(Math.log2(tol));
  const hit = flatCache.get(e);
  if (hit?.key === key) return hit.loops;
  const loops = flatten(e, 2 ** key);
  flatCache.set(e, { key, loops });
  return loops;
}

/** Arrays showing more objects than this are drawn by repeating a bitmap of one cell. */
const DETAIL_OBJECTS = 1_500;
/** Canvas strokes get slow for very long paths, so they are split. */
const STROKE_CHUNK = 400;
const clusterCache = new WeakMap<readonly Entity[], Map<Entity, number>>();
/**
 * Number the groups of closed shapes whose bounds touch. Only shapes in the same group can
 * overlap, and filling small groups is far faster than filling one path with every shape.
 */
export function clustersOf(doc: Doc, entities: readonly Entity[]): Map<Entity, number> {
  const hit = clusterCache.get(entities);
  if (hit) return hit;
  const list = entities.filter(isClosedShape).map((e) => ({ e, b: bounds(doc.blocks, e) })).filter(({ b }) => !isEmpty(b));
  list.sort((p, q) => p.b.x0 - q.b.x0);
  const parent = list.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const join = (i: number, j: number): void => {
    if (boxesTouch(list[i]!.b, list[j]!.b)) parent[root(j)] = root(i);
  };
  // Compare only shapes that share a cell of a grid. The cells have the size of a typical shape, so
  // a few objects far away from the others do not matter.
  const median = (sizes: number[]): number => sizes.sort((p, q) => p - q)[sizes.length >> 1] || sizes.at(-1) || 1;
  const w = median(list.map(({ b }) => b.x1 - b.x0));
  const h = median(list.map(({ b }) => b.y1 - b.y0));
  const MAX_CELLS = 64;
  const grid = new Map<number, number[]>();
  list.forEach(({ b }, i) => {
    const [c0, c1, r0, r1] = [Math.floor(b.x0 / w), Math.floor(b.x1 / w), Math.floor(b.y0 / h), Math.floor(b.y1 / h)];
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > MAX_CELLS) {
      // A large shape is compared with every shape that overlaps it in x. Those that begin further
      // left than the widest small shape are large themselves and have already found this one.
      for (let j = i + 1; j < list.length && list[j]!.b.x0 <= b.x1; j++) join(i, j);
      for (let j = i - 1; j >= 0 && list[j]!.b.x0 >= b.x0 - MAX_CELLS * w; j--) join(i, j);
      return;
    }
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        // Different cells may share a key. That only costs a comparison.
        const key = Math.imul(c, 73_856_093) ^ Math.imul(r, 19_349_663);
        const cell = grid.get(key);
        if (!cell) {
          grid.set(key, [i]);
          continue;
        }
        for (const j of cell) join(i, j);
        cell.push(i);
      }
  });
  const out = new Map(list.map(({ e }, i) => [e, root(i)]));
  clusterCache.set(entities, out);
  return out;
}

const DASH: Record<string, number[]> = { continuous: [], dashed: [8, 5], center: [18, 4, 4, 4] };

export interface SceneStyle {
  /** Single colour for previews, selection and the layer-shift ghost. */
  color?: string;
  fillAlpha: number;
  width: number;
}

export class SceneRenderer {
  private strokes = new Map<string, { path: Path2D; n: number }>();
  private layers = new Map<string, Doc['layers'][number]>();

  constructor(
    private readonly ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    private readonly doc: Doc,
    private readonly view: View,
    private readonly style: SceneStyle,
  ) {
    for (const l of doc.layers) this.layers.set(l.name, l);
  }

  draw(entities: readonly Entity[], m: Mat = IDENTITY): void {
    this.group(entities, mul(this.view.matrix, m), null, 0);
    this.flush();
  }
  private flush(): void {
    for (const key of [...this.strokes.keys()]) this.stroke(key);
  }
  private stroke(key: string): void {
    const { ctx } = this;
    const [color, lt] = key.split('|');
    ctx.lineWidth = this.style.width;
    ctx.strokeStyle = color!;
    ctx.setLineDash(DASH[lt!]!);
    ctx.stroke(this.strokes.get(key)!.path);
    ctx.setLineDash([]);
    this.strokes.delete(key);
  }

  private color(e: Entity, layer: string): string {
    return this.style.color ?? aciHex(e.color ?? this.layers.get(layer)?.color ?? 7);
  }
  private strokePath(color: string, lt: string): Path2D {
    const key = `${color}|${lt}`;
    let s = this.strokes.get(key);
    if (s && s.n >= STROKE_CHUNK) {
      this.stroke(key);
      s = undefined;
    }
    if (!s) this.strokes.set(key, (s = { path: new Path2D(), n: 0 }));
    s.n++;
    return s.path;
  }

  private group(entities: readonly Entity[], m: Mat, parent: string | null, depth: number): void {
    const inv = invert(m);
    if (!inv || depth > 16) return;
    const visible = transformBox(inv, { x0: 0, y0: 0, x1: this.view.w, y1: this.view.h });
    const k = Math.sqrt(Math.abs(det(m)));
    const tol = 0.2 / k;
    const fills = new Map<string, { color: string; path: Path2D }>();
    for (const e of entities) {
      const name = effectiveLayer(e, parent);
      const layer = this.layers.get(name);
      if (layer && !layer.visible) continue;
      const bb = bounds(this.doc.blocks, e);
      if (isEmpty(bb) || !boxesTouch(bb, visible)) continue;
      if (e.type === 'insert') {
        this.insert(e, m, visible, name, depth);
        continue;
      }
      const color = this.color(e, name);
      if (e.type === 'text') {
        this.text(e, m, color, k);
        continue;
      }
      if (e.type === 'dim') {
        this.group(dimGeometry(e).map((g) => ({ ...g, layer: name })), m, null, depth + 1);
        continue;
      }
      if (e.type === 'point') {
        const p = apply(m, e.p);
        const path = this.strokePath(color, 'continuous');
        path.moveTo(p.x - 4, p.y);
        path.lineTo(p.x + 4, p.y);
        path.moveTo(p.x, p.y - 4);
        path.lineTo(p.x, p.y + 4);
        continue;
      }
      const stroke = this.strokePath(color, layer?.ltype ?? 'continuous');
      const loops = loopsFor(e, tol);
      this.trace(stroke, loops, m);
      const solid = e.type === 'hatch' && e.solid;
      if ((layer?.fill && isClosedShape(e)) || solid) {
        // Touching shapes of a filled layer share one path: overlaps follow the even-odd rule.
        // A hatch is a region of its own. Film and area report use the same rules.
        const key = e.type === 'hatch' ? `hatch ${fills.size}` : `${clustersOf(this.doc, entities).get(e) ?? 0} ${name}`;
        let fill = fills.get(key);
        if (!fill) fills.set(key, (fill = { color, path: new Path2D() }));
        this.trace(fill.path, loops, m);
      }
    }
    for (const { path, color } of fills.values()) this.fill(path, color);
  }
  private fill(path: Path2D, color: string): void {
    this.ctx.globalAlpha = this.style.fillAlpha;
    this.ctx.fillStyle = color;
    this.ctx.fill(path, 'evenodd');
    this.ctx.globalAlpha = 1;
  }
  private trace(path: Path2D, loops: readonly Loop[], m: Mat): void {
    for (const l of loops) {
      l.pts.forEach((p, i) => {
        const x = m[0] * p.x + m[2] * p.y + m[4];
        const y = m[1] * p.x + m[3] * p.y + m[5];
        if (i) path.lineTo(x, y);
        else path.moveTo(x, y);
      });
      if (l.closed) path.closePath();
    }
  }

  private insert(e: Extract<Entity, { type: 'insert' }>, m: Mat, visible: Box, layer: string, depth: number): void {
    const block = this.doc.blocks[e.block];
    if (!block) return;
    const bb = blockBounds(this.doc.blocks, e.block);
    const r = cellsInBox(e, block.base, bb, visible);
    const cells = Math.max(0, r.i1 - r.i0 + 1) * Math.max(0, r.j1 - r.j0 + 1);
    if (!cells) return;
    if (cells === 1 || cells * block.entities.length <= DETAIL_OBJECTS) {
      for (let i = r.i0; i <= r.i1; i++)
        for (let j = r.j0; j <= r.j1; j++) this.group(block.entities, mul(m, cellMatrix(e, block.base, i, j)), layer, depth + 1);
      return;
    }
    this.tiled(e, block, bb, r, m, layer, depth);
  }

  /** Draw one cell into a bitmap and repeat it, so the cost does not depend on the quantity. */
  private tiled(
    e: Extract<Entity, { type: 'insert' }>, block: Block, bb: Box, r: CellRange, m: Mat, layer: string, depth: number,
  ): void {
    const { ctx } = this;
    const grid = mul(m, gridMatrix(e));
    const cell = transformBox([e.sx, 0, 0, e.sy, -block.base.x * e.sx, -block.base.y * e.sy], bb);
    const w = cell.x1 - cell.x0;
    const h = cell.y1 - cell.y0;
    const nx = r.i1 - r.i0 + 1;
    const ny = r.j1 - r.j0 + 1;
    const px = nx > 1 && e.dx ? Math.abs(e.dx) : w;
    const py = ny > 1 && e.dy ? Math.abs(e.dy) : h;
    const first = block.entities[0]!;
    const x0 = Math.min(r.i0 * e.dx, r.i1 * e.dx) + cell.x0;
    const y0 = Math.min(r.j0 * e.dy, r.j1 * e.dy) + cell.y0;
    const sx = Math.hypot(grid[0], grid[1]);
    const sy = Math.hypot(grid[2], grid[3]);
    ctx.save();
    ctx.transform(...grid);
    const overlap = w > px * (1 + 1e-9) || h > py * (1 + 1e-9);
    if (overlap || px * sx < 2.5 || py * sy < 2.5) {
      // Overlapping cells, or cells too small to tell apart: show the covered area only.
      ctx.globalAlpha = this.style.fillAlpha;
      ctx.fillStyle = this.color(first, effectiveLayer(first, layer));
      ctx.fillRect(x0, y0, (nx - 1) * px + w, (ny - 1) * py + h);
      ctx.restore();
      return;
    }
    const dpr = Math.hypot(ctx.getTransform().a, ctx.getTransform().b) / (sx || 1);
    const tw = Math.min(2048, Math.max(1, Math.ceil(px * sx * dpr)));
    const th = Math.min(2048, Math.max(1, Math.ceil(py * sy * dpr)));
    const ox = x0 - (px - w) / 2;
    const oy = y0 - (py - h) / 2;
    const tile = new OffscreenCanvas(tw, th);
    const view = new View();
    view.w = tw;
    view.h = th;
    const inner = new SceneRenderer(tile.getContext('2d')!, this.doc, view, { ...this.style, width: this.style.width * dpr });
    const at: Mat = [(tw / px) * e.sx, 0, 0, (th / py) * e.sy, 0, 0];
    const toTile = mul(
      [1, 0, 0, 1, (x0 - ox - cell.x0) * (tw / px), (y0 - oy - cell.y0) * (th / py)],
      mul(at, translation(-block.base.x, -block.base.y)),
    );
    inner.group(block.entities, toTile, layer, depth + 1);
    inner.flush();
    const pattern = ctx.createPattern(tile, 'repeat')!;
    pattern.setTransform(new DOMMatrix([px / tw, 0, 0, py / th, ox, oy]));
    ctx.fillStyle = pattern;
    ctx.fillRect(ox, oy, nx * px, ny * py);
    ctx.restore();
  }

  private text(e: TextEntity, m: Mat, color: string, k: number): void {
    const px = e.h * k;
    if (px < 1.5) return;
    const { ctx } = this;
    const size = 100;
    const lines = e.text.split('\n');
    const total = (lines.length - 1) * LINE_SPACING * e.h;
    const first = e.va === 3 ? -e.h : e.va === 2 ? total / 2 - e.h / 2 : total;
    const base = mul(m, mul(translation(e.p.x, e.p.y), rotation(e.rot)));
    const s = e.h / (size * 0.72);
    ctx.save();
    const d = ctx.getTransform();
    ctx.font = `${size}px "Helvetica Neue", Arial, "Hiragino Sans", "Yu Gothic UI", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = e.ha === 0 ? 'left' : e.ha === 1 ? 'center' : 'right';
    lines.forEach((line, i) => {
      const t = mul(base, [s, 0, 0, -s, 0, first - i * LINE_SPACING * e.h]);
      ctx.setTransform(d);
      ctx.transform(...t);
      ctx.fillText(line, 0, 0);
    });
    ctx.restore();
  }
}

export function drawGrid(ctx: CanvasRenderingContext2D, view: View): number {
  const raw = 16 / view.zoom;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = (raw / p <= 1 ? 1 : raw / p <= 2 ? 2 : raw / p <= 5 ? 5 : 10) * p;
  const b = view.box();
  for (const [s, color] of [
    [step, '#1d2329'],
    [step * 10, '#2a323a'],
  ] as const) {
    ctx.beginPath();
    for (let i = Math.ceil(b.x0 / s); i * s <= b.x1; i++) {
      const x = Math.round(view.toScreen({ x: i * s, y: 0 }).x) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, view.h);
    }
    for (let i = Math.ceil(b.y0 / s); i * s <= b.y1; i++) {
      const y = Math.round(view.toScreen({ x: 0, y: i * s }).y) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(view.w, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  const o = view.toScreen({ x: 0, y: 0 });
  ctx.strokeStyle = '#4a5560';
  ctx.beginPath();
  ctx.moveTo(o.x - 12, o.y);
  ctx.lineTo(o.x + 12, o.y);
  ctx.moveTo(o.x, o.y - 12);
  ctx.lineTo(o.x, o.y + 12);
  ctx.stroke();
  return step;
}
