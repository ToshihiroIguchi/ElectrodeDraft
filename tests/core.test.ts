import { describe, expect, it } from 'vitest';
import type { Entity, InsertEntity, Vertex } from '../src/core/types';
import { bounds, cellsInBox, dimText, findSnap, flatten, hit, transform } from '../src/core/entity';
import { TAU, mirroring, rotation, scaling, translation } from '../src/core/geom';
import { adopt, countInstances, defineBlock, explode, makeInsert, makeLayer, newDoc, touchesLayer } from '../src/core/doc';
import { parseInput } from '../src/ui/canvas';

const layer = 'PATTERN';
const box = (e: Entity) => bounds({}, e);
const close = (a: object, b: object): void => {
  for (const [k, v] of Object.entries(b)) expect((a as Record<string, number>)[k]).toBeCloseTo(v as number, 6);
};

describe('transform', () => {
  const arc: Entity = { type: 'arc', layer, c: { x: 1, y: 2 }, r: 3, a0: 0.3, a1: 2 };
  const pill: Vertex[] = [{ x: 0, y: 0 }, { x: 4, y: 0, b: 1 }, { x: 4, y: 2 }, { x: 0, y: 2, b: 1 }];
  const shapes: Entity[] = [
    arc,
    { type: 'polyline', layer, pts: pill, closed: true },
    { type: 'ellipse', layer, c: { x: 1, y: 1 }, major: { x: 3, y: 1 }, ratio: 0.4, a0: 0.2, a1: 2.5 },
    { type: 'circle', layer, c: { x: 1, y: 1 }, r: 2 },
  ];
  // Transforming the entity must equal transforming its points.
  it.each([
    ['rotate', rotation(0.7, { x: 1, y: 0 })],
    ['mirror', mirroring({ x: 0, y: 1 }, { x: 2, y: 3 })],
    ['stretch', scaling(1.3, 0.6)],
    ['mirror and stretch', scaling(-1.3, 0.6)],
  ] as const)('%s keeps the geometry', (_, m) => {
    for (const e of shapes) {
      const direct = flatten(transform(e, m)!, 1e-5).flatMap((l) => l.pts);
      const points = flatten(e, 1e-5).flatMap((l) => l.pts).map((p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }));
      for (const p of points) expect(Math.min(...direct.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))).toBeLessThan(0.02);
      const ext = (l: typeof points) => [Math.min(...l.map((p) => p.x)), Math.max(...l.map((p) => p.x)), Math.min(...l.map((p) => p.y)), Math.max(...l.map((p) => p.y))];
      ext(direct).forEach((v, i) => expect(v).toBeCloseTo(ext(points)[i]!, 3));
    }
  });
  it('mirrors and rotates arrays together with their cells', () => {
    const doc = { ...newDoc(), blocks: { B: { name: 'B', base: { x: 0.5, y: 0 }, entities: [{ type: 'line', layer, p1: { x: 0, y: 0 }, p2: { x: 1, y: 2 } } as Entity] } } };
    const e = makeInsert('B', { x: 3, y: 1 }, { rot: 0.4, cols: 3, rows: 2, dx: 5, dy: 4, sx: -1 });
    const m = mirroring({ x: 0, y: 0 }, { x: 1, y: 3 });
    const a = explode(doc, transform(e, m)!) as Extract<Entity, { type: 'line' }>[];
    const b = explode(doc, e).map((x) => transform(x, m)!) as typeof a;
    a.forEach((l, i) => { close(l.p1, b[i]!.p1); close(l.p2, b[i]!.p2); });
  });
  it('refuses to shear a rotated insert but scales an upright one', () => {
    expect(transform(makeInsert('B', { x: 0, y: 0 }, { rot: 0.4 }), scaling(2, 1))).toBeNull();
    const e = transform(makeInsert('B', { x: 1, y: 1 }, { rot: Math.PI / 2, cols: 2, dx: 3 }), scaling(2, 1)) as InsertEntity;
    close(e, { dx: 3, sx: 1, sy: 2 });
  });
});

it('measures exact bounds of bulges and dimensions', () => {
  close(box({ type: 'polyline', layer, closed: true, pts: [{ x: 0, y: 0, b: 1 }, { x: 2, y: 0, b: 1 }] }), { x0: 0, x1: 2, y0: -1, y1: 1 });
  expect(dimText({ type: 'dim', layer, p1: { x: 0, y: 0 }, p2: { x: 1.23456, y: 5 }, at: { x: 0, y: 9 }, angle: 0, h: 1 })).toBe('1.2346');
  close(box({ type: 'circle', layer, c: { x: 1, y: 1 }, r: TAU }), { x1: 1 + TAU });
});

