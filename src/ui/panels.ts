import type { Entity, InsertEntity, Layer, LineType } from '../core/types';
import { blockBounds, bounds } from '../core/entity';
import { aciHex } from '../core/color';
import { MAX_COUNT, blockUses, cleanName, countInstances, makeInsert, makeLayer } from '../core/doc';
import { deg, fmt, isEmpty, rad } from '../core/geom';
import { keep } from '../core/text';
import type { Store } from './store';
import type { CanvasView } from './canvas';
import { el, openForm, option, rich } from './dialog';
import { placeTool } from './tools';

type Guard = (fn: () => void) => () => void;

const button = (label: string, title: string, onclick: () => void, cls = ''): HTMLButtonElement =>
  el('button', { type: 'button', title, onclick, class: cls }, label);

// ---- properties ------------------------------------------------------------
interface Prop {
  label: string;
  value: string;
  unit?: string;
  text?: boolean;
  set?: (v: number, raw: string) => Entity;
}
const positive = (v: number): number => {
  if (!(v > 0)) throw new Error('The value must be greater than zero.');
  return v;
};
const count = (v: number): number => {
  if (!Number.isInteger(v) || v < 1 || v > MAX_COUNT) throw new Error(`Enter a whole number from 1 to ${MAX_COUNT}.`);
  return v;
};
const nonZero = (v: number): number => {
  if (!v) throw new Error('The scale cannot be zero.');
  return v;
};

function propsOf(store: Store, e: Entity): Prop[] {
  const f = (v: number): string => fmt(v, 6);
  const mm = (label: string, v: number, set: (v: number) => Entity): Prop => ({ label, value: f(v), unit: 'mm', set });
  const pt = <K extends string>(label: string, key: K, x: Entity & Record<K, { x: number; y: number }>): Prop[] => [
    mm(`${label} X`, x[key].x, (v) => ({ ...x, [key]: { ...x[key], x: v } })),
    mm(`${label} Y`, x[key].y, (v) => ({ ...x, [key]: { ...x[key], y: v } })),
  ];
  const b = bounds(store.doc.blocks, e);
  const size: Prop[] = isEmpty(b) ? [] : [{ label: 'Extents', value: keep(`${fmt(b.x1 - b.x0, 5)} x ${fmt(b.y1 - b.y0, 5)}`), unit: 'mm' }];
  switch (e.type) {
    case 'line':
      return [...pt('Start', 'p1', e), ...pt('End', 'p2', e), { label: 'Length', value: f(Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y)), unit: 'mm' }];
    case 'circle':
      return [...pt('Centre', 'c', e), mm('Radius', e.r, (v) => ({ ...e, r: positive(v) }))];
    case 'arc':
      return [
        ...pt('Centre', 'c', e), mm('Radius', e.r, (v) => ({ ...e, r: positive(v) })),
        { label: 'Start angle', value: f(deg(e.a0)), unit: 'deg', set: (v) => ({ ...e, a0: rad(v) }) },
        { label: 'End angle', value: f(deg(e.a1)), unit: 'deg', set: (v) => ({ ...e, a1: rad(v) }) },
      ];
    case 'ellipse':
      return [...pt('Centre', 'c', e), ...size];
    case 'text':
      return [
        { label: 'Text', value: e.text.replaceAll('\n', '\\n'), text: true, set: (_, raw) => ({ ...e, text: raw.replaceAll('\\n', '\n') }) },
        ...pt('Position', 'p', e), mm('Height', e.h, (v) => ({ ...e, h: positive(v) })),
        { label: 'Rotation', value: f(deg(e.rot)), unit: 'deg', set: (v) => ({ ...e, rot: rad(v) }) },
      ];
    case 'dim':
      return [
        { label: 'Text (empty = measured)', value: e.text ?? '', text: true, set: (_, raw) => { const { text: _old, ...rest } = e; return raw ? { ...rest, text: raw } : rest; } },
        mm('Text height', e.h, (v) => ({ ...e, h: positive(v) })),
        { label: 'Value factor', value: f(e.factor ?? 1), set: (v) => ({ ...e, factor: positive(v) }) },
      ];
    case 'insert': {
      const c = blockBounds(store.doc.blocks, e.block);
      return [
        { label: 'Block', value: keep(e.block) }, ...pt('Position', 'p', e),
        { label: 'Columns', value: String(e.cols), set: (v) => ({ ...e, cols: count(v) }) },
        { label: 'Rows', value: String(e.rows), set: (v) => ({ ...e, rows: count(v) }) },
        mm('Column pitch', e.dx, (v) => ({ ...e, dx: v })), mm('Row pitch', e.dy, (v) => ({ ...e, dy: v })),
        { label: 'Scale X', value: f(e.sx), set: (v) => ({ ...e, sx: nonZero(v) }) },
        { label: 'Scale Y', value: f(e.sy), set: (v) => ({ ...e, sy: nonZero(v) }) },
        { label: 'Rotation', value: f(deg(e.rot)), unit: 'deg', set: (v) => ({ ...e, rot: rad(v) }) },
        ...(isEmpty(c) ? [] : [{ label: 'Cell size', value: keep(`${fmt((c.x1 - c.x0) * Math.abs(e.sx), 5)} x ${fmt((c.y1 - c.y0) * Math.abs(e.sy), 5)}`), unit: 'mm' }]),
        ...size,
      ];
    }
    case 'point':
      return pt('Position', 'p', e);
    case 'hatch':
      return [{ label: 'Loops', value: String(e.loops.length) }, ...size];
    case 'polyline':
      return [
        { label: 'Closed', value: e.closed ? 'Yes' : 'No' }, ...size,
        ...(e.pts.length <= 40
          ? e.pts.flatMap((p, i): Prop[] => [
              mm(`Vertex ${i + 1} X`, p.x, (v) => ({ ...e, pts: e.pts.map((q, j) => (i === j ? { ...q, x: v } : q)) })),
              mm(`Vertex ${i + 1} Y`, p.y, (v) => ({ ...e, pts: e.pts.map((q, j) => (i === j ? { ...q, y: v } : q)) })),
            ])
          : [{ label: 'Vertices', value: String(e.pts.length) }]),
      ];
  }
}

