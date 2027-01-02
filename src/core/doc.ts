import type { Block, Doc, Entity, InsertEntity, Layer, LineType, Pt } from './types';
import { cellMatrix, effectiveLayer, dimGeometry, transform } from './entity';
import { keep } from './text';

export const makeLayer = (name: string, patch: Partial<Layer> = {}): Layer => ({
  name,
  color: 7,
  visible: true,
  locked: false,
  fill: false,
  plot: true,
  ltype: 'continuous' as LineType,
  ...patch,
});

/** Largest column or row count of an array: DXF stores it as a signed 16-bit integer. */
export const MAX_COUNT = 32_767;

/** Default properties of the layers that ElectrodeDraft creates. */
export const STANDARD_LAYERS: Record<string, Partial<Layer>> = {
  PATTERN: { color: 30, fill: true },
  MARKS: { color: 1, fill: true },
  CELLS: { color: 40, fill: true },
  FRAME: { color: 7 },
  AREA: { color: 4, ltype: 'dashed' },
  OUTLINE: { color: 8 },
  CENTER: { color: 3, ltype: 'center' },
  NOTES: { color: 7 },
};

export const newDoc = (): Doc => ({
  layers: [
    makeLayer('0'),
    ...['PATTERN', 'MARKS', 'FRAME', 'AREA', 'CENTER', 'NOTES'].map((n) => makeLayer(n, STANDARD_LAYERS[n])),
  ],
  blocks: {},
  entities: [],
});

export function ensureLayers(doc: Doc, names: Iterable<string>): Doc {
  const have = new Set(doc.layers.map((l) => l.name));
  const add = [...new Set(names)].filter((n) => !have.has(n)).map((n) => makeLayer(n, STANDARD_LAYERS[n]));
  return add.length ? { ...doc, layers: [...doc.layers, ...add] } : doc;
}

/** Entities of model space (null) or of a block being edited. */
export const spaceEntities = (doc: Doc, space: string | null): Entity[] =>
  space === null ? doc.entities : (doc.blocks[space]?.entities ?? []);

export function withEntities(doc: Doc, space: string | null, entities: Entity[]): Doc {
  if (space === null) return { ...doc, entities };
  return { ...doc, blocks: { ...doc.blocks, [space]: { ...doc.blocks[space]!, entities } } };
}

