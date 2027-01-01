import type { Doc, Entity, Layer, Pt, TextEntity, Vertex } from '../core/types';
import { FINE_TOL, LINE_SPACING, dimFeet, dimGeometry, extents, flatten } from '../core/entity';
import { uniqueName } from '../core/doc';
import { deg, fmt, isEmpty, norm, polar, sweep, TAU } from '../core/geom';

export type DxfVersion = 'R2000' | 'R12';

const escapeText = (s: string): string =>
  [...s].map((c) => {
    const n = c.charCodeAt(0);
    if (n < 32) return ' ';
    if (n < 127) return c;
    return Array.from({ length: c.length }, (_, i) => `\\U+${c.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`).join('');
  }).join('');
const escapeMText = (s: string): string =>
  s.split('\n').map((l) => escapeText(l.replace(/[\\{}]/g, '\\$&'))).join('\\P');

/** Serialise a document as ASCII DXF in millimetres. */
export function writeDxf(doc: Doc, version: DxfVersion = 'R2000'): string {
  return new Writer(doc, version === 'R12').run();
}

class Writer {
  private out: string[] = [];
  private handle = 0x100;
  private dims: { name: string; entities: Entity[] }[] = [];
  private blockNames = new Map<string, string>();
  private layerNames = new Map<string, string>();
  private records = new Map<string, string>();

  constructor(
    private readonly doc: Doc,
    private readonly r12: boolean,
  ) {
    this.names(Object.keys(doc.blocks), this.blockNames, 'B');
    this.names(doc.layers.map((l) => l.name), this.layerNames, 'L');
  }
  /** R12 only allows short names made of A-Z, 0-9, $, _ and -. */
  private names(source: string[], map: Map<string, string>, prefix: string): void {
    const taken = new Set<string>();
    for (const n of source) {
      let t = n;
      if (this.r12) {
        t = n.toUpperCase().replace(/[^A-Z0-9$_-]/g, '_').slice(0, 27);
        if (!/[A-Z0-9]/.test(t)) t = prefix;
      } else if (n.startsWith('*')) t = `A${n.slice(1)}`;
      t = uniqueName((c) => taken.has(c.toUpperCase()), t);
      taken.add(t.toUpperCase());
      map.set(n, t);
    }
  }
  private g(...tags: (number | string)[]): void {
    for (let i = 0; i < tags.length; i += 2) {
      const code = tags[i] as number;
      const v = tags[i + 1]!;
      const real = typeof v === 'number' && ((code >= 10 && code < 60) || (code >= 140 && code < 150) || (code >= 210 && code < 240));
      const text = typeof v === 'number' ? fmt(v, 12) : v;
      this.out.push(String(code).padStart(3), real && !text.includes('.') ? `${text}.0` : text);
    }
  }
  private next(): string {
    return (this.handle++).toString(16).toUpperCase();
  }
  private pt(code: number, p: Pt, z = true): void {
    this.g(code, p.x, code + 10, p.y);
    if (z) this.g(code + 20, 0);
  }

  run(): string {
    const { doc, r12 } = this;
    const model = r12 ? '' : '1F';
    const blocks = Object.values(doc.blocks);
    for (const b of blocks) this.records.set(b.name, this.next());

    // Write geometry first: it collects the dimension blocks that the tables must list.
    const entities = this.capture(() => doc.entities.forEach((e) => this.entity(e, model)));
    const body = this.capture(() => {
      if (!r12) {
        this.block('*Model_Space', '1F', { x: 0, y: 0 }, []);
        this.block('*Paper_Space', '1B', { x: 0, y: 0 }, []);
      }
      for (const b of blocks) this.block(escapeText(this.blockNames.get(b.name)!), this.records.get(b.name)!, b.base, b.entities);
      for (let i = 0; i < this.dims.length; i++) {
        const d = this.dims[i]!;
        this.block(d.name, this.records.get(d.name)!, { x: 0, y: 0 }, d.entities);
      }
    });
    const tables = this.capture(() => this.tables(blocks.map((b) => b.name)));
    const objects = r12 ? [] : this.capture(() => this.objects());

    const section = (name: string, lines: string[]): void => {
      this.g(0, 'SECTION', 2, name);
      for (const l of lines) this.out.push(l);
      this.g(0, 'ENDSEC');
    };
    section('HEADER', this.capture(() => this.header()));
    if (!r12) section('CLASSES', []);
    section('TABLES', tables);
    section('BLOCKS', body);
    section('ENTITIES', entities);
    if (!r12) section('OBJECTS', objects);
    this.g(0, 'EOF');
    return this.out.join('\r\n') + '\r\n';
  }
  private capture(fn: () => void): string[] {
    const keep = this.out;
    this.out = [];
    fn();
    const lines = this.out;
    this.out = keep;
    return lines;
  }