export function renderProperties(host: HTMLElement, store: Store, guard: Guard): void {
  const sel = [...store.selection];
  host.replaceChildren();
  if (!sel.length) {
    host.append(el('p', { class: 'empty' }, 'Select an object to see and edit its values.'));
    return;
  }
  const first = sel[0]!;
  host.append(el('p', { class: 'kind' }, sel.length === 1 ? first.type : `${sel.length} objects`));
  const layers = el('select', { ariaLabel: 'Layer' }, ...store.doc.layers.map((l) => option(l.name, keep(l.name))));
  const same = sel.every((e) => e.layer === first.layer);
  if (!same) layers.prepend(el('option', { value: '' }, '(mixed)'));
  layers.value = same ? first.layer : '';
  layers.onchange = () => {
    if (layers.value) store.replace(new Map(sel.map((e) => [e, [{ ...e, layer: layers.value }]])));
  };
  host.append(el('div', { class: 'prop' }, el('span', {}, 'Layer'), layers));
  if (sel.length > 1) return;
  for (const p of propsOf(store, first)) {
    const row = el('div', { class: 'prop' }, el('span', {}, p.label));
    if (p.set) {
      const input = el('input', { value: p.value, spellcheck: false, ariaLabel: p.label, class: p.text ? '' : 'num' });
      const set = p.set;
      input.onchange = () => {
        const n = Number(input.value);
        const ok = p.text || (input.value.trim() !== '' && Number.isFinite(n));
        if (!ok) input.value = p.value;
        else guard(() => store.replace(new Map([[first, [set(n, input.value)]]])))();
      };
      row.append(input);
    } else row.append(el('output', {}, ...rich(p.value)));
    row.append(el('span', { class: 'unit', translate: false }, p.unit ?? ''));
    host.append(row);
  }
}