/** Characters that DXF forbids in symbol names. */
export const cleanName = (name: string): string => name.replace(/[<>/\\":;?*|=`,\r\n]/g, '_').trim();

export function uniqueName(taken: (name: string) => boolean, base: string): string {
  const stem = cleanName(base) || 'BLOCK';
  if (!taken(stem)) return stem;
  for (let i = 2; ; i++) if (!taken(`${stem}_${i}`)) return `${stem}_${i}`;
}
export const uniqueBlockName = (doc: Doc, base: string): string => {
  const have = new Set(Object.keys(doc.blocks).map((n) => n.toUpperCase()));
  return uniqueName((n) => have.has(n.toUpperCase()), base);
};

/** Does block `name` contain `target`, directly or nested? */
export function blockUses(doc: Doc, name: string, target: string, seen = new Set<string>()): boolean {
  if (name === target) return true;
  if (seen.has(name)) return false;
  seen.add(name);
  return !!doc.blocks[name]?.entities.some((e) => e.type === 'insert' && blockUses(doc, e.block, target, seen));
}

/** Does the entity hold anything on one of the layers, directly or inside its block? */
export function touchesLayer(doc: Doc, e: Entity, layers: ReadonlySet<string>, parent: string | null = null, depth = 0): boolean {
  const name = effectiveLayer(e, parent);
  if (e.type !== 'insert') return layers.has(name);
  return depth <= 16 && !!doc.blocks[e.block]?.entities.some((c) => touchesLayer(doc, c, layers, name, depth + 1));
}

export const makeInsert = (block: string, p: Pt, patch: Partial<InsertEntity> = {}): InsertEntity => ({
  type: 'insert',
  layer: 'PATTERN',
  block,
  p,
  sx: 1,
  sy: 1,
  rot: 0,
  cols: 1,
  rows: 1,
  dx: 0,
  dy: 0,
  ...patch,
});

/** Total number of references to each block, counting arrays and nesting from model space. */
export function countInstances(doc: Doc): Map<string, number> {
  const counts = new Map<string, number>();
  const memo = new Map<string, Map<string, number>>();
  const of = (entities: readonly Entity[], stack: readonly string[]): Map<string, number> => {
    const out = new Map<string, number>();
    for (const e of entities) {
      if (e.type !== 'insert' || !doc.blocks[e.block] || stack.includes(e.block)) continue;
      const n = e.cols * e.rows;
      out.set(e.block, (out.get(e.block) ?? 0) + n);
      let inner = memo.get(e.block);
      if (!inner) memo.set(e.block, (inner = of(doc.blocks[e.block]!.entities, [...stack, e.block])));
      for (const [k, v] of inner) out.set(k, (out.get(k) ?? 0) + v * n);
    }
    return out;
  };
  for (const [k, v] of of(doc.entities, [])) counts.set(k, v);
  return counts;
}

export const EXPLODE_LIMIT = 50_000;

/** Replace inserts and dimensions by their content, one nesting level. */
export function explode(doc: Doc, e: Entity): Entity[] {
  if (e.type === 'dim') return dimGeometry(e);
  if (e.type === 'hatch')
    return e.loops.map((pts) => ({ type: 'polyline', layer: e.layer, color: e.color, pts, closed: true }));
  if (e.type !== 'insert') return [e];
  const block = doc.blocks[e.block];
  if (!block) return [];
  const cells = e.cols * e.rows;
  if (cells * block.entities.length > EXPLODE_LIMIT)
    throw new Error(`Exploding would create more than ${EXPLODE_LIMIT.toLocaleString('en-US')} objects.`);
  const out: Entity[] = [];
  for (let j = 0; j < e.rows; j++)
    for (let i = 0; i < e.cols; i++) {
      const m = cellMatrix(e, block.base, i, j);
      for (const c of block.entities) {
        const t = transform(c, m);
        if (!t) throw new Error('A rotated nested block cannot be exploded under non-uniform scale.');
        out.push({ ...t, layer: effectiveLayer(t, e.layer) });
      }
    }
  return out;
}

/** Move entities into a new block and return the document plus the block name. */
export function defineBlock(doc: Doc, name: string, base: Pt, entities: Entity[]): { doc: Doc; name: string } {
  const unique = uniqueBlockName(doc, name);
  const block: Block = { name: unique, base, entities };
  return { doc: { ...doc, blocks: { ...doc.blocks, [unique]: block } }, name: unique };
}

/** Transform everything in the current space; throws when a rotated insert would be sheared. */
export function transformAll(entities: readonly Entity[], m: Parameters<typeof transform>[1]): Entity[] {
  return entities.map((e) => {
    const t = transform(e, m);
    if (!t)
      throw new Error(
        `Block "${keep((e as InsertEntity).block)}" is rotated, so a different X and Y scale would distort it. Explode it first.`,
      );
    return t;
  });
}

/** Text that is equal for two blocks with the same content, whatever the blocks are called. */
function signature(doc: Doc, name: string): string {
  const b = doc.blocks[name];
  return b ? JSON.stringify([b.base, b.entities.map((e) => (e.type === 'insert' ? { ...e, block: signature(doc, e.block) } : e))]) : '';
}
/**
 * Bring copied entities into `doc` together with the blocks and layers they need. A block
 * that is already there with the same content is used again; with other content the copy is renamed.
 * Within one drawing (`same`) blocks are matched by name, so that copies keep following their block.
 */
export function adopt(doc: Doc, src: Doc, entities: readonly Entity[], same: boolean): { doc: Doc; entities: Entity[] } {
  let out = doc;
  const map = new Map<string, string>();
  const names = new Set<string>();
  const block = (name: string): string => {
    const known = map.get(name);
    if (known !== undefined) return known;
    const from = src.blocks[name];
    if (!from || (same && out.blocks[name])) return name;
    const wanted = signature(src, name);
    const stem = name.toUpperCase();
    let target = Object.keys(out.blocks).find((n) => n.toUpperCase().startsWith(stem) && signature(out, n) === wanted);
    if (target === undefined) {
      const content = from.entities.map(link);
      target = uniqueBlockName(out, name);
      out = { ...out, blocks: { ...out.blocks, [target]: { name: target, base: from.base, entities: content } } };
    }
    map.set(name, target);
    return target;
  };
  const link = (e: Entity): Entity => {
    names.add(e.layer);
    return e.type === 'insert' ? { ...e, block: block(e.block) } : e;
  };
  const list = entities.map(link);
  const have = new Set(out.layers.map((l) => l.name));
  const layers = src.layers.filter((l) => names.has(l.name) && !have.has(l.name));
  return { doc: layers.length ? { ...out, layers: [...out.layers, ...layers] } : out, entities: list };
}

/** Copy the content of `src` into `doc` as one block; nested blocks are renamed on collision. */
export function importAsBlock(doc: Doc, src: Doc, name: string, base: Pt): { doc: Doc; name: string } {
  let out = doc;
  const map = new Map<string, string>();
  for (const b of Object.values(src.blocks)) {
    const n = uniqueBlockName(out, b.name);
    map.set(b.name, n);
    out = { ...out, blocks: { ...out.blocks, [n]: { ...b, name: n } } };
  }
  const relink = (e: Entity): Entity => (e.type === 'insert' ? { ...e, block: map.get(e.block) ?? e.block } : e);
  const blocks = { ...out.blocks };
  for (const n of map.values()) blocks[n] = { ...blocks[n]!, entities: blocks[n]!.entities.map(relink) };
  const have = new Set(out.layers.map((l) => l.name));
  out = { ...out, blocks, layers: [...out.layers, ...src.layers.filter((l) => !have.has(l.name))] };
  return defineBlock(out, name, base, src.entities.map(relink));
}