  private header(): void {
    const b = extents(this.doc);
    const box = isEmpty(b) ? { x0: 0, y0: 0, x1: 420, y1: 297 } : b;
    this.g(9, '$ACADVER', 1, this.r12 ? 'AC1009' : 'AC1015', 9, '$DWGCODEPAGE', 3, 'ANSI_1252');
    this.g(9, '$INSBASE', 10, 0, 20, 0, 30, 0);
    this.g(9, '$EXTMIN', 10, box.x0, 20, box.y0, 30, 0, 9, '$EXTMAX', 10, box.x1, 20, box.y1, 30, 0);
    if (this.r12) return;
    this.g(9, '$INSUNITS', 70, 4, 9, '$MEASUREMENT', 70, 1, 9, '$LUNITS', 70, 2, 9, '$LUPREC', 70, 4);
    this.g(9, '$HANDSEED', 5, this.handle.toString(16).toUpperCase());
  }

  private table(name: string, handle: string, count: number, fill: () => void, extra?: () => void): void {
    this.g(0, 'TABLE', 2, name);
    if (!this.r12) this.g(5, handle, 330, '0', 100, 'AcDbSymbolTable');
    this.g(70, count);
    extra?.();
    fill();
    this.g(0, 'ENDTAB');
  }
  private row(type: string, table: string, sub: string, handle = this.next(), code = 5): void {
    this.g(0, type);
    if (!this.r12) this.g(code, handle, 330, table, 100, 'AcDbSymbolTableRecord', 100, sub);
  }
  private tables(blocks: string[]): void {
    const { r12, doc } = this;
    const b = extents(doc);
    const box = isEmpty(b) ? { x0: 0, y0: 0, x1: 420, y1: 297 } : b;
    this.table('VPORT', '8', 1, () => {
      this.row('VPORT', '8', 'AcDbViewportTableRecord');
      this.g(2, '*ACTIVE', 70, 0, 10, 0, 20, 0, 11, 1, 21, 1);
      this.g(12, (box.x0 + box.x1) / 2, 22, (box.y0 + box.y1) / 2, 13, 0, 23, 0, 14, 1, 24, 1, 15, 1, 25, 1);
      this.g(16, 0, 26, 0, 36, 1, 17, 0, 27, 0, 37, 0);
      this.g(40, Math.max(box.y1 - box.y0, (box.x1 - box.x0) / 1.6, 1e-3) * 1.1, 41, 1.6, 42, 50, 43, 0, 44, 0, 50, 0, 51, 0);
      this.g(71, 0, 72, 100, 73, 1, 74, 3, 75, 0, 76, 0, 77, 0, 78, 0);
    });
    const lt: [string, string, number[]][] = [
      ...(r12 ? [] : ([['ByBlock', '', []], ['ByLayer', '', []]] as [string, string, number[]][])),
      [r12 ? 'CONTINUOUS' : 'Continuous', 'Solid line', []],
      ['DASHED', 'Dashed __ __ __', [6, -3]],
      ['CENTER', 'Center ____ _ ____', [20, -3, 3, -3]],
    ];
    this.table('LTYPE', '5', lt.length, () => {
      for (const [name, text, dashes] of lt) {
        this.row('LTYPE', '5', 'AcDbLinetypeTableRecord');
        this.g(2, name, 70, 0, 3, text, 72, 65, 73, dashes.length, 40, dashes.reduce((s, d) => s + Math.abs(d), 0));
        for (const d of dashes) {
          this.g(49, d);
          if (!r12) this.g(74, 0);
        }
      }
    });
    const layers: Layer[] = doc.layers;
    this.table('LAYER', '2', layers.length, () => {
      for (const l of layers) {
        this.row('LAYER', '2', 'AcDbLayerTableRecord');
        const type = l.ltype === 'dashed' ? 'DASHED' : l.ltype === 'center' ? 'CENTER' : r12 ? 'CONTINUOUS' : 'Continuous';
        this.g(2, escapeText(this.layerNames.get(l.name)!), 70, l.locked ? 4 : 0, 62, l.visible ? l.color : -l.color, 6, type);
        if (!r12) this.g(290, l.plot ? 1 : 0, 370, -3, 390, 'F');
        this.g(1001, 'ELECTRODEDRAFT', 1070, l.fill ? 1 : 0);
      }
    });
    this.table('STYLE', '3', 1, () => {
      this.row('STYLE', '3', 'AcDbTextStyleTableRecord', '11');
      this.g(2, r12 ? 'STANDARD' : 'Standard', 70, 0, 40, 0, 41, 1, 50, 0, 71, 0, 42, 2.5, 3, 'txt', 4, '');
    });
    this.table('VIEW', '6', 0, () => undefined);
    this.table('UCS', '7', 0, () => undefined);
    this.table('APPID', '9', 2, () => {
      for (const n of ['ACAD', 'ELECTRODEDRAFT']) {
        this.row('APPID', '9', 'AcDbRegAppTableRecord');
        this.g(2, n, 70, 0);
      }
    });
    this.table(
      'DIMSTYLE', 'A', 1,
      () => {
        this.row('DIMSTYLE', 'A', 'AcDbDimStyleTableRecord', '12', 105);
        this.g(2, r12 ? 'STANDARD' : 'Standard', 70, 0);
        if (!r12) this.g(40, 1, 41, 2.5, 42, 0.625, 44, 1.25, 77, 1, 140, 2.5, 147, 0.625, 271, 4, 272, 4, 340, '11');
      },
      () => { if (!r12) this.g(100, 'AcDbDimStyleTable', 71, 1, 340, '12'); },
    );
    if (r12) return;
    const all: [string, string][] = [
      ['*Model_Space', '1F'],
      ['*Paper_Space', '1B'],
      ...blocks.map((n): [string, string] => [escapeText(this.blockNames.get(n)!), this.records.get(n)!]),
      ...this.dims.map((d): [string, string] => [d.name, this.records.get(d.name)!]),
    ];
    this.table('BLOCK_RECORD', '1', all.length, () => {
      for (const [n, h] of all) {
        this.row('BLOCK_RECORD', '1', 'AcDbBlockTableRecord', h);
        this.g(2, n);
      }
    });
  }