// ---- layers ----------------------------------------------------------------
const COLORS: [string, string][] = [
  ['1', 'Red'], ['2', 'Yellow'], ['3', 'Green'], ['4', 'Cyan'], ['5', 'Blue'], ['6', 'Magenta'], ['7', 'White / black'],
  ['8', 'Dark grey'], ['9', 'Light grey'], ['30', 'Orange'], ['40', 'Amber'], ['140', 'Sky blue'], ['200', 'Violet'],
];

function layerDialog(store: Store, layer: Layer | null): void {
  const color = String(layer?.color ?? 7);
  const options = COLORS.some(([c]) => c === color) ? COLORS : [...COLORS, [color, `Index ${color}`] as [string, string]];
  openForm({
    title: layer ? 'Layer Properties' : 'New Layer',
    submit: layer ? 'Save' : 'Add layer',
    fields: [
      { key: 'name', label: 'Name', type: 'text', value: layer?.name ?? 'LAYER' },
      { key: 'color', label: 'Colour', type: 'select', value: color, options },
      { key: 'ltype', label: 'Line type', type: 'select', value: layer?.ltype ?? 'continuous', options: [['continuous', 'Continuous'], ['dashed', 'Dashed'], ['center', 'Centre line']] },
      { key: 'fill', label: 'Fill closed shapes', type: 'check', value: layer?.fill ?? false, hint: 'Marks the layer as printed area for film output and reports.' },
      { key: 'plot', label: 'Include in PDF', type: 'check', value: layer?.plot ?? true },
    ],
    onSubmit: (v) => {
      const name = cleanName(String(v['name']));
      if (!name) throw new Error('Enter a name.');
      const clash = store.doc.layers.some((l) => l !== layer && l.name.toUpperCase() === name.toUpperCase());
      if (clash) throw new Error('A layer with this name already exists.');
      if (layer?.name === '0' && name !== '0') throw new Error('Layer 0 cannot be renamed.');
      const patch = { name, color: Number(v['color']), ltype: v['ltype'] as LineType, fill: Boolean(v['fill']), plot: Boolean(v['plot']) };
      if (!layer) {
        store.layer = name;
        store.commit({ ...store.doc, layers: [...store.doc.layers, makeLayer(name, patch)] }, store.selection);
        return;
      }
      const move = (list: Entity[]): Entity[] => (name === layer.name ? list : list.map((e) => (e.layer === layer.name ? { ...e, layer: name } : e)));
      if (store.layer === layer.name) store.layer = name;
      store.commit({
        layers: store.doc.layers.map((l) => (l === layer ? { ...l, ...patch } : l)),
        entities: move(store.doc.entities),
        blocks: name === layer.name ? store.doc.blocks : Object.fromEntries(Object.entries(store.doc.blocks).map(([k, b]) => [k, { ...b, entities: move(b.entities) }])),
      });
    },
  });
}

export function renderLayers(host: HTMLElement, store: Store, guard: Guard): void {
  const { doc } = store;
  const patch = (l: Layer, p: Partial<Layer>): void =>
    store.commit({ ...doc, layers: doc.layers.map((x) => (x === l ? { ...x, ...p } : x)) }, p.visible === false || p.locked ? [] : store.selection);
  const rows = doc.layers.map((l) => {
    const current = el('input', { type: 'radio', name: 'layer', checked: l.name === store.layer, ariaLabel: `Draw on ${l.name}`, title: 'Draw on this layer' });
    current.onchange = () => {
      store.layer = l.name;
      store.changed();
    };
    const toggle = (on: boolean, label: string, title: string, p: Partial<Layer>): HTMLButtonElement => {
      const b = button(label, title, () => patch(l, p), 'toggle');
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', `${title}: ${l.name}`);
      return b;
    };
    const swatch = button('', 'Layer properties', () => layerDialog(store, l), 'swatch');
    swatch.style.background = l.color === 7 ? 'linear-gradient(135deg,#fff 50%,#111 50%)' : aciHex(l.color);
    swatch.setAttribute('aria-label', `Properties of ${l.name}`);
    return el('li', { class: l.name === store.layer ? 'current' : '' }, current, swatch, el('span', { class: 'name', title: l.name, translate: false }, l.name),
      toggle(l.visible, 'Show', 'Visible', { visible: !l.visible }), toggle(l.fill, 'Fill', 'Fill closed shapes', { fill: !l.fill }), toggle(l.locked, 'Lock', 'Locked', { locked: !l.locked }));
  });
  const remove = guard(() => {
    const name = store.layer;
    const used = (list: Entity[]): boolean => list.some((e) => e.layer === name);
    if (name === '0') throw new Error('Layer 0 cannot be deleted.');
    if (used(doc.entities) || Object.values(doc.blocks).some((b) => used(b.entities))) throw new Error(`Layer "${keep(name)}" still contains objects.`);
    store.commit({ ...doc, layers: doc.layers.filter((l) => l.name !== name) }, store.selection);
  });
  host.replaceChildren(
    el('ul', { class: 'layers' }, ...rows),
    el('div', { class: 'panel-actions' }, button('New layer', 'Add a layer', () => layerDialog(store, null)), button('Delete current', 'Delete the current layer when it is empty', remove)),
  );
}

