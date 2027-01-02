import type { Block, Entity, Layer, Pt, Vertex } from '../core/types';
import { makeLayer } from '../core/doc';
import { transform } from '../core/entity';
import { TAU, norm, rad } from '../core/geom';
import { nearestAci } from '../core/color';
import { arrayCount, finish, fitSplinePoints, hiddenNote, lineTypeOf, omittedNotes, patternNote, polylineEntity, scaleOr1, splineEntity, splinePoints, wideNote, type ImportResult } from './build';
import { decodeText, dimLook, dimOverride, plainMText, wrapText, type DimStyle } from './mtext';

type Tag = readonly [number, string];

const CODEPAGES: Record<string, string> = {
  ANSI_932: 'shift_jis', DOS932: 'shift_jis', ANSI_936: 'gbk', ANSI_949: 'euc-kr', ANSI_950: 'big5',
  ANSI_1250: 'windows-1250', ANSI_1251: 'windows-1251', ANSI_1252: 'windows-1252', ANSI_1253: 'windows-1253',
  ANSI_1254: 'windows-1254', ANSI_1255: 'windows-1255', ANSI_1256: 'windows-1256', ANSI_1257: 'windows-1257',
  ANSI_1258: 'windows-1258', ANSI_874: 'windows-874',
};

const BINARY = 'AutoCAD Binary DXF';
type Kind = 'text' | 'double' | 'int16' | 'int32' | 'int64' | 'byte' | 'chunk';
/** Ranges of group codes (upper limits) and how binary DXF stores their values. */
const KINDS: [number, Kind][] = [
  [9, 'text'], [59, 'double'], [79, 'int16'], [99, 'int32'], [109, 'text'], [159, 'double'], [169, 'int64'], [179, 'int16'], [239, 'double'],
  [289, 'int16'], [299, 'byte'], [309, 'text'], [319, 'chunk'], [369, 'text'], [389, 'int16'], [399, 'text'], [409, 'int16'], [419, 'text'],
  [429, 'int32'], [439, 'text'], [459, 'int32'], [469, 'double'], [1003, 'text'], [1004, 'chunk'], [1009, 'text'], [1059, 'double'], [1070, 'int16'], [1071, 'int32'],
];

/** Rewrite binary DXF as ASCII DXF. Text keeps its encoding; a cut-off file ends early. */
function binaryToAscii(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const encoder = new TextEncoder();
  let out = new Uint8Array(bytes.length * 2 + 1024);
  let size = 0;
  const put = (part: Uint8Array): void => {
    if (size + part.length > out.length) {
      const larger = new Uint8Array((size + part.length) * 2);
      larger.set(out);
      out = larger;
    }
    out.set(part, size);
    size += part.length;
  };
  // The signature takes 22 bytes. Up to R12 group codes have one byte, and 255 announces a longer one.
  let at = BINARY.length + 4;
  const short = bytes[at + 1] !== 0;
  while (at + 2 < bytes.length) {
    let code = short ? bytes[at]! : view.getInt16(at, true);
    at += short ? 1 : 2;
    if (short && code === 255) {
      code = view.getInt16(at, true);
      at += 2;
    }
    const kind = KINDS.find(([last]) => code <= last)?.[1];
    if (code < 0 || !kind) throw new Error(`Invalid DXF: unknown group code ${code} in a binary file.`);
    let value: Uint8Array | string;
    if (kind === 'text') {
      const end = bytes.indexOf(0, at);
      if (end < 0) break;
      value = bytes.subarray(at, end);
      at = end + 1;
    } else {
      const length = { double: 8, int16: 2, int32: 4, int64: 8, byte: 1, chunk: 1 + (bytes[at] ?? 0) }[kind];
      if (at + length > bytes.length) break;
      // Binary chunks hold previews and foreign data, which the reader does not use.
      value = kind === 'double' ? String(view.getFloat64(at, true))
        : kind === 'int16' ? String(view.getInt16(at, true))
        : kind === 'int32' ? String(view.getInt32(at, true))
        : kind === 'int64' ? String(view.getBigInt64(at, true))
        : kind === 'byte' ? String(bytes[at]) : '';
      at += length;
    }
    put(encoder.encode(`${code}\n`));
    put(typeof value === 'string' ? encoder.encode(value) : value);
    put(encoder.encode('\n'));
  }
  return out.subarray(0, size);
}

