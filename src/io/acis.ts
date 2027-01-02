import type { Entity, Pt, Vertex } from '../core/types';
import type { Mat } from '../core/geom';
import { transform } from '../core/entity';
import { arcEdge, ellipseEdge } from './edges';

/**
 * Outlines of REGION objects. DXF and DWG store them as ACIS models, either as text (SAT) or binary (SAB).
 * Only flat regions parallel to the drawing plane with straight, circular and elliptic edges are supported.
 */

/** Reference to another record. */
class Ref {
  constructor(readonly index: number) {}
}
type Token = Ref | number | string | boolean;
interface Model {
  version: number;
  records: { type: string; fields: Token[] }[];
}

/** DXF stores the text with mirrored character codes; a caret is written as "^ ". */
export const decodeSat = (text: string): string =>
  text.replace(/\^ /g, '^').replace(/[!-~]/g, (c) => String.fromCharCode(159 - c.charCodeAt(0)));

function parseSat(text: string): Model {
  const lines = text.split(/\r?\n/);
  const version = Number(lines[0]?.trim().split(/\s+/)[0]);
  // From version 2.0 on, two more lines name the source program and the tolerances.
  const records = lines.slice(version >= 200 ? 3 : 1).join(' ').split('#').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [type = '', ...rest] = r.split(/\s+/);
    return {
      type,
      fields: rest.map((t): Token => {
        if (/^\$-?\d+$/.test(t)) return new Ref(Number(t.slice(1)));
        if (t === 'forward' || t === 'reversed') return t === 'reversed';
        return t !== '' && Number.isFinite(Number(t)) ? Number(t) : t;
      }),
    };
  });
  return { version, records };
}

