import type { Box, Doc, Entity, InsertEntity, Layer, Pt, TextEntity } from '../core/types';
import { aciRgb } from '../core/color';
import { LINE_SPACING, cellMatrix, dimGeometry, effectiveLayer, extents, flatten, isClosedShape } from '../core/entity';
import { bulgeArc, det, fmt, isEmpty, mul, rotation, translation, type Mat } from '../core/geom';

const MM = 72 / 25.4;
/** Largest page edge that PDF viewers accept without a user unit: 14400 pt. */
export const MAX_PAGE = 14400 / MM;

export interface TitleBlock {
  company: string;
  title: string;
  drawingNo: string;
  revision: string;
  author: string;
  date: string;
  note: string;
}
export interface PdfOptions {
  /** Page size in mm. */
  pageW: number;
  pageH: number;
  margin: number;
  /** Paper length divided by drawing length, or null to fit the page. */
  scale: number | null;
  /** Mirror left-right for emulsion-side film. */
  mirror: boolean;
  /** Clear pattern on a black background. */
  negative: boolean;
  mono: boolean;
  /** Only draw layers that represent printed area. */
  artworkOnly: boolean;
  /** Stroke width on paper in mm. */
  lineWidth: number;
  titleBlock: TitleBlock | null;
}

export const PAPER: Record<string, [number, number]> = {
  A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189],
};
const TITLE_H = 24;

/** Drop layers that must not be plotted, including their use inside blocks. */
export const plotDoc = (doc: Doc, artworkOnly: boolean): Doc =>
  filterDoc(doc, (l) => l.visible && l.plot, (l) => !artworkOnly || l.fill, (e) => !artworkOnly || isArtwork(e));

/** Open lines have no printed width, so film only carries closed outlines and lettering. */
const isArtwork = (e: Entity): boolean => e.type === 'text' || isClosedShape(e);

/** What a film shows and what it leaves out, by layer and object. */
export function filmContent(doc: Doc): { printed: string[]; omitted: string[]; open: number } {
  const plot = plotDoc(doc, false);
  const filled = new Set(doc.layers.filter((l) => l.fill).map((l) => l.name));
  const printed = new Set<string>();
  const omitted = new Set<string>();
  let open = 0;
  // Layers are already resolved inside the blocks of a plot document.
  for (const e of [plot.entities, ...Object.values(plot.blocks).map((b) => b.entities)].flat()) {
    if (e.type === 'insert') continue;
    if (!filled.has(e.layer)) omitted.add(e.layer);
    else if (isArtwork(e)) printed.add(e.layer);
    else open++;
  }
  return { printed: [...printed], omitted: [...omitted], open };
}

/**
 * Keep geometry on layers that pass both tests. Inserts only need the first one, because
 * their content may be on other layers.
 */
export function filterDoc(
  doc: Doc,
  shown: (l: Layer) => boolean,
  wanted: (l: Layer) => boolean,
  keep: (e: Entity) => boolean = () => true,
): Doc {
  const layers = new Map(doc.layers.map((l) => [l.name, l]));
  const on = (l: Layer | undefined): boolean => !l || (shown(l) && wanted(l));
  const memo = new Map<string, string>();
  const blocks: Doc['blocks'] = {};
  const filter = (list: readonly Entity[], parent: string | null): Entity[] =>
    list.flatMap((e): Entity[] => {
      const name = effectiveLayer(e, parent);
      if (e.type === 'insert') {
        const layer = layers.get(name);
        if (!doc.blocks[e.block] || (layer && !shown(layer))) return [];
        const key = `${e.block}|${name}`;
        let copy = memo.get(key);
        if (copy === undefined) {
          copy = `${memo.size}`;
          memo.set(key, copy);
          const b = doc.blocks[e.block]!;
          blocks[copy] = { name: copy, base: b.base, entities: filter(b.entities, name) };
        }
        return blocks[copy]!.entities.length ? [{ ...e, layer: name, block: copy }] : [];
      }
      return on(layers.get(name)) && keep(e) ? [{ ...e, layer: name }] : [];
    });
  const entities = filter(doc.entities, null);
  return { layers: doc.layers, blocks, entities };
}