/** Decode DXF bytes: UTF-8 from R2007 on, the declared code page before that. Accepts binary DXF. */
export function decodeDxf(source: Uint8Array): string {
  if (source[0] === 0xff && source[1] === 0xfe) return new TextDecoder('utf-16le').decode(source);
  if (source[0] === 0xfe && source[1] === 0xff) return new TextDecoder('utf-16be').decode(source);
  const binary = BINARY.split('').every((c, i) => source[i] === c.charCodeAt(0));
  const bytes = binary ? binaryToAscii(source) : source;
  const latin = new TextDecoder('windows-1252');
  const head = latin.decode(bytes.subarray(0, 65536));
  const version = /\$ACADVER\s+1\s+AC(\d+)/.exec(head)?.[1];
  const page = /\$DWGCODEPAGE\s+3\s+(\S+)/.exec(head)?.[1]?.toUpperCase();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    if (version && Number(version) >= 1021) return new TextDecoder('utf-8').decode(bytes);
    return new TextDecoder((page && CODEPAGES[page]) || 'windows-1252').decode(bytes);
  }
}

function tokenize(text: string): Tag[] {
  const lines = text.split(/\r\n|\r|\n/);
  const tags: Tag[] = [];
  const start = Math.max(0, lines.findIndex((l) => l.trim() !== ''));
  for (let i = start; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]!.trim());
    if (!Number.isInteger(code) || lines[i]!.trim() === '') {
      if (lines.slice(i).every((l) => l.trim() === '')) break;
      throw new Error(`Invalid DXF: a group code was expected on line ${i + 1}.`);
    }
    if (code !== 999) tags.push([code, lines[i + 1]!]);
  }
  return tags;
}

/** One DXF record: its type name and tags. */
class Rec {
  constructor(
    readonly type: string,
    readonly tags: Tag[],
  ) {}
  str(code: number): string | undefined {
    return this.tags.find((t) => t[0] === code)?.[1];
  }
  num(code: number, fallback = 0): number {
    const v = Number(this.str(code)?.trim());
    return this.str(code) !== undefined && Number.isFinite(v) ? v : fallback;
  }
  opt(code: number): number | undefined {
    return this.str(code) === undefined ? undefined : this.num(code);
  }
  pt(code: number): Pt {
    return { x: this.num(code), y: this.num(code + 10) };
  }
  has(code: number): boolean {
    return this.str(code) !== undefined;
  }
  nums(code: number): number[] {
    return this.tags.filter((t) => t[0] === code).map((t) => Number(t[1]) || 0);
  }
  pts(code: number): Pt[] {
    const out: Pt[] = [];
    for (const [c, v] of this.tags) {
      if (c === code) out.push({ x: Number(v) || 0, y: 0 });
      else if (c === code + 10 && out.length) out.at(-1)!.y = Number(v) || 0;
    }
    return out;
  }
}

function records(tags: readonly Tag[]): Rec[] {
  const out: Rec[] = [];
  for (const t of tags) {
    if (t[0] === 0) out.push(new Rec(t[1].trim().toUpperCase(), []));
    else out.at(-1)?.tags.push(t);
  }
  return out;
}

/** Entities defined in an object coordinate system that looks from below are mirrored in X. */
const OCS = new Set(['LWPOLYLINE', 'POLYLINE', 'CIRCLE', 'ARC', 'TEXT', 'ATTRIB', 'INSERT', 'HATCH', 'SOLID', 'TRACE']);

/** Records that are not objects of their own. */
const PARTS = new Set(['SEQEND', 'ATTRIB', 'ATTDEF', 'VERTEX', 'VIEWPORT']);

class EntityReader {
  readonly skipped = new Map<string, number>();
  curves = 0;
  wide = 0;
  hidden = 0;
  patterns = 0;
  paper = 0;
  skip(type: string): void {
    this.skipped.set(type, (this.skipped.get(type) ?? 0) + 1);
  }

