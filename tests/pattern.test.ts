import { describe, expect, it } from 'vitest';
import type { Box, Doc, Entity } from '../src/core/types';
import { bounds, extents, flatten } from '../src/core/entity';
import { MAX_COUNT, defineBlock, explode, newDoc } from '../src/core/doc';
import { makeElectrode, type ElectrodeParams } from '../src/pattern/electrode';
import { arraySize, fitCounts, stepRepeat, type StepParams } from '../src/pattern/step';
import { gravurePlate, meshOpening, screenPlate, seamlessPitch } from '../src/pattern/plates';
import { area, offsetShapes, printedArea, region, subtract, toEntities, unite } from '../src/pattern/polygon';
import { cellSource, gravureCells } from '../src/pattern/cells';

const base: ElectrodeParams = { shape: 'rect', length: 1.2, width: 0.6, cornerRadius: 0, leadLength: 0.2, leadWidth: 0.3, lineWidth: 0.1, gap: 0.15 };
const areaOf = (e: Entity): number => area(region([e]));
const rect = (x0: number, y0: number, x1: number, y1: number): Entity => ({
  type: 'polyline', layer: 'PATTERN', closed: true, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
});

describe('electrode', () => {
  it.each([
    ['rect', 1.2, 0.6, 0.72],
    ['lead', 1.4, 0.6, 0.78],
    ['through', 1.6, 0.6, 0.84],
    ['coil', 1.2, 0.6, 0.72 - 0.4 - 0.015],
  ] as const)('%s has the requested size and area', (shape, w, h, a) => {
    const e = makeElectrode({ ...base, shape });
    const b = bounds({}, e);
    expect(b.x1 - b.x0).toBeCloseTo(w, 9);
    expect(b.y1 - b.y0).toBeCloseTo(h, 9);
    expect(b.x0 + b.x1).toBeCloseTo(0, 9);
    expect(areaOf(e)).toBeCloseTo(a, 6);
  });
  it('rounds corners outwards and limits the radius', () => {
    expect(areaOf(makeElectrode({ ...base, cornerRadius: 0.1 }))).toBeCloseTo(0.72 - (4 - Math.PI) * 0.01, 4);
    expect(areaOf(makeElectrode({ ...base, cornerRadius: 9 }))).toBeCloseTo(0.72 - (4 - Math.PI) * 0.09, 3);
    // Outer radius 0.2 with a concentric inner radius 0.1.
    const k = 4 - Math.PI;
    expect(areaOf(makeElectrode({ ...base, shape: 'coil', cornerRadius: 0.2 }))).toBeCloseTo(0.305 - k * 0.04 + k * 0.01, 4);
  });
  it('rejects impossible sizes', () => {
    expect(() => makeElectrode({ ...base, length: 0 })).toThrow();
    expect(() => makeElectrode({ ...base, shape: 'lead', leadWidth: 0.6 })).toThrow();
    expect(() => makeElectrode({ ...base, shape: 'coil', lineWidth: 0.3 })).toThrow();
  });
});