function parseSab(bytes: Uint8Array): Model {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin = new TextDecoder('latin1');
  const magic = latin.decode(bytes.subarray(0, 15));
  if (!/^(ACIS|ASM) BinaryFile/.test(magic)) throw new Error('Not an ACIS model.');
  const wide = magic.endsWith('8');
  let at = 15;
  const int = (): number => {
    const v = wide ? Number(view.getBigInt64(at, true)) : view.getInt32(at, true);
    at += wide ? 8 : 4;
    return v;
  };
  const real = (): number => {
    at += 8;
    return view.getFloat64(at - 8, true);
  };
  const text = (length: number): string => {
    at += length;
    return latin.decode(bytes.subarray(at - length, at));
  };
  const version = int();
  for (let i = 0; i < 3; i++) int();

  const records: Model['records'] = [];
  let type = '';
  let fields: Token[] = [];
  let named = false;
  // Three texts and three numbers about the source program come before the first record.
  let header = 6;
  while (at < bytes.length) {
    const tag = bytes[at++]!;
    const values: Token[] = [];
    if (tag === 17) {
      records.push({ type, fields });
      type = '';
      fields = [];
      named = false;
      continue;
    } else if (tag === 13 || tag === 14) {
      const part = text(bytes[at++]!);
      if (named) values.push(part);
      else type += tag === 14 ? `${part}-` : part;
      if (tag === 13) named = true;
    } else if (tag === 2) at++;
    else if (tag === 3) at += 2;
    else if (tag === 4 || tag === 21) values.push(int());
    else if (tag === 5) at += 4;
    else if (tag === 6) values.push(real());
    else if (tag === 7) values.push(text(bytes[at++]!));
    else if (tag === 8) values.push(text(view.getUint16((at += 2) - 2, true)));
    else if (tag === 9 || tag === 18) values.push(text(view.getUint32((at += 4) - 4, true)));
    else if (tag === 10 || tag === 11) values.push(tag === 10);
    else if (tag === 12) values.push(new Ref(int()));
    else if (tag === 15 || tag === 16) values.push(tag === 15 ? '{' : '}');
    else if (tag === 19 || tag === 20) values.push(real(), real(), real());
    else if (tag === 22) values.push(real(), real());
    else throw new Error(`Unknown ACIS tag ${tag}.`);
    if (header > 0) header--;
    else fields.push(...values);
  }
  return { version, records };
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

/** Closed outlines of a region, or null if the model is not supported. */
export function regionOutlines(source: string | Uint8Array, common: { layer: string; color?: number }): Entity[] | null {
  try {
    const out = outlines(typeof source === 'string' ? parseSat(source) : parseSab(source), common);
    return out.length ? out : null;
  } catch {
    // An incomplete region could pass for a correct one, so the caller reports it as skipped.
    return null;
  }
}

function outlines({ version, records }: Model, common: { layer: string; color?: number }): Entity[] {
  /** Fields of a record without the references to attributes and history that it starts with. */
  const fields = (i: number): Token[] => records[i]!.fields.slice(version < 700 ? 1 : records[i]!.type === 'transform' ? 2 : 3);
  const refs = (i: number): number[] => fields(i).filter((t) => t instanceof Ref).map((t) => t.index);
  const nums = (i: number): number[] => fields(i).filter((t) => typeof t === 'number');
  /** Direction of an edge or its use in a loop. Old versions write 1 instead of "reversed". */
  const reversed = (i: number): boolean => (version < 200 ? nums(i)[0] === 1 : fields(i).find((t) => typeof t === 'boolean') === true);
  const child = (i: number, type: RegExp): number | undefined => refs(i).find((r) => type.test(records[r]?.type ?? ''));
  const need = (i: number, type: RegExp): number => {
    const r = child(i, type);
    if (r === undefined) throw new Error('Incomplete ACIS model.');
    return r;
  };
  const point = (vertex: number): Pt => {
    const [x, y] = nums(need(vertex, /^point$/));
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid ACIS point.');
    return { x: x!, y: y! };
  };

  /** Edge as vertices from its start to its end. */
  const edge = (i: number): Vertex[] => {
    const [from, to] = refs(i) as [number, number];
    const a = point(from);
    const b = point(to);
    const curve = need(i, /-curve$/);
    const n = nums(curve);
    const { type } = records[curve]!;
    if (type === 'straight-curve') return [a, b];
    if (type !== 'ellipse-curve') throw new Error('Unsupported ACIS curve.');
    const c = { x: n[0]!, y: n[1]! };
    const major = { x: n[6]!, y: n[7]! };
    const ratio = n[9]!;
    if (!near(Math.abs(n[5]!), 1) || !(ratio > 0)) throw new Error('Unsupported ACIS curve.');
    const r = Math.hypot(major.x, major.y);
    const ccw = n[5]! > 0 !== reversed(i);
    const angle = (p: Pt): number => {
      const u = ((p.x - c.x) * major.x + (p.y - c.y) * major.y) / r;
      const v = ((p.y - c.y) * major.x - (p.x - c.x) * major.y) / r;
      return Math.atan2(v / ratio, u);
    };
    // The edge helpers expect mirrored angles for clockwise edges, as hatches store them.
    const sign = ccw ? 1 : -1;
    const a0 = angle(a);
    const a1 = from === to ? a0 : angle(b);
    if (!near(ratio, 1)) return ellipseEdge(c, major, ratio, sign * a0, sign * a1, ccw);
    const base = Math.atan2(major.y, major.x);
    return arcEdge(c, r, sign * (a0 + base), sign * (a1 + base), ccw);
  };

  const loop = (i: number): Entity => {
    const first = need(i, /^coedge$/);
    const pts: Vertex[] = [];
    let at = first;
    let count = 0;
    do {
      const part = edge(need(at, /^edge$/));
      const start = pts.at(-1);
      const next = reversed(at) ? reverse(part) : part;
      const size = Math.max(1, Math.abs(next[0]!.x), Math.abs(next[0]!.y));
      if (start && Math.hypot(start.x - next[0]!.x, start.y - next[0]!.y) > 1e-6 * size) throw new Error('Open ACIS loop.');
      // The next edge repeats the last point.
      if (start) pts.pop();
      pts.push(...next);
      at = refs(at)[0]!;
      if (records[at]?.type !== 'coedge' || ++count > records.length) throw new Error('Open ACIS loop.');
    } while (at !== first);
    const a = pts[0]!;
    const b = pts.at(-1)!;
    if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-6 * Math.max(1, Math.abs(a.x), Math.abs(a.y))) throw new Error('Open ACIS loop.');
    pts.pop();
    if (pts.length < 2) throw new Error('Empty ACIS loop.');
    return { type: 'polyline', ...common, pts, closed: true };
  };

  const matrix = (body: number): Mat | null => {
    const t = child(body, /^transform$/);
    if (t === undefined) return null;
    const m = nums(t);
    if (m.length < 13 || ![m[2]!, m[5]!, m[6]!, m[7]!].every((v) => near(v, 0))) throw new Error('Tilted region.');
    const s = m[12]!;
    return [m[0]! * s, m[1]! * s, m[3]! * s, m[4]! * s, m[9]!, m[10]!];
  };

  const out: Entity[] = [];
  records.forEach((r, body) => {
    if (r.type !== 'body') return;
    const m = matrix(body);
    const chain = (first: number | undefined, type: RegExp, visit: (i: number) => void): void => {
      const seen = new Set<number>();
      for (let i = first; i !== undefined && !seen.has(i); i = child(i, type)) {
        seen.add(i);
        visit(i);
      }
    };
    chain(child(body, /^lump$/), /^lump$/, (lump) =>
      chain(need(lump, /^shell$/), /^shell$/, (shell) =>
        chain(need(shell, /^face$/), /^face$/, (face) => {
          const surface = need(face, /-surface$/);
          if (records[surface]!.type !== 'plane-surface' || !near(Math.abs(nums(surface)[5]!), 1)) throw new Error('Tilted region.');
          chain(need(face, /^loop$/), /^loop$/, (l) => {
            const e = loop(l);
            const placed = m ? transform(e, m) : e;
            if (placed) out.push(placed);
          });
        })));
  });
  return out;
}

/** The same vertices in the other direction; a bulge belongs to the segment after its vertex. */
function reverse(pts: readonly Vertex[]): Vertex[] {
  return pts.map((_, i) => {
    const { x, y } = pts[pts.length - 1 - i]!;
    const b = pts[pts.length - 2 - i]?.b;
    return b ? { x, y, b: -b } : { x, y };
  });
}