  /** Read model space objects, or with `paper` only those of the current paper space layout. */
  list(recs: readonly Rec[], paper = false): Entity[] {
    const out: Entity[] = [];
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]!;
      if (r.type === 'SEQEND' || r.type === 'ATTDEF' || r.type === 'VIEWPORT') continue;
      const hidden = r.num(60) === 1;
      const inPaper = r.num(67) === 1;
      if (inPaper !== paper || hidden) {
        // Paper space belongs to the layout, not to the plate geometry.
        if (inPaper && !paper) this.paper++;
        else if (inPaper === paper) this.hidden++;
        if (r.type === 'INSERT' && r.num(66) === 1) while (recs[i + 1]?.type === 'ATTRIB') i++;
        if (r.type === 'POLYLINE') while (recs[i + 1]?.type === 'VERTEX') i++;
        continue;
      }
      let e: Entity | null;
      if (r.type === 'POLYLINE') {
        const vertices: Rec[] = [];
        while (recs[i + 1]?.type === 'VERTEX') vertices.push(recs[++i]!);
        e = this.polyline(r, vertices);
      } else e = this.one(r);
      if (!e) continue;
      if (OCS.has(r.type) && r.num(230, 1) < 0) e = transform(e, [-1, 0, 0, 1, 0, 0]);
      if (e) out.push(e);
    }
    return out;
  }

  private common(r: Rec): { layer: string; color?: number; plate?: boolean } {
    const rgb = r.opt(420);
    const aci = r.num(62, 256);
    const color = rgb !== undefined ? nearestAci(rgb) : aci > 0 && aci < 256 ? aci : undefined;
    const own = r.tags.findIndex((t) => t[0] === 1001 && t[1].trim() === 'ELECTRODEDRAFT');
    const plate = own >= 0 && r.tags[own + 1]?.[1].trim() === 'PLATE';
    return { layer: decodeText(r.str(8)?.trim() || '0'), ...(color === undefined ? {} : { color }), ...(plate ? { plate } : {}) };
  }

  private polyline(r: Rec, vertices: Rec[]): Entity | null {
    const flags = r.num(70);
    if (flags & (16 | 64)) {
      this.skip('POLYLINE mesh');
      return null;
    }
    // Skip spline control frame points.
    const pts = vertices.filter((v) => !(v.num(70) & 16)).map((v) => vertex(v.pt(10), v.num(42)));
    if ([r, ...vertices].some((v) => v.num(40) || v.num(41))) this.wide++;
    return polylineEntity(this.common(r), pts, !!(flags & 1));
  }

  private one(r: Rec): Entity | null {
    const common = this.common(r);
    switch (r.type) {
      case 'LINE':
        return { type: 'line', ...common, p1: r.pt(10), p2: r.pt(11) };
      case 'POINT':
        return { type: 'point', ...common, p: r.pt(10) };
      case 'CIRCLE':
        return { type: 'circle', ...common, c: r.pt(10), r: r.num(40) };
      case 'ARC':
        return { type: 'arc', ...common, c: r.pt(10), r: r.num(40), a0: rad(r.num(50)), a1: rad(r.num(51)) };
      case 'ELLIPSE': {
        let a0 = r.num(41);
        let a1 = r.num(42, TAU);
        if (r.num(230, 1) < 0) [a0, a1] = [-a1, -a0];
        return { type: 'ellipse', ...common, c: r.pt(10), major: r.pt(11), ratio: r.num(40, 1), a0, a1 };
      }
      case 'LWPOLYLINE': {
        const pts: Vertex[] = [];
        for (const [c, v] of r.tags) {
          const n = Number(v) || 0;
          if (c === 10) pts.push({ x: n, y: 0 });
          else if (c === 20 && pts.length) pts.at(-1)!.y = n;
          else if (c === 42 && pts.length && n) pts.at(-1)!.b = n;
        }
        if (r.num(43) || r.nums(40).some(Boolean) || r.nums(41).some(Boolean)) this.wide++;
        return polylineEntity(common, pts, !!(r.num(70) & 1));
      }
      case 'SPLINE': {
        const ctrl = r.pts(10);
        const weights = r.nums(41);
        const pts = ctrl.length ? splinePoints(r.num(71, 3), r.nums(40), ctrl, weights.length === ctrl.length ? weights : undefined)
          : fitSplinePoints(r.pts(11), !!(r.num(70) & 1), r.has(12) ? r.pt(12) : undefined, r.has(13) ? r.pt(13) : undefined, r.num(71, 3));
        this.curves++;
        return splineEntity(common, pts);
      }
      case 'TEXT':
      case 'ATTRIB': {
        if (r.type === 'ATTRIB' && r.num(70) & 1) return null;
        const ha = r.num(72);
        const va = r.num(r.type === 'ATTRIB' ? 74 : 73);
        const aligned = (ha !== 0 || va !== 0) && ha !== 3 && ha !== 5 && r.has(11);
        return {
          type: 'text', ...common, p: aligned ? r.pt(11) : r.pt(10), h: r.num(40, 1), rot: rad(r.num(50)),
          text: decodeText(r.str(1) ?? ''),
          ha: aligned ? (ha === 4 ? 1 : (Math.min(2, ha) as 0 | 1 | 2)) : 0,
          va: aligned ? (ha === 4 ? 2 : (Math.min(3, va) as 0 | 1 | 2 | 3)) : 0,
        };
      }
      case 'MTEXT': {
        const plain = plainMText([...r.tags.filter((t) => t[0] === 3), ...r.tags.filter((t) => t[0] === 1)].map((t) => t[1]).join(''));
        const text = wrapText(plain, r.num(40, 1), r.num(41));
        const at = r.num(71, 1);
        const rot = r.has(11) ? Math.atan2(r.num(21), r.num(11)) : rad(r.num(50));
        return {
          type: 'text', ...common, p: r.pt(10), h: r.num(40, 1), rot, text,
          ha: ((at - 1) % 3) as 0 | 1 | 2, va: at <= 3 ? 3 : at <= 6 ? 2 : 1,
        };
      }
      case 'INSERT':
        return {
          type: 'insert', ...common, block: decodeText(r.str(2) ?? ''), p: r.pt(10), sx: scaleOr1(r.num(41, 1)), sy: scaleOr1(r.num(42, 1)),
          rot: rad(r.num(50)), cols: arrayCount(r.num(70, 1)), rows: arrayCount(r.num(71, 1)), dx: r.num(44), dy: r.num(45),
        };
      case 'SOLID':
      case 'TRACE': {
        const q = [r.pt(10), r.pt(11), r.pt(13), r.pt(12)];
        return { type: 'hatch', ...common, solid: true, loops: [r.has(13) ? q : [q[0]!, q[1]!, q[3]!]] };
      }
      case 'HATCH':
        return this.hatch(r, common);
      case 'DIMENSION': {
        const kind = r.num(70) & 15;
        if (kind > 1) {
          // Other dimension types keep their look through the geometry block stored in the file.
          const block = r.str(2);
          if (!block) {
            this.skip('DIMENSION');
            return null;
          }
          return { type: 'insert', ...common, block: decodeText(block), p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, cols: 1, rows: 1, dx: 0, dy: 0 };
        }
        const p1 = r.pt(13);
        const p2 = r.pt(14);
        const text = r.str(1) ? plainMText(r.str(1)!) : '';
        return {
          type: 'dim', ...common, p1, p2, at: r.pt(10),
          ...dimLook([dimOverride(r.tags), this.dimStyles.get((r.str(3) ?? 'Standard').trim().toUpperCase()), this.dimDefault]),
          angle: kind === 1 ? Math.atan2(p2.y - p1.y, p2.x - p1.x) : rad(r.num(50)),
          ...(text && text !== '<>' ? { text } : {}),
        };
      }
      default:
        this.skip(r.type);
        return null;
    }
  }
  /** Dimension styles by upper-case name, and the defaults of the drawing. */
  dimStyles = new Map<string, DimStyle>();
  dimDefault: DimStyle = {};

  private hatch(r: Rec, common: { layer: string; color?: number }): Entity | null {
    const t = r.tags;
    let i = t.findIndex((x) => x[0] === 91);
    if (i < 0) return null;
    const count = Number(t[i++]![1]);
    const loops: Vertex[][] = [];
    const next = (code: number): number => {
      while (i < t.length && t[i]![0] !== code) i++;
      return Number(t[i++]?.[1]) || 0;
    };
    const pair = (code: number): Pt => ({ x: next(code), y: next(code + 10) });
    for (let n = 0; n < count && i < t.length; n++) {
      const flag = next(92);
      const loop: Vertex[] = [];
      if (flag & 2) {
        const bulges = next(72);
        next(73);
        const size = next(93);
        for (let v = 0; v < size && i < t.length; v++) {
          const p = pair(10);
          loop.push(vertex(p, bulges ? next(42) : 0));
        }
      } else {
        const edges = next(93);
        for (let k = 0; k < edges && i < t.length; k++) {
          const type = next(72);
          if (type === 1) appendEdge(loop, [pair(10), pair(11)]);
          else if (type === 2) {
            const c = pair(10);
            appendEdge(loop, arcEdge(c, next(40), rad(next(50)), rad(next(51)), next(73) !== 0));
          } else if (type === 3) {
            const c = pair(10);
            const major = pair(11);
            appendEdge(loop, ellipseEdge(c, major, next(40), rad(next(50)), rad(next(51)), next(73) !== 0));
          } else if (type === 4) {
            const degree = next(94);
            const rational = next(73);
            next(74);
            const nk = next(95);
            const nc = next(96);
            const knots = Array.from({ length: nk }, () => next(40));
            const ctrl: Pt[] = [];
            const w: number[] = [];
            for (let c = 0; c < nc && i < t.length; c++) {
              ctrl.push(pair(10));
              if (rational) w.push(next(42));
            }
            appendEdge(loop, splinePoints(degree, knots, ctrl, rational ? w : undefined));
          } else break;
        }
        closeLoop(loop);
      }
      if (loop.length > 1) loops.push(loop);
    }
    if (!loops.length) return null;
    const solid = r.num(70) === 1;
    if (!solid) this.patterns++;
    return { type: 'hatch', ...common, solid, loops };
  }
}