export interface PdfLayout {
  /** Resolved scale: paper length / drawing length. */
  scale: number;
  box: Box;
  /** Size available for the drawing on the page. */
  areaW: number;
  areaH: number;
  fits: boolean;
}
export function pdfLayout(plot: Doc, o: PdfOptions): PdfLayout {
  const box = extents(plot);
  if (isEmpty(box)) throw new Error('There is nothing to plot. Check layer visibility.');
  const areaW = o.pageW - 2 * o.margin;
  const areaH = o.pageH - 2 * o.margin - (o.titleBlock ? TITLE_H : 0);
  if (!(areaW > 0 && areaH > 0)) throw new Error('The margins leave no drawing area on this page.');
  if (o.pageW > MAX_PAGE || o.pageH > MAX_PAGE) throw new Error(`PDF pages are limited to ${Math.floor(MAX_PAGE)} mm.`);
  const w = Math.max(box.x1 - box.x0, 1e-6);
  const h = Math.max(box.y1 - box.y0, 1e-6);
  const inset = o.scale === null ? 0.96 : 1;
  const scale = o.scale ?? Math.min((areaW * inset) / w, (areaH * inset) / h);
  return { scale, box, areaW, areaH, fits: w * scale <= areaW + 1e-6 && h * scale <= areaH + 1e-6 };
}

/** Helvetica advance widths for ASCII 32-126, in 1/1000 em. */
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
  556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const CAP = 0.718;
const isLatin = (s: string): boolean => /^[\x20-\x7e\xa0-\xff]*$/.test(s);
/** Line width in em. */
function lineWidthEm(s: string): number {
  const latin = isLatin(s);
  let w = 0;
  for (const c of s) {
    const n = c.charCodeAt(0);
    w += latin ? (HELV[n - 32] ?? 556) : n < 0x80 ? 500 : 1000;
  }
  return w / 1000;
}
const n6 = (v: number): string => fmt(v, 7);
const matrix = (m: Mat): string => m.map(n6).join(' ');

type Ink = (e: Entity) => string;

class Content {
  readonly forms: string[] = [];
  private formIds = new Map<string, number>();
  private fills: Set<string>;
  private tol: number;

  constructor(
    private readonly doc: Doc,
    private readonly ink: Ink,
    private readonly stroke: number,
    scale: number,
  ) {
    this.fills = new Set(doc.layers.filter((l) => l.fill).map((l) => l.name));
    // 1 um on paper, and never coarser than 1 um on the product.
    this.tol = Math.min(1e-3, 1e-3 / scale);
  }
  private form(content: string): number {
    return this.forms.push(content) - 1;
  }

  private path(e: Entity): string {
    let s = '';
    const p = (q: Pt): string => `${n6(q.x)} ${n6(q.y)}`;
    for (const l of this.curves(e)) s += l;
    if (s) return s;
    for (const l of flatten(e, this.tol)) {
      if (l.pts.length < 2) continue;
      s += `${p(l.pts[0]!)} m\n${l.pts.slice(1).map((q) => `${p(q)} l\n`).join('')}${l.closed ? 'h\n' : ''}`;
    }
    return s;
  }
  /** Straight and arc polylines and circles as exact lines and Bezier arcs. */
  private curves(e: Entity): string[] {
    const loops =
      e.type === 'polyline' ? [{ pts: e.pts, closed: e.closed }]
      : e.type === 'hatch' ? e.loops.map((pts) => ({ pts, closed: true }))
      : e.type === 'circle' ? [{ pts: [{ x: e.c.x + e.r, y: e.c.y, b: 1 }, { x: e.c.x - e.r, y: e.c.y, b: 1 }], closed: true }]
      : [];
    return loops.filter((l) => l.pts.length > 1).map(({ pts, closed }) => {
      let s = `${n6(pts[0]!.x)} ${n6(pts[0]!.y)} m\n`;
      const last = closed ? pts.length : pts.length - 1;
      for (let i = 0; i < last; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        const bulge = (a as { b?: number }).b;
        if (!bulge) {
          if (i < pts.length - 1) s += `${n6(b.x)} ${n6(b.y)} l\n`;
          continue;
        }
        const arc = bulgeArc(a, b, bulge);
        const n = Math.ceil(Math.abs(arc.angle) / (Math.PI / 4) - 1e-9);
        const step = arc.angle / n;
        const k = (4 / 3) * Math.tan(step / 4) * arc.r;
        for (let j = 0; j < n; j++) {
          const t0 = arc.a0 + step * j;
          const t1 = t0 + step;
          const end = j === n - 1 ? b : { x: arc.c.x + arc.r * Math.cos(t1), y: arc.c.y + arc.r * Math.sin(t1) };
          s += `${n6(arc.c.x + arc.r * Math.cos(t0) - k * Math.sin(t0))} ${n6(arc.c.y + arc.r * Math.sin(t0) + k * Math.cos(t0))} `;
          s += `${n6(end.x + k * Math.sin(t1))} ${n6(end.y - k * Math.cos(t1))} ${n6(end.x)} ${n6(end.y)} c\n`;
        }
      }
      return s + (closed ? 'h\n' : '');
    });
  }