  private objects(): void {
    this.g(0, 'DICTIONARY', 5, 'C', 330, '0', 100, 'AcDbDictionary', 281, 1, 3, 'ACAD_GROUP', 350, 'D', 3, 'ACAD_PLOTSTYLENAME', 350, 'E');
    this.g(0, 'DICTIONARY', 5, 'D', 330, 'C', 100, 'AcDbDictionary', 281, 1);
    this.g(0, 'ACDBDICTIONARYWDFLT', 5, 'E', 330, 'C', 100, 'AcDbDictionary', 281, 1, 3, 'Normal', 350, 'F', 100, 'AcDbDictionaryWithDefault', 340, 'F');
    this.g(0, 'ACDBPLACEHOLDER', 5, 'F', 330, 'E');
  }

  private block(name: string, owner: string, base: Pt, entities: readonly Entity[]): void {
    const anonymous = /^\*D/.test(name) ? 1 : 0;
    this.g(0, 'BLOCK');
    if (!this.r12) this.g(5, this.next(), 330, owner, 100, 'AcDbEntity');
    this.g(8, '0');
    if (!this.r12) this.g(100, 'AcDbBlockBegin');
    this.g(2, name, 70, anonymous);
    this.pt(10, base);
    this.g(3, name, 1, '');
    for (const e of entities) this.entity(e, owner);
    this.g(0, 'ENDBLK');
    if (!this.r12) this.g(5, this.next(), 330, owner, 100, 'AcDbEntity');
    this.g(8, '0');
    if (!this.r12) this.g(100, 'AcDbBlockEnd');
  }

