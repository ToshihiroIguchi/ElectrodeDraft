import type { Box, Entity, InsertEntity, Pt } from '../core/types';
import { blockBounds, bounds, extents, isClosedShape } from '../core/entity';
import { blockUses, countInstances, defineBlock, ensureLayers, makeInsert, touchesLayer, transformAll } from '../core/doc';
import { boxesTouch, fmt, isEmpty, rad, scaling } from '../core/geom';
import { keep } from '../core/text';
import { makeElectrode, type ElectrodeParams } from '../pattern/electrode';
import { arraySize, fitCounts, stepRepeat, type StepParams } from '../pattern/step';
import { gravurePlate, meshOpening, screenPlate, seamlessPitch, type GravureParams, type ScreenParams } from '../pattern/plates';
import { offsetShapes, printedArea, region, subtract, toEntities, unite, type Corner } from '../pattern/polygon';
import { filterDoc } from '../io/pdf';
import { cellSource, gravureCells, type CellShape } from '../pattern/cells';
import type { Store } from './store';
import { openForm, openTable, type Field, type Values } from './dialog';
import type { CanvasView } from './canvas';

const num = (v: Values, k: string): number => v[k] as number;
const SELECTION = '\u0000selection';

/** A single, unscaled, unrotated block reference can be repeated as it is. */
const plainInsert = (e: Entity | undefined): e is InsertEntity =>
  e?.type === 'insert' && e.cols === 1 && e.rows === 1 && e.sx === 1 && e.sy === 1 && e.rot === 0;

interface Source {
  field: Field;
  /** Bounds of one cell relative to its base point. */
  cell: (choice: string) => Box;
  /** Create the block when needed and run the array builder; the selection is replaced. */
  place: (choice: string, build: (block: string, cell: Box) => InsertEntity[]) => void;
}
function patternSource(store: Store): Source {
  const selected = [...store.selection];
  const only = selected.length === 1 ? selected[0] : undefined;
  const single = plainInsert(only) ? only : undefined;
  const names = Object.keys(store.doc.blocks).filter(
    (n) => store.doc.blocks[n]!.entities.length && (store.space === null || !blockUses(store.doc, n, store.space)),
  );
  const options: [string, string][] = names.map((n) => [n, `Block: ${keep(n)}`]);
  if (selected.length && !single) options.unshift([SELECTION, `Selected objects (${selected.length}) as new block`]);
  if (!options.length) throw new Error('Draw or select a pattern first, for example with "Electrode".');
  const rel = (b: Box, o: Pt): Box => ({ x0: b.x0 - o.x, y0: b.y0 - o.y, x1: b.x1 - o.x, y1: b.y1 - o.y });
  const center = (): Pt => {
    const b = extents(store.doc, selected);
    return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
  };
  const cell = (choice: string): Box =>
    choice === SELECTION ? rel(extents(store.doc, selected), center()) : rel(blockBounds(store.doc.blocks, choice), store.doc.blocks[choice]!.base);
  return {
    field: { key: 'block', label: 'Pattern', type: 'select', options, value: single && names.includes(single.block) ? single.block : options[0]![0] },
    cell,
    place: (choice, build) => {
      let doc = store.doc;
      let block = choice;
      const c = cell(choice);
      if (choice === SELECTION) {
        const r = defineBlock(doc, 'UNIT', center(), selected);
        doc = r.doc;
        block = r.name;
      }
      const made = build(block, c);
      const drop = new Set<Entity>(choice === SELECTION ? selected : single && single.block === choice ? [single] : []);
      doc = ensureLayers(doc, ['PATTERN']);
      store.setEntities([...store.entities.filter((e) => !drop.has(e)), ...made], made, doc);
    },
  };
}

const gaps = (p: StepParams, c: Box): string => {
  const out: string[] = [];
  const gx = p.pitchX - (c.x1 - c.x0);
  const gy = p.pitchY - (c.y1 - c.y0);
  if (p.cols > 1) out.push(`gap X ${fmt(gx, 4)} mm`);
  if (p.rows > 1) out.push(`gap Y ${fmt(gy, 4)} mm`);
  const clash = (p.cols > 1 && gx < 0) || (p.rows > 1 && gy < 0);
  return out.join(', ') + (clash ? '. Warning: neighbouring patterns may overlap.' : '');
};