export const vertex = (p: Pt, b: number): Vertex => (b ? { ...p, b } : p);

/** Hatch edge as vertices. A clockwise edge stores mirrored angles. */
export function arcEdge(c: Pt, r: number, a0: number, a1: number, ccw: boolean): Vertex[] {
  const s = ccw ? a0 : -a0;
  let angle = norm(a1 - a0);
  if (angle < 1e-9) angle = TAU;
  const sw = ccw ? angle : -angle;
  const n = Math.ceil(angle / Math.PI - 1e-9);
  const b = Math.tan(sw / n / 4);
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = s + (sw * i) / n;
    return vertex({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) }, i < n ? b : 0);
  });
}
export function ellipseEdge(c: Pt, major: Pt, ratio: number, a0: number, a1: number, ccw: boolean): Vertex[] {
  let angle = norm(a1 - a0);
  if (angle < 1e-9) angle = TAU;
  const n = Math.max(8, Math.ceil((angle / TAU) * 128));
  const sign = ccw ? 1 : -1;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = sign * (a0 + (angle * i) / n);
    const u = Math.cos(t);
    const v = Math.sin(t) * ratio;
    return { x: c.x + major.x * u - major.y * v, y: c.y + major.y * u + major.x * v };
  });
}
export function appendEdge(loop: Vertex[], edge: Vertex[]): void {
  const last = loop.at(-1);
  const first = edge[0];
  if (last && first && Math.hypot(last.x - first.x, last.y - first.y) < 1e-6) loop.pop();
  loop.push(...edge);
}
export function closeLoop(loop: Vertex[]): void {
  const a = loop[0];
  const b = loop.at(-1);
  if (loop.length > 1 && a && b && Math.hypot(a.x - b.x, a.y - b.y) < 1e-6) loop.pop();
}