describe('arrays', () => {
  const square: Entity = { type: 'polyline', layer, closed: true, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] };
  const doc = {
    ...newDoc(),
    blocks: {
      U: { name: 'U', base: { x: 0, y: 0 }, entities: [square] },
      P: { name: 'P', base: { x: 0, y: 0 }, entities: [makeInsert('U', { x: 0, y: 0 }, { cols: 10, rows: 5, dx: 2, dy: 2 })] },
    },
    entities: [makeInsert('P', { x: 0, y: 0 }, { cols: 3, rows: 1, dx: 30 })] as Entity[],
  };
  it('counts nested copies', () => {
    expect(countInstances(doc).get('U')).toBe(150);
    expect(countInstances(doc).get('P')).toBe(3);
  });
  it('finds cells, hits and snap points deep inside nested arrays', () => {
    const e = makeInsert('U', { x: 0, y: 0 }, { cols: 1000, rows: 1000, dx: 2, dy: -2 });
    expect(cellsInBox(e, { x: 0, y: 0 }, { x0: 0, y0: 0, x1: 1, y1: 1 }, { x0: 20.5, y0: -20.5, x1: 22.5, y1: -19.5 })).toEqual({ i0: 10, i1: 11, j0: 10, j1: 10 });
    expect(hit(doc, doc.entities[0]!, { x: 64.5, y: 4.5 }, 0.01)).toBe(true);
    expect(hit(doc, doc.entities[0]!, { x: 65.5, y: 4.5 }, 0.01)).toBe(false);
    expect(findSnap(doc, doc.entities, { x: 65.02, y: 5.03 }, 0.1)?.p).toEqual({ x: 65, y: 5 });
  });
  it('limits explosions', () => {
    expect(explode(doc, doc.entities[0]!)).toHaveLength(3);
    expect(() => explode(doc, makeInsert('U', { x: 0, y: 0 }, { cols: 1000, rows: 1000, dx: 2, dy: 2 }))).toThrow(/50,000/);
  });
  it('moves without rounding', () => {
    expect(transform(square, translation(0.1, 0))).toMatchObject({ pts: [{ x: 0.1, y: 0 }, { x: 1.1, y: 0 }, { x: 1.1, y: 1 }, { x: 0.1, y: 1 }] });
  });
});

describe('copies between drawings', () => {
  const circle = (r: number): Entity => ({ type: 'circle', layer: 'SILVER', c: { x: 0, y: 0 }, r });
  const draw = (r: number) => defineBlock({ ...newDoc(), layers: [...newDoc().layers, makeLayer('SILVER', { color: 4, fill: true })] }, 'ELECTRODE', { x: 0, y: 0 }, [circle(r)]).doc;
  const items = [makeInsert('ELECTRODE', { x: 5, y: 5 })];
  const radius = (r: ReturnType<typeof adopt>): unknown => explode(r.doc, r.entities[0]!)[0];

  it('brings the copied block along when the name is taken by another one', () => {
    const r = adopt(draw(9), draw(1), items, false);
    expect(radius(r)).toMatchObject({ r: 1 });
    expect(Object.keys(r.doc.blocks)).toHaveLength(2);
    // Pasting again finds the block that came with the first paste.
    expect(Object.keys(adopt(r.doc, draw(1), items, false).doc.blocks)).toHaveLength(2);
  });
  it('adds missing blocks and layers, and reuses equal ones', () => {
    const r = adopt(newDoc(), draw(1), items, false);
    expect(radius(r)).toMatchObject({ r: 1 });
    expect(r.doc.layers.find((l) => l.name === 'SILVER')).toMatchObject({ color: 4, fill: true });
    const d = draw(1);
    expect(adopt(d, draw(1), items, false).doc).toBe(d);
  });
  it('follows the current block within one drawing', () => {
    expect(radius(adopt(draw(9), draw(1), items, true))).toMatchObject({ r: 9 });
  });
  it('finds layers inside blocks', () => {
    const e = { ...items[0]!, layer: '0' };
    expect(touchesLayer(draw(1), e, new Set(['SILVER']))).toBe(true);
    expect(touchesLayer(draw(1), e, new Set(['MARKS']))).toBe(false);
  });
});

it('parses typed coordinates', () => {
  const base = { x: 1, y: 1 };
  expect(parseInput('2.5,-3', base, base, false)).toEqual({ x: 2.5, y: -3 });
  expect(parseInput('@.5,1e-3', base, base, false)).toEqual({ x: 1.5, y: 1.001 });
  expect(parseInput('@2<90', base, base, false)).toEqual({ x: 1, y: 3 });
  expect(parseInput('5', base, { x: 9, y: 1 }, false)).toEqual({ x: 6, y: 1 });
  expect(parseInput('5', base, base, true)).toBe(5);
  expect(parseInput('abc', base, base, true)).toBeUndefined();
});