export function electrodeDialog(store: Store, canvas: CanvasView): void {
  const shape = (...s: string[]) => (v: Values): boolean => s.includes(String(v['shape']));
  const params = (v: Values): ElectrodeParams => ({
    shape: v['shape'] as ElectrodeParams['shape'],
    length: num(v, 'length'), width: num(v, 'width'), cornerRadius: num(v, 'radius'),
    leadLength: num(v, 'leadLength'), leadWidth: num(v, 'leadWidth'), lineWidth: num(v, 'lineWidth'), gap: num(v, 'gap'),
  });
  openForm({
    title: 'Electrode',
    intro: 'Creates one electrode as a block. Repeat it with Step & Repeat or Cylinder Layout.',
    submit: 'Create electrode',
    remember: true,
    fields: [
      { key: 'name', label: 'Block name', type: 'text', value: 'ELECTRODE' },
      { key: 'shape', label: 'Shape', type: 'select', options: [['rect', 'Rectangle'], ['lead', 'Body with one lead'], ['through', 'Body with two leads (feedthrough)'], ['coil', 'Open coil turn (inductor)']] },
      { key: 'length', label: 'Length (X)', type: 'number', value: 1.2, unit: 'mm' },
      { key: 'width', label: 'Width (Y)', type: 'number', value: 0.6, unit: 'mm' },
      { key: 'radius', label: 'Corner radius', type: 'number', value: 0, unit: 'mm' },
      { key: 'leadLength', label: 'Lead length', type: 'number', value: 0.2, unit: 'mm', showIf: shape('lead', 'through') },
      { key: 'leadWidth', label: 'Lead width', type: 'number', value: 0.4, unit: 'mm', showIf: shape('lead', 'through') },
      { key: 'lineWidth', label: 'Line width', type: 'number', value: 0.1, unit: 'mm', showIf: shape('coil') },
      { key: 'gap', label: 'Opening', type: 'number', value: 0.15, unit: 'mm', showIf: shape('coil') },
    ],
    summary: (v) => {
      const b = bounds({}, makeElectrode(params(v)));
      return `Overall size ${fmt(b.x1 - b.x0, 4)} x ${fmt(b.y1 - b.y0, 4)} mm.`;
    },
    onSubmit: (v) => {
      const e = makeElectrode(params(v));
      const r = defineBlock(ensureLayers(store.doc, ['PATTERN']), String(v['name']) || 'ELECTRODE', { x: 0, y: 0 }, [e]);
      const empty = !store.entities.length;
      store.add([makeInsert(r.name, { x: 0, y: 0 })], true, r.doc);
      if (empty) canvas.zoomExtents();
    },
  });
}