describe('step and repeat', () => {
  const unit: Box = { x0: 0, y0: 0, x1: 1, y1: 0.5 };
  const p: StepParams = { cols: 5, rows: 5, pitchX: 1.5, pitchY: 1, stagger: 'none', offset: 0, turn: false };
  const docWith = (e: Entity[]): Doc => ({ ...defineBlock(newDoc(), 'B', { x: 0, y: 0 }, [rect(0, 0, 1, 0.5)]).doc, entities: e });
  const cells = (e: Entity[]): Box[] => e.flatMap((x) => explode(docWith(e), x)).map((x) => bounds({}, x));

  it.each([
    ['plain', p],
    ['staggered rows', { ...p, stagger: 'rows', offset: 0.75 }],
    ['negative shift', { ...p, stagger: 'rows', offset: -0.75 }],
    ['staggered columns', { ...p, stagger: 'columns', offset: 0.5 }],
    ['turned', { ...p, turn: true }],
  ] as [string, StepParams][])('%s is centred and has the right quantity', (name, q) => {
    const e = stepRepeat('B', q, unit, { x: 10, y: -5 });
    expect(e.reduce((n, x) => n + x.cols * x.rows, 0)).toBe(25);
    expect(e).toHaveLength(name === 'plain' ? 1 : 2);
    const b = extents(docWith(e));
    expect((b.x0 + b.x1) / 2).toBeCloseTo(10, 9);
    expect((b.y0 + b.y1) / 2).toBeCloseTo(-5, 9);
    expect(b.x1 - b.x0).toBeCloseTo(arraySize(q, unit).w, 9);
    expect(b.y1 - b.y0).toBeCloseTo(arraySize(q, unit).h, 9);
  });
  it('turns cells about their own centre, so the gap between rows stays', () => {
    // Base point in the corner of the block: 0.6 mm high cells at a pitch of 0.75 mm.
    const cell: Box = { x0: 0, y0: 0, x1: 1.2, y1: 0.6 };
    const doc = defineBlock(newDoc(), 'B', { x: 0, y: 0 }, [rect(0, 0, 1.2, 0.6)]).doc;
    const list = stepRepeat('B', { ...p, cols: 1, rows: 4, pitchX: 2, pitchY: 0.75, turn: true }, cell, { x: 0, y: 0 })
      .flatMap((x) => explode(doc, x)).map((x) => bounds({}, x)).sort((a, b) => a.y0 - b.y0);
    list.slice(1).forEach((b, i) => expect(b.y0 - list[i]!.y1).toBeCloseTo(0.15, 9));
  });
  it('shifts exactly every second row', () => {
    const list = cells(stepRepeat('B', { ...p, stagger: 'rows', offset: 0.75 }, unit, { x: 0, y: 0 }));
    const rows = [...Map.groupBy(list, (b) => b.y0.toFixed(6))].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, r]) => Math.min(...r.map((b) => b.x0)));
    expect(rows).toHaveLength(5);
    rows.forEach((x, i) => expect(x - rows[0]!).toBeCloseTo(i % 2 ? 0.75 : 0, 9));
  });
  it('fills an area completely but never beyond it', () => {
    for (const stagger of ['none', 'rows', 'columns'] as const) {
      const q = { pitchX: 1.5, pitchY: 1, stagger, offset: 0.4, turn: false };
      const n = fitCounts(q, unit, { w: 10, h: 7.5 });
      const s = arraySize({ ...q, ...n }, unit);
      expect(s.w).toBeLessThanOrEqual(10 + 1e-9);
      expect(s.h).toBeLessThanOrEqual(7.5 + 1e-9);
      expect(s.w + 1.5).toBeGreaterThan(10);
      expect(s.h + 1).toBeGreaterThan(7.5);
    }
    // Turned lines take the same room as plain ones.
    for (const stagger of ['none', 'rows', 'columns'] as const)
      for (const h of [7.5, 7.9, 8.4]) {
        const q = { pitchX: 1.5, pitchY: 1, stagger, offset: 0.4, turn: true };
        const n = fitCounts(q, unit, { w: 10, h });
        const real = (more: Partial<StepParams>): Box => extents(docWith(stepRepeat('B', { ...q, ...n, ...more }, unit, { x: 0, y: 0 })));
        const b = real({});
        expect(b.x1 - b.x0).toBeLessThanOrEqual(10 + 1e-9);
        expect(b.y1 - b.y0).toBeLessThanOrEqual(h + 1e-9);
        const wide = real({ cols: n.cols + 1 });
        const tall = real({ rows: n.rows + 1 });
        expect(wide.x1 - wide.x0).toBeGreaterThan(10);
        expect(tall.y1 - tall.y0).toBeGreaterThan(h);
      }
    expect(() => stepRepeat('B', { ...p, cols: MAX_COUNT + 1 }, unit, { x: 0, y: 0 })).toThrow(/32767/);
    expect(fitCounts(p, unit, { w: 7, h: 4.5 })).toEqual({ cols: 5, rows: 5 });
    expect(() => fitCounts(p, unit, { w: 0.5, h: 9 })).toThrow(/does not fit/);
  });
});