  private begin(type: string, e: Entity, owner: string, ...subs: string[]): void {
    this.g(0, type);
    if (!this.r12) this.g(5, this.next(), 330, owner, 100, 'AcDbEntity');
    this.g(8, escapeText(this.layerNames.get(e.layer) ?? '0'));
    if (e.color !== undefined) this.g(62, e.color);
    if (!this.r12) for (const s of subs) this.g(100, s);
  }

  /** Remember plate parts, so that they can be replaced after the file is opened again. */
  private tail(e: Entity): void {
    if (e.plate) this.g(1001, 'ELECTRODEDRAFT', 1000, 'PLATE');
  }

  private entity(e: Entity, owner: string): void {
    switch (e.type) {
      case 'line':
        this.begin('LINE', e, owner, 'AcDbLine');
        this.pt(10, e.p1);
        this.pt(11, e.p2);
        this.tail(e);
        break;
      case 'point':
        this.begin('POINT', e, owner, 'AcDbPoint');
        this.pt(10, e.p);
        break;
      case 'circle':
        this.begin('CIRCLE', e, owner, 'AcDbCircle');
        this.pt(10, e.c);
        this.g(40, e.r);
        break;
      case 'arc':
        this.begin('ARC', e, owner, 'AcDbCircle');
        this.pt(10, e.c);
        this.g(40, e.r);
        if (!this.r12) this.g(100, 'AcDbArc');
        this.g(50, deg(norm(e.a0)), 51, deg(norm(e.a1)));
        break;
      case 'ellipse':
        if (this.r12) {
          const [l] = flatten(e, FINE_TOL * 10);
          this.polyline(e, owner, l!.pts, l!.closed);
          break;
        }
        if (e.ratio > 1) {
          // DXF wants the longer axis first.
          const major = { x: -e.major.y * e.ratio, y: e.major.x * e.ratio };
          const full = sweep(e.a0, e.a1) > TAU - 1e-9;
          const q = Math.PI / 2;
          this.entity({ ...e, major, ratio: 1 / e.ratio, a0: full ? 0 : e.a0 - q, a1: full ? TAU : e.a1 - q }, owner);
          break;
        }
        this.begin('ELLIPSE', e, owner, 'AcDbEllipse');
        this.pt(10, e.c);
        this.pt(11, e.major);
        this.g(210, 0, 220, 0, 230, 1, 40, Math.max(e.ratio, 1e-6), 41, norm(e.a0), 42, norm(e.a0) + sweep(e.a0, e.a1));
        break;
      case 'polyline':
        this.polyline(e, owner, e.pts, e.closed);
        break;
      case 'hatch':
        if (this.r12) for (const l of e.loops) this.polyline(e, owner, l, true);
        else this.hatch(e, owner);
        break;
      case 'text':
        this.text(e, owner);
        break;
      case 'insert':
        if (!this.blockNames.has(e.block)) break;
        this.begin('INSERT', e, owner, e.cols * e.rows > 1 ? 'AcDbMInsertBlock' : 'AcDbBlockReference');
        this.g(2, escapeText(this.blockNames.get(e.block)!));
        this.pt(10, e.p);
        this.g(41, e.sx, 42, e.sy, 43, 1, 50, deg(e.rot));
        if (e.cols * e.rows > 1) this.g(70, e.cols, 71, e.rows, 44, e.dx, 45, e.dy);
        break;
      case 'dim': {
        const name = `*D${this.dims.length + 1}`;
        this.dims.push({ name, entities: dimGeometry(e).map((x) => ({ ...x, layer: e.layer })) });
        this.records.set(name, this.next());
        if (this.r12) {
          this.begin('INSERT', e, owner);
          this.g(2, name);
          this.pt(10, { x: 0, y: 0 });
          break;
        }
        const [a, b] = dimFeet(e);
        this.begin('DIMENSION', e, owner, 'AcDbDimension');
        this.g(2, name);
        this.pt(10, b);
        this.pt(11, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        this.g(70, 32, 1, e.text ? escapeMText(e.text) : '', 71, 5, 42, Number(fmt(Math.hypot(a.x - b.x, a.y - b.y), 9)), 3, 'Standard');
        this.g(100, 'AcDbAlignedDimension');
        this.pt(13, e.p1);
        this.pt(14, e.p2);
        this.g(50, deg(e.angle), 100, 'AcDbRotatedDimension');
        // Text height override, so that the dimension keeps its size when regenerated.
        this.g(1001, 'ACAD', 1000, 'DSTYLE', 1002, '{', 1070, 140, 1040, e.h, 1070, 41, 1040, e.h);
        if (e.factor !== undefined && e.factor !== 1) this.g(1070, 144, 1040, e.factor);
        this.g(1002, '}');
        this.tail(e);
        break;
      }
    }
  }

  private polyline(e: Entity, owner: string, pts: readonly Vertex[], closed: boolean): void {
    if (pts.length < 2) return;
    if (!this.r12) {
      this.begin('LWPOLYLINE', e, owner, 'AcDbPolyline');
      this.g(90, pts.length, 70, closed ? 1 : 0, 43, 0);
      for (const p of pts) {
        this.pt(10, p, false);
        if (p.b) this.g(42, p.b);
      }
      this.tail(e);
      return;
    }
    this.begin('POLYLINE', e, owner);
    this.g(66, 1);
    this.pt(10, { x: 0, y: 0 });
    this.g(70, closed ? 1 : 0);
    this.tail(e);
    const layer = escapeText(this.layerNames.get(e.layer) ?? '0');
    for (const p of pts) {
      this.g(0, 'VERTEX', 8, layer);
      this.pt(10, p);
      if (p.b) this.g(42, p.b);
    }
    this.g(0, 'SEQEND', 8, layer);
  }

  private hatch(e: Extract<Entity, { type: 'hatch' }>, owner: string): void {
    this.begin('HATCH', e, owner, 'AcDbHatch');
    this.pt(10, { x: 0, y: 0 });
    this.g(210, 0, 220, 0, 230, 1, 2, e.solid ? 'SOLID' : 'ANSI31', 70, e.solid ? 1 : 0, 71, 0, 91, e.loops.length);
    e.loops.forEach((l, i) => {
      const bulge = l.some((p) => p.b) ? 1 : 0;
      this.g(92, i === 0 ? 3 : 2, 72, bulge, 73, 1, 93, l.length);
      for (const p of l) {
        this.pt(10, p, false);
        if (bulge) this.g(42, p.b ?? 0);
      }
      this.g(97, 0);
    });
    this.g(75, 0, 76, 1);
    if (!e.solid) this.g(52, 0, 41, 1, 77, 0, 78, 1, 53, 45, 43, 0, 44, 0, 45, -2.245, 46, 2.245, 79, 0);
    this.g(98, 0);
    this.tail(e);
  }

  private text(e: TextEntity, owner: string): void {
    const lines = e.text.split('\n');
    if (lines.length > 1 && !this.r12) {
      this.begin('MTEXT', e, owner, 'AcDbMText');
      this.pt(10, e.p);
      const row = e.va === 3 ? 0 : e.va === 2 ? 1 : 2;
      this.g(40, e.h, 41, 0, 71, row * 3 + e.ha + 1, 72, 1);
      const body = escapeMText(e.text);
      const chunks = body.match(/[\s\S]{1,250}/g) ?? [''];
      chunks.forEach((c, i) => this.g(i === chunks.length - 1 ? 1 : 3, c));
      this.g(7, 'Standard', 50, deg(e.rot));
      this.tail(e);
      return;
    }
    const total = (lines.length - 1) * LINE_SPACING * e.h;
    const first = e.va === 3 ? 0 : e.va === 2 ? total / 2 : total;
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const p = polar(e.p, first - i * LINE_SPACING * e.h, e.rot + Math.PI / 2);
      this.begin('TEXT', e, owner, 'AcDbText');
      this.pt(10, p);
      this.g(40, e.h, 1, escapeText(line), 50, deg(e.rot), 7, this.r12 ? 'STANDARD' : 'Standard', 72, e.ha);
      if (e.ha || e.va) this.pt(11, p);
      if (!this.r12) this.g(100, 'AcDbText');
      this.g(73, e.va);
      this.tail(e);
    });
  }
}