export function stepDialog(store: Store, canvas: CanvasView): void {
  const src = patternSource(store);
  const c0 = src.cell(String(src.field.value));
  const pitch = (size: number): number => Number(((size || 1) * 1.25).toPrecision(3));
  const byArea = (v: Values): boolean => v['mode'] === 'area';
  const staggered = (v: Values): boolean => v['stagger'] !== 'none';
  const params = (v: Values): StepParams => {
    const base = {
      pitchX: num(v, 'pitchX'), pitchY: num(v, 'pitchY'), stagger: v['stagger'] as StepParams['stagger'],
      offset: staggered(v) ? num(v, 'offset') : 0, turn: Boolean(v['turn']),
    };
    if (!byArea(v)) return { ...base, cols: num(v, 'cols'), rows: num(v, 'rows') };
    return { ...base, ...fitCounts(base, src.cell(String(v['block'])), { w: num(v, 'areaW'), h: num(v, 'areaH') }) };
  };
  const center = (v: Values): Pt => ({ x: num(v, 'x'), y: num(v, 'y') });
  openForm({
    title: 'Step & Repeat',
    intro: 'Repeats a pattern on a grid. The copies stay linked: editing the block changes all of them.',
    submit: 'Create array',
    remember: false,
    fields: [
      src.field,
      { key: 'mode', label: 'Quantity', type: 'select', options: [['count', 'Columns and rows'], ['area', 'Fill an area']] },
      { key: 'cols', label: 'Columns (X)', type: 'int', value: 10, showIf: (v) => !byArea(v) },
      { key: 'rows', label: 'Rows (Y)', type: 'int', value: 10, showIf: (v) => !byArea(v) },
      { key: 'areaW', label: 'Area width', type: 'number', value: 150, unit: 'mm', showIf: byArea },
      { key: 'areaH', label: 'Area height', type: 'number', value: 150, unit: 'mm', showIf: byArea },
      { key: 'pitchX', label: 'X pitch', type: 'number', value: pitch(c0.x1 - c0.x0), unit: 'mm' },
      { key: 'pitchY', label: 'Y pitch', type: 'number', value: pitch(c0.y1 - c0.y0), unit: 'mm' },
      { key: 'stagger', label: 'Stagger', type: 'select', options: [['none', 'None'], ['rows', 'Shift every second row'], ['columns', 'Shift every second column']] },
      { key: 'offset', label: 'Shift', type: 'number', value: pitch(c0.x1 - c0.x0) / 2, unit: 'mm', showIf: staggered },
      { key: 'turn', label: 'Turn alternate lines 180°', type: 'check' },
      { key: 'x', label: 'Centre X', type: 'number', value: 0, unit: 'mm' },
      { key: 'y', label: 'Centre Y', type: 'number', value: 0, unit: 'mm' },
    ],
    summary: (v) => {
      const p = params(v);
      const c = src.cell(String(v['block']));
      stepRepeat('check', p, c, center(v));
      const s = arraySize(p, c);
      return `${p.cols} x ${p.rows} = ${(p.cols * p.rows).toLocaleString('en-US')} patterns, overall ${fmt(s.w, 4)} x ${fmt(s.h, 4)} mm, ${gaps(p, c) || 'single pattern'}`;
    },
    onSubmit: (v) => {
      src.place(String(v['block']), (b, c) => stepRepeat(b, params(v), c, center(v)));
      canvas.zoomExtents();
    },
  });
}

export function cylinderDialog(store: Store, canvas: CanvasView): void {
  const src = patternSource(store);
  const c0 = src.cell(String(src.field.value));
  const params = (v: Values): StepParams => {
    const alternate = Boolean(v['stagger']) || Boolean(v['turn']);
    return {
      cols: num(v, 'cols'), rows: num(v, 'around'), pitchX: num(v, 'pitchX'),
      pitchY: seamlessPitch(num(v, 'circumference'), num(v, 'around'), alternate),
      stagger: v['stagger'] ? 'rows' : 'none', offset: v['stagger'] ? num(v, 'offset') : 0, turn: Boolean(v['turn']),
    };
  };
  const px = Number(((c0.x1 - c0.x0 || 1) * 1.25).toPrecision(3));
  openForm({
    title: 'Cylinder Layout',
    intro: 'Repeats a pattern on a developed gravure cylinder. The pitch around the cylinder (Y) is the circumference divided by a whole number, so the pattern closes without a seam.',
    submit: 'Create layout',
    fields: [
      src.field,
      { key: 'circumference', label: 'Circumference', type: 'number', value: 400, unit: 'mm' },
      { key: 'around', label: 'Repeats around (Y)', type: 'int', value: Math.max(2, 2 * Math.floor(400 / ((c0.y1 - c0.y0 || 1) * 1.25) / 2)) },
      { key: 'cols', label: 'Columns across (X)', type: 'int', value: 20 },
      { key: 'pitchX', label: 'X pitch', type: 'number', value: px, unit: 'mm' },
      { key: 'stagger', label: 'Shift every second row', type: 'check' },
      { key: 'offset', label: 'Shift', type: 'number', value: px / 2, unit: 'mm', showIf: (v) => Boolean(v['stagger']) },
      { key: 'turn', label: 'Turn alternate rows 180°', type: 'check' },
    ],
    summary: (v) => {
      const p = params(v);
      const c = src.cell(String(v['block']));
      stepRepeat('check', p, c, { x: 0, y: 0 });
      return `Y pitch ${fmt(p.pitchY, 6)} mm, ${(p.cols * p.rows).toLocaleString('en-US')} patterns, width ${fmt(arraySize(p, c).w, 4)} mm, ${gaps(p, c)}`;
    },
    onSubmit: (v) => {
      src.place(String(v['block']), (b, c) => stepRepeat(b, params(v), c, { x: 0, y: 0 }));
      canvas.zoomExtents();
    },
  });
}