  text(e: TextEntity): string {
    const size = e.h / CAP;
    const lines = e.text.split('\n');
    const total = (lines.length - 1) * LINE_SPACING * e.h;
    const first = e.va === 3 ? -e.h : e.va === 2 ? total / 2 - e.h / 2 : total;
    const base = mul(translation(e.p.x, e.p.y), rotation(e.rot));
    let s = `BT\n${this.ink(e)} rg\n`;
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const x = (-lineWidthEm(line) * size * e.ha) / 2;
      const latin = isLatin(line);
      const hex = Array.from({ length: line.length }, (_, k) => line.charCodeAt(k).toString(16).padStart(latin ? 2 : 4, '0')).join('');
      s += `/${latin ? 'F1' : 'F2'} ${n6(size)} Tf\n${matrix(mul(base, translation(x, first - i * LINE_SPACING * e.h)))} Tm\n<${hex}> Tj\n`;
    });
    return s + 'ET\n';
  }

  /** Content stream for a list of entities in their local coordinates (mm). */
  draw(entities: readonly Entity[], k = 1): string {
    let s = '';
    const fills = new Map<string, { ink: string; d: string }>();
    const strokes = new Map<string, string>();
    const join = (m: Map<string, string>, key: string, v: string): void => void m.set(key, (m.get(key) ?? '') + v);
    const visit = (list: readonly Entity[]): void => {
      for (const e of list) {
        if (e.type === 'text') s += this.text(e);
        else if (e.type === 'dim') visit(dimGeometry(e));
        else if (e.type === 'insert') s += this.insert(e, k);
        else if (e.type === 'hatch' && (e.solid || this.fills.has(e.layer))) s += `${this.ink(e)} rg\n${this.path(e)}f*\n`;
        else if (this.fills.has(e.layer) && isClosedShape(e)) {
          const f = fills.get(e.layer);
          if (f) f.d += this.path(e);
          else fills.set(e.layer, { ink: this.ink(e), d: this.path(e) });
        }
        else if (e.type === 'point') {
          const r = (this.stroke / k) * 2;
          const d = `${n6(e.p.x - r)} ${n6(e.p.y)} m\n${n6(e.p.x + r)} ${n6(e.p.y)} l\n${n6(e.p.x)} ${n6(e.p.y - r)} m\n${n6(e.p.x)} ${n6(e.p.y + r)} l\n`;
          join(strokes, `${this.ink(e)}|continuous`, d);
        } else {
          const lt = this.doc.layers.find((l) => l.name === e.layer)?.ltype ?? 'continuous';
          join(strokes, `${this.ink(e)}|${lt}`, this.path(e));
        }
      }
    };
    visit(entities);
    // Overlaps within a layer follow the even-odd rule, as on screen.
    for (const { ink, d } of fills.values()) s += `${ink} rg\n${d}f*\n`;
    const unit = this.stroke / k;
    for (const [key, d] of strokes) {
      const [ink, lt] = key.split('|');
      const dash = lt === 'dashed' ? [12, 6] : lt === 'center' ? [40, 6, 6, 6] : [];
      s += `${ink} RG ${n6(unit)} w [${dash.map((v) => n6(v * unit)).join(' ')}] 0 d\n${d}S\n`;
    }
    return s;
  }

  private insert(e: InsertEntity, k: number): string {
    const block = this.doc.blocks[e.block];
    if (!block?.entities.length) return '';
    const inner = k * (Math.sqrt(Math.abs(e.sx * e.sy)) || 1);
    const key = `${e.block}|${inner.toPrecision(6)}`;
    let id = this.formIds.get(key);
    if (id === undefined) {
      id = this.form(this.draw(block.entities, inner));
      this.formIds.set(key, id);
    }
    const put = (m: Mat, f: number): string => `q ${matrix(m)} cm /X${f} Do Q\n`;
    const column = (i: number, j: number, f: number): string => put(cellMatrix(e, block.base, i, j), f);
    if (e.cols === 1 || e.rows === 1) {
      let s = '';
      for (let j = 0; j < e.rows; j++) for (let i = 0; i < e.cols; i++) s += column(i, j, id);
      return s;
    }
    // One form holds a full row, so the file grows with columns + rows, not their product.
    let row = '';
    for (let i = 0; i < e.cols; i++) row += column(i, 0, id);
    const rowForm = this.form(row);
    const o = cellMatrix(e, block.base, 0, 0);
    let s = '';
    for (let j = 0; j < e.rows; j++) {
      const c = cellMatrix(e, block.base, 0, j);
      s += put(translation(c[4] - o[4], c[5] - o[5]), rowForm);
    }
    return s;
  }
}