describe('plates', () => {
  it('closes the cylinder pattern at the seam', () => {
    expect(seamlessPitch(400, 420, false) * 420).toBeCloseTo(400, 9);
    expect(() => seamlessPitch(400, 421, true)).toThrow(/even number/);
  });
  it('computes the mesh opening', () => {
    const o = meshOpening(400, 18);
    expect(o.opening).toBeCloseTo(45.5, 9);
    expect(o.ratio).toBeCloseTo((45.5 / 63.5) ** 2, 9);
  });
  const marks = { markSize: 3, markLine: 0.2, markOffset: 5 };
  const screen = { title: 'S', frameW: 320, frameH: 300, barWidth: 25, printW: 150, printH: 140, mesh: 400, wire: 18, emulsion: 5, biasAngle: 22.5, tension: '', ...marks };
  it('draws and validates a screen plate', () => {
    const e = screenPlate(screen);
    const frame = extents(newDoc(), e.filter((x) => x.layer === 'FRAME'));
    expect([frame.x1 - frame.x0, frame.y1 - frame.y0]).toEqual([320, 300]);
    expect(e.filter((x) => x.layer === 'MARKS')).toHaveLength(4);
    expect(() => screenPlate({ ...screen, printW: 290 })).toThrow(/larger than the frame/);
    expect(() => screenPlate({ ...screen, wire: 80 })).toThrow(/thicker/);
    // Opening 270 mm: the area fits, but marks at 137.5 mm would sit on the frame.
    expect(() => screenPlate({ ...screen, printW: 265 })).toThrow(/marks do not fit/);
    expect(screenPlate({ ...screen, printW: 265, markSize: 0 }).length).toBeGreaterThan(0);
  });
  it('draws and validates a gravure plate', () => {
    const g = { title: 'G', circumference: 400, faceWidth: 300, printWidth: 200, cellDepth: 20, cellPitch: 100, wall: 15, method: '', plating: '', ...marks };
    expect(gravurePlate(g).some((x) => x.type === 'text' && x.text.includes('127.324'))).toBe(true);
    expect(() => gravurePlate({ ...g, printWidth: 301 })).toThrow();
    expect(() => gravurePlate({ ...g, printWidth: 295 })).toThrow(/marks/);
  });
});

describe('polygons', () => {
  const size = (e: Entity[]): number[] => {
    const b = extents(newDoc(), e);
    return [b.x0, b.y0, b.x1, b.y1];
  };
  it('biases outlines by micrometres', () => {
    const out = toEntities(offsetShapes([rect(0, 0, 1, 1)], -0.005, 'sharp'), 'PATTERN');
    expect(size(out)).toEqual([0.005, 0.005, 0.995, 0.995]);
    const grown = toEntities(offsetShapes([rect(0, 0, 1, 1)], 0.1, 'round'), 'PATTERN');
    expect(areaOf(grown[0]!)).toBeCloseTo(1 + 0.4 + Math.PI * 0.01, 3);
  });
  it('shrinks the metal around a hole as well', () => {
    const ring = toEntities(subtract(rect(0, 0, 4, 4), [rect(1, 1, 3, 3)]), 'PATTERN');
    expect(ring).toHaveLength(1);
    expect(ring[0]!.type).toBe('hatch');
    expect(area(offsetShapes(ring, -0.1, 'sharp'))).toBeCloseTo(3.8 ** 2 - 2.2 ** 2, 6);
  });
  it('does not let a hatch cancel the outline around it', () => {
    const hatch: Entity = { type: 'hatch', layer: 'PATTERN', solid: true, loops: [[{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }]] };
    expect(area(region([rect(0, 0, 2, 2), hatch]))).toBeCloseTo(4, 9);
    expect(area(region([rect(0, 0, 2, 2), rect(0.5, 0.5, 1, 1)]))).toBeCloseTo(3.75, 9);
  });
  it('unites overlapping shapes', () => {
    expect(area(unite([rect(0, 0, 2, 1), rect(1, 0, 3, 1)]))).toBeCloseTo(3, 9);
  });
  it('keeps a hole that touches an edge of the outline', () => {
    const diamond: Entity = { type: 'polyline', layer: 'PATTERN', closed: true, pts: [{ x: 1.3, y: 0 }, { x: 1.8, y: 0.5 }, { x: 1.3, y: 1 }, { x: 0.8, y: 0.5 }] };
    const cut = subtract(rect(0, 0, 3, 2), [diamond]);
    expect(area(region(toEntities(cut, 'PATTERN')))).toBeCloseTo(5.5, 6);
    // The same on a slanted edge, where the contact point is rounded.
    const loops = [[{ x: 0, y: 0 }, { x: 3, y: 1 }, { x: 0, y: 4 }], [{ x: 1, y: 0.333333 }, { x: 0.5, y: 1 }, { x: 1, y: 1.5 }]];
    expect(toEntities(loops, 'PATTERN')).toMatchObject([{ type: 'hatch', loops }]);
  });
  it('reports printed area for every copy', () => {
    const r = defineBlock(newDoc(), 'B', { x: 0, y: 0 }, [rect(0, 0, 1, 0.5)]);
    const q: StepParams = { cols: 300, rows: 200, pitchX: 2, pitchY: 1, stagger: 'rows', offset: 1, turn: true };
    const doc = { ...r.doc, entities: stepRepeat('B', q, { x0: 0, y0: 0, x1: 1, y1: 0.5 }, { x: 0, y: 0 }) };
    expect(printedArea(doc, doc.entities).get('PATTERN')).toEqual({ area: expect.closeTo(30000, 6), shapes: 60000 });
  });
});