const INCOMPLETE = 'This DXF file is incomplete: it ends before the drawing objects.';

export function readDxf(text: string): ImportResult {
  const tags = tokenize(text);
  const sections = new Map<string, Tag[]>();
  const ended = tags.at(-1)?.[0] === 0 && tags.at(-1)![1].trim() === 'EOF';
  /** Section in which the file ends although the section is not complete. */
  let cut: string | undefined;
  for (let i = 0; i < tags.length; i++) {
    if (tags[i]![0] !== 0 || tags[i]![1].trim() !== 'SECTION' || tags[i + 1]?.[0] !== 2) continue;
    const start = i + 2;
    let end = start;
    while (end < tags.length && !(tags[end]![0] === 0 && tags[end]![1].trim() === 'ENDSEC')) end++;
    const section = tags[i + 1]![1].trim().toUpperCase();
    sections.set(section, tags.slice(start, end));
    if (end >= tags.length && !ended) cut = section;
    i = end;
  }
  if (!sections.has('ENTITIES') && !sections.has('BLOCKS')) throw new Error(cut ? INCOMPLETE : 'This file is not a valid DXF drawing.');
  // The drawing objects come after the blocks, so a file that ends before them has been cut off.
  if (!sections.has('ENTITIES') && !ended) throw new Error(INCOMPLETE);

  const header = new Map<string, string>();
  const h = sections.get('HEADER') ?? [];
  h.forEach((t, i) => {
    if (t[0] === 9 && h[i + 1]) header.set(t[1].trim(), h[i + 1]![1].trim());
  });
  const layers: Layer[] = [];
  for (const r of records(sections.get('TABLES') ?? [])) {
    if (r.type !== 'LAYER' || !r.has(2)) continue;
    const color = r.num(62, 7);
    const flags = r.num(70);
    const xd = r.tags.findIndex((t) => t[0] === 1001 && t[1].trim() === 'ELECTRODEDRAFT');
    const name = decodeText(r.str(2)!.trim());
    layers.push(
      makeLayer(name, {
        color: Math.abs(color) || 7,
        visible: color >= 0 && !(flags & 1),
        locked: !!(flags & 4),
        plot: r.num(290, 1) !== 0,
        ltype: lineTypeOf(r.str(6)),
        fill: xd >= 0 && Number(r.tags[xd + 1]?.[1]) === 1,
      }),
    );
  }
  const reader = new EntityReader();
  const real = (v: string | undefined): number | undefined => (v === undefined ? undefined : Number(v) || undefined);
  reader.dimDefault = { text: real(header.get('$DIMTXT')), scale: real(header.get('$DIMSCALE')) };
  for (const r of records(sections.get('TABLES') ?? []))
    if (r.type === 'DIMSTYLE' && r.has(2)) reader.dimStyles.set(r.str(2)!.trim().toUpperCase(), { text: r.opt(140), scale: r.opt(40), factor: r.opt(144) ?? 1 });
  const blocks: Block[] = [];
  const xrefs: string[] = [];
  const recs = records(sections.get('BLOCKS') ?? []);
  for (let i = 0; i < recs.length; i++) {
    if (recs[i]!.type !== 'BLOCK') continue;
    const start = ++i;
    while (i < recs.length && recs[i]!.type !== 'ENDBLK') i++;
    const head = recs[start - 1]!;
    const name = decodeText(head.str(2)?.trim() ?? '');
    if (/^[*$]PAPER_SPACE/i.test(name)) reader.paper += recs.slice(start, i).filter((r) => !PARTS.has(r.type)).length;
    if (/^[*$](MODEL|PAPER)_SPACE/i.test(name)) continue;
    if (head.num(70) & 12) xrefs.push(name);
    blocks.push({ name, base: head.pt(10), entities: reader.list(recs.slice(start, i)) });
  }
  const objects = records(sections.get('ENTITIES') ?? []);
  // The last object of a cut-off file may lack values, which would be read as zero.
  if (cut === 'ENTITIES') objects.pop();
  let entities = reader.list(objects);
  // Hidden or unsupported objects also belong to the model.
  const own = objects.filter((r) => !PARTS.has(r.type) && r.type !== 'EOF');
  const usePaper = own.length > 0 && own.every((r) => r.num(67) === 1);
  if (usePaper) entities = reader.list(objects, true);
  if (cut === 'ENTITIES' && !entities.length) throw new Error(INCOMPLETE);
  const notes: string[] = [];
  if (cut === 'ENTITIES') notes.push('Warning: this DXF file is incomplete. Objects at its end are missing.');
  notes.push(...omittedNotes(xrefs, reader.paper, usePaper));
  if (reader.curves) notes.push(`${reader.curves} spline(s) were converted to polylines.`);
  if (reader.hidden) notes.push(hiddenNote(reader.hidden));
  if (reader.wide) notes.push(wideNote(reader.wide));
  if (reader.patterns) notes.push(patternNote(reader.patterns));
  return finish(layers, blocks, entities, Number(header.get('$INSUNITS')) || 0, reader.skipped, notes);
}