/** Render the visible, plottable content of model space as a one-page vector PDF. */
export async function writePdf(doc: Doc, o: PdfOptions): Promise<Uint8Array> {
  const plot = plotDoc(doc, o.artworkOnly);
  const layout = pdfLayout(plot, o);
  if (!layout.fits) throw new Error('The drawing does not fit on the page at this scale.');
  const { scale, box } = layout;
  const colors = new Map(doc.layers.map((l) => [l.name, l.color]));
  const ink: Ink = (e) => {
    if (o.negative) return '1 1 1';
    const aci = e.color ?? colors.get(e.layer) ?? 7;
    if (o.mono || aci === 7 || aci === 255) return '0 0 0';
    return aciRgb(aci).map((v) => fmt(v / 255, 3)).join(' ');
  };
  const content = new Content(plot, ink, o.lineWidth / scale, scale);
  const body = content.draw(plot.entities);

  const cx = o.pageW / 2;
  const cy = o.pageH - o.margin - layout.areaH / 2;
  const sx = o.mirror ? -scale : scale;
  const view: Mat = [sx, 0, 0, scale, cx - (sx * (box.x0 + box.x1)) / 2, cy - (scale * (box.y0 + box.y1)) / 2];
  if (Math.abs(det(view)) === 0) throw new Error('Invalid plot scale.');
  let page = `${n6(MM)} 0 0 ${n6(MM)} 0 0 cm\n`;
  if (o.negative) {
    const x = o.margin;
    page += `0 0 0 rg ${n6(x)} ${n6(cy - layout.areaH / 2)} ${n6(layout.areaW)} ${n6(layout.areaH)} re f\n`;
  }
  page += `q\n${matrix(view)} cm\n${body}Q\n`;
  if (o.titleBlock) page += titleBlock(content, o, o.titleBlock, scale);

  return assemble(page, content.forms, o.pageW * MM, o.pageH * MM);
}