/** Plate outlines belong in model space and are replaced as a whole when generated again. */
function addPlate(store: Store, canvas: CanvasView, entities: Entity[]): void {
  canvas.cancel();
  if (store.space !== null) store.enter(null);
  const doc = { ...store.doc, entities: store.doc.entities.filter((e) => !e.plate) };
  store.add(entities.map((e) => ({ ...e, plate: true })), false, doc);
  canvas.zoomExtents();
}
const plateNote = (store: Store): string => (store.doc.entities.some((e) => e.plate) ? '\nThe existing plate drawing will be replaced.' : '');
const markFields: Field[] = [
  { key: 'markSize', label: 'Mark size (0 = none)', type: 'number', value: 3, unit: 'mm' },
  { key: 'markLine', label: 'Mark line width', type: 'number', value: 0.2, unit: 'mm' },
  { key: 'markOffset', label: 'Mark distance', type: 'number', value: 5, unit: 'mm', hint: 'From the print area edge to the mark centre.' },
];
const spec = <T>(v: Values): T => v as unknown as T;

export function screenDialog(store: Store, canvas: CanvasView): void {
  openForm({
    title: 'Screen Plate',
    intro: 'Adds frame, print area, alignment marks and a specification list, centred on the origin.',
    submit: 'Add plate',
    remember: true,
    fields: [
      { key: 'title', label: 'Plate name', type: 'text', value: 'SCREEN-001' },
      { key: 'frameW', label: 'Frame width', type: 'number', value: 320, unit: 'mm' },
      { key: 'frameH', label: 'Frame height', type: 'number', value: 320, unit: 'mm' },
      { key: 'barWidth', label: 'Frame bar width', type: 'number', value: 25, unit: 'mm' },
      { key: 'printW', label: 'Print area width', type: 'number', value: 150, unit: 'mm' },
      { key: 'printH', label: 'Print area height', type: 'number', value: 150, unit: 'mm' },
      { key: 'mesh', label: 'Mesh count', type: 'number', value: 400, unit: '/inch' },
      { key: 'wire', label: 'Wire diameter', type: 'number', value: 18, unit: 'µm' },
      { key: 'emulsion', label: 'Emulsion thickness', type: 'number', value: 5, unit: 'µm' },
      { key: 'biasAngle', label: 'Bias angle', type: 'number', value: 22.5, unit: 'deg' },
      { key: 'tension', label: 'Tension', type: 'text', value: '' },
      ...markFields,
    ],
    summary: (v) => {
      screenPlate(spec<ScreenParams>(v));
      const o = meshOpening(num(v, 'mesh'), num(v, 'wire'));
      return `Mesh opening ${fmt(o.opening, 1)} µm, open area ${fmt(o.ratio * 100, 1)} %.${plateNote(store)}`;
    },
    onSubmit: (v) => addPlate(store, canvas, screenPlate(spec<ScreenParams>(v))),
  });
}

export function gravureDialog(store: Store, canvas: CanvasView): void {
  openForm({
    title: 'Gravure Plate',
    intro: 'Adds the developed cylinder surface with marks and a specification list. X is the cylinder axis, Y the circumference.',
    submit: 'Add plate',
    remember: true,
    fields: [
      { key: 'title', label: 'Plate name', type: 'text', value: 'GRAVURE-001' },
      { key: 'circumference', label: 'Circumference', type: 'number', value: 400, unit: 'mm' },
      { key: 'faceWidth', label: 'Face width', type: 'number', value: 300, unit: 'mm' },
      { key: 'printWidth', label: 'Print width', type: 'number', value: 200, unit: 'mm' },
      { key: 'cellDepth', label: 'Cell depth', type: 'number', value: 20, unit: 'µm' },
      { key: 'cellPitch', label: 'Cell pitch', type: 'number', value: 100, unit: 'µm' },
      { key: 'wall', label: 'Wall width', type: 'number', value: 15, unit: 'µm' },
      { key: 'method', label: 'Engraving method', type: 'text', value: 'LASER / ETCHING' },
      { key: 'plating', label: 'Plating', type: 'text', value: 'Cu + Cr' },
      ...markFields,
    ],
    summary: (v) => {
      gravurePlate(spec<GravureParams>(v));
      return `Cylinder diameter ${fmt(num(v, 'circumference') / Math.PI, 4)} mm.${plateNote(store)}`;
    },
    onSubmit: (v) => addPlate(store, canvas, gravurePlate(spec<GravureParams>(v))),
  });
}