// ---- blocks ----------------------------------------------------------------
export function renderBlocks(host: HTMLElement, store: Store, canvas: CanvasView, guard: Guard): void {
  const { doc } = store;
  const names = Object.keys(doc.blocks);
  if (!names.length) {
    host.replaceChildren(el('p', { class: 'empty' }, 'No blocks yet. "Electrode" creates one, or select objects and use "Make block".'));
    return;
  }
  const counts = countInstances(doc);
  const rename = (name: string): void =>
    openForm({
      title: 'Rename Block',
      submit: 'Rename',
      fields: [{ key: 'name', label: 'Name', type: 'text', value: name }],
      onSubmit: (v) => {
        const next = cleanName(String(v['name']));
        if (!next || next.startsWith('*')) throw new Error('Enter a valid name.');
        if (next === name) return;
        if (names.some((n) => n !== name && n.toUpperCase() === next.toUpperCase())) throw new Error('A block with this name already exists.');
        const link = (list: Entity[]): Entity[] => list.map((e) => (e.type === 'insert' && e.block === name ? { ...e, block: next } : e));
        const blocks = Object.fromEntries(Object.values(doc.blocks).map((b) => {
          const n = b.name === name ? next : b.name;
          return [n, { ...b, name: n, entities: link(b.entities) }];
        }));
        if (store.space === name) store.space = next;
        store.commit({ ...doc, entities: link(doc.entities), blocks });
      },
    });
  const remove = (name: string) => guard(() => {
    const used = (list: Entity[]): boolean => list.some((e) => e.type === 'insert' && e.block === name);
    if (used(doc.entities) || Object.values(doc.blocks).some((b) => used(b.entities))) throw new Error(`Block "${keep(name)}" is still in use.`);
    const { [name]: _gone, ...blocks } = doc.blocks;
    store.commit({ ...doc, blocks });
  });
  const rows = names.map((n) => {
    const b = blockBounds(doc.blocks, n);
    const size = isEmpty(b) ? 'empty' : keep(`${fmt(b.x1 - b.x0, 4)} x ${fmt(b.y1 - b.y0, 4)} mm`);
    const insert = guard(() => {
      if (store.space !== null && blockUses(doc, n, store.space)) throw new Error('A block cannot contain itself.');
      canvas.start('place', placeTool((p): InsertEntity => makeInsert(n, p, { layer: store.layer }), `Insert "${keep(n)}"`));
    });
    const edit = (): void => {
      canvas.cancel();
      store.enter(n);
      canvas.zoomExtents();
    };
    return el('li', { class: n === store.space ? 'current' : '' },
      el('div', { class: 'name', title: n, translate: false }, n),
      el('small', {}, ...rich(`${size} · ${(counts.get(n) ?? 0).toLocaleString('en-US')} placed`)),
      el('div', { class: 'panel-actions' }, button('Edit', `Edit ${n}; all copies follow`, edit), button('Insert', `Place ${n}`, insert), button('Rename', `Rename ${n}`, () => rename(n)), button('Delete', `Delete ${n} when unused`, remove(n))));
  });
  host.replaceChildren(el('ul', { class: 'blocks' }, ...rows));
}