function titleBlock(content: Content, o: PdfOptions, t: TitleBlock, scale: number): string {
  const x0 = o.margin;
  const x1 = o.pageW - o.margin;
  const y0 = o.margin;
  const top = y0 + TITLE_H;
  const W = x1 - x0;
  let s = `0 0 0 RG 0 0 0 rg 0.35 w [] 0 d\n${n6(x0)} ${n6(y0)} ${n6(W)} ${n6(o.pageH - 2 * o.margin)} re S\n0.18 w\n`;
  const line = (ax: number, ay: number, bx: number, by: number): void => {
    s += `${n6(ax)} ${n6(ay)} m ${n6(bx)} ${n6(by)} l S\n`;
  };
  line(x0, top, x1, top);
  line(x0, y0 + TITLE_H / 2, x1, y0 + TITLE_H / 2);
  const ratio = scale >= 1 ? `${fmt(scale, 4)}:1` : `1:${fmt(1 / scale, 4)}`;
  const view = [o.mirror ? 'MIRRORED' : '', o.negative ? 'NEGATIVE' : ''].filter(Boolean).join(', ') || 'NORMAL';
  const rows: [string, string, number][][] = [
    [['COMPANY', t.company, 0.26], ['TITLE', t.title, 0.44], ['DRAWING NO.', t.drawingNo, 0.2], ['REV.', t.revision, 0.1]],
    [['DRAWN BY', t.author, 0.16], ['DATE', t.date, 0.16], ['SCALE', ratio, 0.14], ['UNIT', 'mm', 0.08], ['VIEW', view, 0.16], ['NOTE', t.note, 0.3]],
  ];
  rows.forEach((row, r) => {
    const y = y0 + (r === 0 ? TITLE_H / 2 : 0);
    let x = x0;
    row.forEach(([label, value, share], i) => {
      if (i) line(x, y, x, y + TITLE_H / 2);
      const w = W * share;
      const put = (text: string, py: number, want: number): void => {
        if (!text) return;
        const h = Math.min(want, ((w - 3) / (lineWidthEm(text) || 1)) * CAP);
        s += content.text({ type: 'text', layer: '0', color: 7, p: { x: x + 1.5, y: y + py }, h, rot: 0, text, ha: 0, va: 0 }).replace('1 1 1 rg', '0 0 0 rg');
      };
      put(label, 8.6, 1.6);
      put(value.replace(/\s+/g, ' '), 2.8, 3.2);
      x += w;
    });
  });
  return s;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function assemble(page: string, forms: string[], w: number, h: number): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (d: Uint8Array | string): void => {
    const b = typeof d === 'string' ? enc.encode(d) : d;
    parts.push(b);
    size += b.length;
  };
  const object = (body: string): void => {
    offsets.push(size);
    push(`${offsets.length} 0 obj\n${body}\nendobj\n`);
  };
  const stream = async (dict: string, data: string): Promise<void> => {
    const z = await deflate(enc.encode(data));
    offsets.push(size);
    push(`${offsets.length} 0 obj\n<< ${dict} /Filter /FlateDecode /Length ${z.length} >>\nstream\n`);
    push(z);
    push('\nendstream\nendobj\n');
  };
  const FIRST_FORM = 9;
  push('%PDF-1.5\n%âãÏÓ\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(w, 4)} ${fmt(h, 4)}] /Resources 8 0 R /Contents 4 0 R >>`);
  await stream('', page);
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  // Japanese text uses the standard, non-embedded CID font; viewers substitute a local font.
  object(
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5-UniJIS-UTF16-H /Encoding /UniJIS-UTF16-H /DescendantFonts [ << /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 /W [1 94 500] >> ] >>',
  );
  object('<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [-92 -250 1010 922] /ItalicAngle 0 /Ascent 752 /Descent -221 /CapHeight 737 /StemV 114 >>');
  const names = forms.map((_, i) => `/X${i} ${FIRST_FORM + i} 0 R`).join(' ');
  object(`<< /Font << /F1 5 0 R /F2 6 0 R >> /XObject << ${names} >> >>`);
  const big = 1e6;
  for (const f of forms)
    await stream(`/Type /XObject /Subtype /Form /BBox [-${big} -${big} ${big} ${big}] /Resources 8 0 R`, f);
  const start = size;
  push(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