interface ShapeTarget {
  entities: Entity[];
  label: string;
  /** Replace the shapes; in a block this changes every copy. */
  apply: (result: Entity[]) => void;
}
/** Closed shapes to work on: selected outlines, or those inside the one selected block. */
function shapeTarget(store: Store): ShapeTarget {
  const selected = [...store.selection];
  const only = selected.length === 1 ? selected[0] : undefined;
  if (only?.type === 'insert' || (selected.length > 1 && selected.every((e) => e.type === 'insert' && e.block === (selected[0] as InsertEntity).block))) {
    const name = (selected[0] as InsertEntity).block;
    const block = store.doc.blocks[name]!;
    const shapes = block.entities.filter(isClosedShape);
    if (!shapes.length) throw new Error(`Block "${keep(name)}" has no closed outline of its own. Edit the nested block instead.`);
    return {
      entities: shapes,
      label: `Applies to block "${keep(name)}" and therefore to all of its copies.`,
      apply: (result) => {
        const drop = new Set(shapes);
        const entities = [...block.entities.filter((e) => !drop.has(e)), ...result];
        const doc = ensureLayers(store.doc, result.map((e) => e.layer));
        store.commit({ ...doc, blocks: { ...doc.blocks, [name]: { ...block, entities } } }, store.selection);
      },
    };
  }
  const shapes = selected.filter(isClosedShape);
  if (!shapes.length) throw new Error('Select closed outlines or a block first.');
  return {
    entities: shapes,
    label: `Applies to ${shapes.length} selected outline(s).`,
    apply: (result) => {
      const drop = new Set<Entity>(shapes);
      const doc = ensureLayers(store.doc, result.map((e) => e.layer));
      store.setEntities([...store.entities.filter((e) => !drop.has(e)), ...result], result, doc);
    },
  };
}
const byLayer = (entities: Entity[]): Map<string, Entity[]> => Map.groupBy(entities, (e) => e.layer);

export function biasDialog(store: Store): void {
  const t = shapeTarget(store);
  const run = (v: Values): Entity[] =>
    [...byLayer(t.entities)].flatMap(([layer, list]) => {
      const out: Entity[] = toEntities(offsetShapes(list, num(v, 'delta') / 1000, v['corner'] as Corner), layer, list[0]!.color);
      return list.every((e) => e.plate) ? out.map((e) => ({ ...e, plate: true })) : out;
    });
  openForm({
    title: 'Line Width Bias',
    intro: `Grows or shrinks outlines to compensate for paste spread or plate making. ${t.label}`,
    submit: 'Apply bias',
    remember: true,
    fields: [
      { key: 'delta', label: 'Offset per side', type: 'number', value: -5, unit: 'µm', hint: 'Negative values shrink the pattern.' },
      { key: 'corner', label: 'Corners', type: 'select', options: [['sharp', 'Sharp'], ['round', 'Round']] },
    ],
    summary: (v) => {
      const before = extents(store.doc, t.entities);
      const after = extents(store.doc, run(v));
      if (isEmpty(after)) throw new Error('The pattern would disappear.');
      const s = (b: Box): string => `${fmt(b.x1 - b.x0, 4)} x ${fmt(b.y1 - b.y0, 4)} mm`;
      return `Overall size ${s(before)} → ${s(after)}.`;
    },
    onSubmit: (v) => t.apply(run(v)),
  });
}