describe('gravure cells', () => {
  const pattern = region([rect(0, 0, 2, 1)]);
  const p = { shape: 'square', pitch: 0.1, wall: 0.02, angle: 0, rim: 0, minShare: 0 } as const;
  it.each(['square', 'hex', 'stripe'] as const)('%s cells stay inside and keep the wall', (shape) => {
    const r = gravureCells(pattern, { ...p, shape, angle: 0.5 });
    const all = r.cells.flat();
    for (const q of all) expect(q.x >= -1e-6 && q.x <= 2 + 1e-6 && q.y >= -1e-6 && q.y <= 1 + 1e-6).toBe(true);
    const ideal = shape === 'stripe' ? 0.8 : 0.64;
    expect(r.openRatio).toBeGreaterThan(ideal - 0.03);
    expect(r.openRatio).toBeLessThan(ideal + 0.03);
  });
  it('keeps the outline wall and drops slivers', () => {
    const rim = gravureCells(pattern, { ...p, rim: 0.05 }).cells.flat();
    expect(Math.min(...rim.map((q) => q.x))).toBeGreaterThanOrEqual(0.05 - 1e-6);
    const some = gravureCells(pattern, { ...p, angle: 0.5, minShare: 0.5 }).cells;
    for (const c of some) expect(area([c])).toBeGreaterThanOrEqual(0.0032 - 1e-9);
  });
  it('keeps a small hole inside one cell', () => {
    const q = { ...p, minShare: 0.1 };
    const full = gravureCells(pattern, q);
    const hole = gravureCells(region([rect(0, 0, 2, 1), rect(0.99, 0.49, 1.01, 0.51)]), q);
    expect(hole.count).toBe(full.count);
    expect(area(full.cells) - area(hole.cells)).toBeCloseTo(0.0004, 7);
    expect(area(region(toEntities(hole.cells, 'CELLS')))).toBeCloseTo(area(hole.cells), 7);
  });
  it('uses the outline again when cells already exist', () => {
    const outline = { ...rect(0, 0, 2, 1), layer: 'OUTLINE' };
    const first = toEntities(gravureCells(pattern, p).cells, 'CELLS');
    expect(cellSource([...first, outline])).toEqual([outline]);
    expect(() => cellSource(first)).toThrow(/original outline/);
  });
  it('validates input', () => {
    expect(() => gravureCells(pattern, { ...p, wall: 0.1 })).toThrow();
    expect(() => gravureCells(pattern, { ...p, pitch: 0.001, wall: 0.0001 })).toThrow(/More than/);
  });
});

it('keeps flattened curves within tolerance', () => {
  const [l] = flatten({ type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 1 }, 1e-4);
  const a = l!.pts[0]!;
  const b = l!.pts[1]!;
  expect(1 - Math.hypot((a.x + b.x) / 2, (a.y + b.y) / 2)).toBeLessThanOrEqual(1.0001e-4);
});