export function cellsDialog(store: Store): void {
  const t = shapeTarget(store);
  const shapes = cellSource(t.entities);
  // Cells of an earlier run that are not selected would stay and overlap the new ones.
  const area = extents(store.doc, shapes);
  const direct = shapes.every((s) => store.selection.has(s));
  if (direct && store.entities.some((e) => e.layer === 'CELLS' && isClosedShape(e) && !store.selection.has(e) && boxesTouch(bounds({}, e), area)))
    throw new Error('This outline already has cells. Select them together with the outline to replace them.');
  const source = region(shapes);
  const run = (v: Values) =>
    gravureCells(source, {
      shape: v['shape'] as CellShape, pitch: num(v, 'pitch') / 1000, wall: num(v, 'wall') / 1000, angle: rad(num(v, 'angle')),
      rim: num(v, 'rim') / 1000, minShare: num(v, 'min') / 100,
    });
  openForm({
    title: 'Gravure Cells',
    intro: `Divides the pattern into engraved cells separated by walls. ${t.label}`,
    submit: 'Create cells',
    remember: true,
    fields: [
      { key: 'shape', label: 'Cell shape', type: 'select', options: [['square', 'Square'], ['hex', 'Hexagon'], ['stripe', 'Stripe']] },
      { key: 'pitch', label: 'Cell pitch', type: 'number', value: 100, unit: 'µm' },
      { key: 'wall', label: 'Wall width', type: 'number', value: 15, unit: 'µm' },
      { key: 'angle', label: 'Angle', type: 'number', value: 45, unit: 'deg' },
      { key: 'rim', label: 'Wall along outline', type: 'number', value: 0, unit: 'µm' },
      { key: 'min', label: 'Drop cells smaller than', type: 'number', value: 10, unit: '% of a cell' },
      { key: 'keep', label: 'Keep outline on layer OUTLINE', type: 'check', value: true },
    ],
    summary: (v) => {
      const r = run(v);
      return `${r.count.toLocaleString('en-US')} cells per pattern, cell area ratio ${fmt(r.openRatio * 100, 1)} %.`;
    },
    onSubmit: (v) => {
      const r = run(v);
      if (!r.count) throw new Error('No cell fits into the pattern.');
      const outline = v['keep'] ? shapes.map((e): Entity => ({ ...e, layer: 'OUTLINE' })) : [];
      t.apply([...toEntities(r.cells, 'CELLS'), ...outline]);
    },
  });
}

export function compensateDialog(store: Store): void {
  const filled = new Set(store.doc.layers.filter((l) => l.fill).map((l) => l.name));
  const scope: [string, string][] = [['printed', 'Everything on filled layers'], ['all', 'Everything']];
  if (store.selection.size) scope.unshift(['selection', `Selected objects (${store.selection.size})`]);
  const targets = (v: Values): Entity[] =>
    v['scope'] === 'selection' ? [...store.selection] : v['scope'] === 'all' ? store.entities : store.entities.filter((e) => touchesLayer(store.doc, e, filled));
  const factor = (v: Values, k: string): number => {
    const f = 1 + num(v, k) / 100;
    if (!(f > 0)) throw new Error('The correction must be larger than -100 %.');
    return f;
  };
  openForm({
    title: 'Dimensional Compensation',
    intro: 'Scales X and Y separately about the origin to compensate for stretch or shrinkage of sheet, screen or film.',
    submit: 'Apply',
    remember: true,
    fields: [
      { key: 'scope', label: 'Apply to', type: 'select', options: scope },
      { key: 'x', label: 'X correction', type: 'number', value: 0.1, unit: '%' },
      { key: 'y', label: 'Y correction', type: 'number', value: 0, unit: '%' },
    ],
    summary: (v) => {
      const list = targets(v);
      if (!list.length) throw new Error('There are no objects in this scope.');
      const b = extents(store.doc, list);
      const w = b.x1 - b.x0;
      const h = b.y1 - b.y0;
      return `Factors X ${fmt(factor(v, 'x'), 8)}, Y ${fmt(factor(v, 'y'), 8)}. Overall ${fmt(w, 4)} x ${fmt(h, 4)} → ${fmt(w * factor(v, 'x'), 4)} x ${fmt(h * factor(v, 'y'), 4)} mm.`;
    },
    onSubmit: (v) => {
      const list = targets(v);
      const out = transformAll(list, scaling(factor(v, 'x'), factor(v, 'y')));
      store.replace(new Map(list.map((e, i) => [e, [out[i]!]])));
    },
  });
}

export function shiftDialog(store: Store): void {
  if (store.ghost) {
    store.ghost = null;
    store.changed();
    return;
  }
  const one = store.entities.find((e): e is InsertEntity => e.type === 'insert' && e.cols > 1);
  openForm({
    title: 'Layer Shift Preview',
    intro: 'Shows a second copy of the pattern, shifted like the next printed sheet in the stack. Nothing is added to the drawing. Use the button again to turn it off.',
    submit: 'Show',
    remember: true,
    fields: [
      { key: 'dx', label: 'Shift X', type: 'number', value: one ? Number(fmt(Math.abs(one.dx) / 2, 6)) : 0.5, unit: 'mm' },
      { key: 'dy', label: 'Shift Y', type: 'number', value: 0, unit: 'mm' },
    ],
    onSubmit: (v) => {
      store.ghost = { dx: num(v, 'dx'), dy: num(v, 'dy') };
      store.changed();
    },
  });
}

export function reportDialog(store: Store): void {
  const areas = printedArea(store.doc, store.entities);
  const filled = store.doc.layers.filter((l) => l.fill).map((l) => l.name);
  const rows = [...areas].map(([layer, r]) => {
    const b = extents(filterDoc({ ...store.doc, entities: store.entities }, () => true, (l) => l.name === layer));
    const size = isEmpty(b) ? '-' : keep(`${fmt(b.x1 - b.x0, 4)} x ${fmt(b.y1 - b.y0, 4)}`);
    const cover = isEmpty(b) || !(b.x1 - b.x0) || !(b.y1 - b.y0) ? '-' : `${fmt((100 * r.area) / ((b.x1 - b.x0) * (b.y1 - b.y0)), 2)} %`;
    return [keep(layer), r.shapes.toLocaleString('en-US'), fmt(r.area, 4), size, cover];
  });
  const counts = store.space === null ? [...countInstances(store.doc)].map(([n, c]) => `${keep(n)}: ${c.toLocaleString('en-US')}`).join(', ') : '';
  if (!rows.length) throw new Error(`No closed shapes on filled layers (${filled.map(keep).join(', ') || 'none'}).`);
  openTable(
    'Pattern Report',
    ['Layer', 'Closed shapes', 'Printed area (mm²)', 'Extents (mm)', 'Coverage'],
    rows,
    counts ? `Block copies: ${counts}.` : '',
  );
}

export function combine(store: Store, mode: 'unite' | 'subtract'): void {
  const shapes = [...store.selection].filter(isClosedShape);
  if (shapes.length < 2) throw new Error('Select at least two closed outlines.');
  const ordered = store.entities.filter((e) => shapes.includes(e));
  const first = ordered[0]!;
  const paths = mode === 'unite' ? unite(ordered) : subtract(first, ordered.slice(1));
  const out = toEntities(paths, first.layer, first.color);
  if (!out.length) throw new Error('Nothing would be left.');
  const drop = new Set(ordered);
  store.setEntities([...store.entities.filter((e) => !drop.has(e)), ...out], out);
}

export function makeBlockDialog(store: Store): void {
  const list = [...store.selection];
  if (!list.length) throw new Error('Select the objects for the block first.');
  const b = extents(store.doc, list);
  openForm({
    title: 'Make Block',
    intro: `Combines ${list.length} object(s) into a block with its base point at the centre.`,
    submit: 'Make block',
    fields: [{ key: 'name', label: 'Block name', type: 'text', value: 'UNIT' }],
    onSubmit: (v) => {
      const base = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
      const r = defineBlock(store.doc, String(v['name']) || 'UNIT', base, list);
      const e = makeInsert(r.name, base, { layer: list[0]!.layer });
      const drop = new Set(list);
      store.setEntities([...store.entities.filter((x) => !drop.has(x)), e], [e], r.doc);
    },
  });
}
