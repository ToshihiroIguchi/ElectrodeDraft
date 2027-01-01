import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Doc, Entity } from '../src/core/types';
import { bounds, dimText, extents } from '../src/core/entity';
import { makeInsert, makeLayer, newDoc } from '../src/core/doc';
import { decodeDxf, readDxf } from '../src/io/dxfReader';
import { writeDxf } from '../src/io/dxfWriter';
import { convertDwg, readDwg } from '../src/io/dwg';
import { plainMText, wrapText } from '../src/io/mtext';
import { pdfLayout, filmContent, plotDoc, writePdf, type PdfOptions } from '../src/io/pdf';
import { loadLib } from './helpers';

const layer = 'PATTERN';
const shapes: Entity[] = [
  { type: 'line', layer, p1: { x: 0.123456789, y: 0 }, p2: { x: 1, y: -2 }, color: 3 },
  { type: 'polyline', layer, closed: true, pts: [{ x: 0, y: 0, b: 0.5 }, { x: 1, y: 0 }, { x: 1, y: 1 }] },
  { type: 'circle', layer: 'MARKS', c: { x: 1, y: 2 }, r: 0.05 },
  { type: 'arc', layer: 'CENTER', c: { x: 1, y: 2 }, r: 3, a0: 0.5, a1: 0.2 },
  { type: 'ellipse', layer: 'CENTER', c: { x: 1, y: 2 }, major: { x: 1, y: 1 }, ratio: 0.5, a0: 0, a1: 2 },
  { type: 'text', layer: 'NOTES', p: { x: 1, y: 1 }, h: 2, rot: 0.5, text: '内部電極 Ø0.5 {a}\\b', ha: 1, va: 2 },
  { type: 'text', layer: 'NOTES', p: { x: 1, y: 1 }, h: 2, rot: 0, text: 'MESH\n線径 18 {x}', ha: 0, va: 3 },
  { type: 'hatch', layer, solid: true, loops: [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], [{ x: 2, y: 1, b: 1 }, { x: 3, y: 1, b: 1 }]] },
  { type: 'dim', layer: 'NOTES', p1: { x: 0, y: 0 }, p2: { x: 5, y: 1 }, at: { x: 5, y: 3 }, angle: 0, h: 2.5 },
  { type: 'point', layer: '0', p: { x: 7, y: 7 } },
  makeInsert('電極 A', { x: 1, y: 2 }, { cols: 100, rows: 50, dx: 1.5, dy: 0.9, sx: -1, sy: -1, rot: Math.PI / 2 }),
];
const doc: Doc = {
  layers: [...newDoc().layers, makeLayer('レイヤ1', { color: 140, visible: false, locked: true, plot: false, ltype: 'dashed' })],
  blocks: { '電極 A': { name: '電極 A', base: { x: 0.1, y: 0.2 }, entities: [shapes[1]!] } },
  entities: shapes,
};
/** Compare nested values with a tolerance for the rounding in the file. */
function same(a: unknown, b: unknown, path = ''): void {
  if (typeof b === 'number') expect(a as number, path).toBeCloseTo(b, 9);
  else if (b && typeof b === 'object') for (const k of Object.keys(b)) same((a as Record<string, unknown>)?.[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
  else expect(a, path).toEqual(b);
}

describe('DXF', () => {
  it('round-trips every entity type, layers and Japanese names', () => {
    const r = readDxf(writeDxf(doc));
    expect(r.notes).toEqual([]);
    expect(r.doc.entities.map((e) => e.type)).toEqual(shapes.map((e) => e.type));
    same(r.doc.entities, shapes);
    expect(r.doc.layers).toEqual(doc.layers);
    same(r.doc.blocks, doc.blocks);
    // A second pass must not drift.
    expect(writeDxf(r.doc)).toBe(writeDxf(readDxf(writeDxf(r.doc)).doc));
  });
  it('writes R12 with the same extents and the array intact', () => {
    const text = writeDxf(doc, 'R12');
    expect(text).toContain('AC1009');
    expect(text).not.toMatch(/LWPOLYLINE|HATCH|ELLIPSE|AcDb/);
    const r = readDxf(text);
    expect(r.doc.entities.find((e) => e.type === 'insert' && e.cols === 100)).toMatchObject({ rows: 50, dx: 1.5 });
    const art = (d: Doc) => extents(d, d.entities.filter((e) => e.layer === 'PATTERN'));
    const [a, b] = [art(r.doc), art(doc)];
    for (const k of ['x0', 'y0', 'x1', 'y1'] as const) expect(a[k]).toBeCloseTo(b[k], 4);
  });
  const file = (entities: string, header = ''): string =>
    `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
  it('converts inches and keeps block scale', () => {
    const r = readDxf(file('0\nCIRCLE\n8\nA\n10\n1\n20\n0\n40\n2\n', '9\n$INSUNITS\n70\n1\n'));
    expect(r.doc.entities[0]).toMatchObject({ c: { x: 25.4, y: 0 }, r: 50.8, layer: 'A' });
    expect(r.notes[0]).toMatch(/25.4/);
  });
  it('handles mirrored extrusion, splines and unsupported entities', () => {
    const r = readDxf(file(
      '0\nCIRCLE\n8\n0\n10\n1\n20\n0\n40\n2\n230\n-1\n' +
      '0\nSPLINE\n8\n0\n71\n2\n40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n10\n0\n20\n0\n10\n1\n20\n2\n10\n2\n20\n0\n' +
      '0\n3DFACE\n8\n0\n10\n0\n20\n0\n' +
      '0\nLWPOLYLINE\n8\n0\n90\n2\n43\n0.2\n10\n0\n20\n0\n10\n1\n20\n0\n'));
    expect(r.doc.entities[0]).toMatchObject({ c: { x: -1, y: 0 } });
    const b = bounds({}, r.doc.entities[1]!);
    expect([b.x1, b.y1]).toEqual([2, 1]);
    expect(r.notes.join(' ')).toMatch(/3DFACE \(1\)/);
    expect(r.notes.join(' ')).toMatch(/line width/);
  });
  it('closes outlines whose ends meet', () => {
    const pts = (list: number[][]): string => list.map(([x, y, b]) => `10\n${x}\n20\n${y}\n${b ? `42\n${b}\n` : ''}`).join('');
    const poly = (list: number[][]): string => `0\nLWPOLYLINE\n8\nA\n70\n0\n${pts(list)}`;
    const old = `0\nPOLYLINE\n8\nA\n70\n0\n${[[0, 0], [1, 0], [1, 1], [0, 0]].map((v) => `0\nVERTEX\n8\nA\n${pts([v])}`).join('')}0\nSEQEND\n`;
    const r = readDxf(file(
      poly([[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]) + poly([[0, 0, 1], [1, 0, 1], [0, 0]]) + old +
      poly([[0, 0], [1, 0], [0, 0]]) + poly([[0, 0], [1, 0], [1, 1], [0, 0.01]])));
    expect(r.doc.entities.map((e) => e.type === 'polyline' && [e.closed, e.pts.length])).toEqual([[true, 4], [true, 2], [true, 3], [false, 3], [false, 4]]);
  });
  it('leaves out hidden objects together with their parts', () => {
    const r = readDxf(file(
      '0\nPOLYLINE\n8\nA\n60\n1\n0\nVERTEX\n10\n0\n20\n0\n0\nVERTEX\n10\n1\n20\n0\n0\nSEQEND\n' +
      '0\nINSERT\n2\nX\n60\n1\n66\n1\n0\nATTRIB\n1\nhidden\n0\nSEQEND\n' +
      '0\nCIRCLE\n8\nA\n60\n0\n10\n0\n20\n0\n40\n1\n'));
    expect(r.doc.entities.map((e) => e.type)).toEqual(['circle']);
    expect(r.notes.join(' ')).toMatch(/2 hidden object/);
  });
  it('keeps the text height of each dimension', () => {
    const small: Entity = { type: 'dim', layer: 'NOTES', p1: { x: 0, y: 0 }, p2: { x: 1.2, y: 0 }, at: { x: 1.2, y: 0.3 }, angle: 0, h: 0.1 };
    const r = readDxf(writeDxf({ ...doc, entities: [small, { ...small, h: 4 }] }));
    expect(r.doc.entities.map((e) => e.type === 'dim' && e.h)).toEqual([0.1, 4]);
  });
  it('drops cyclic and missing block references', () => {
    const block = (n: string, ref: string): string => `0\nBLOCK\n2\n${n}\n10\n0\n20\n0\n0\nINSERT\n2\n${ref}\n10\n0\n20\n0\n0\nENDBLK\n`;
    const r = readDxf(`0\nSECTION\n2\nBLOCKS\n${block('A', 'B')}${block('B', 'a')}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nA\n0\nINSERT\n2\nNONE\n0\nENDSEC\n0\nEOF\n`);
    expect(r.notes.join(' ')).toMatch(/2 block reference/);
    expect(r.doc.entities).toHaveLength(1);
  });
  it('decodes Shift_JIS drawings and rejects other files', () => {
    const head = new TextEncoder().encode('9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\nANSI_932\n');
    const bytes = new Uint8Array([...head, 0x93, 0x64, 0x8b, 0xc9]);
    expect(decodeDxf(bytes).endsWith('電極')).toBe(true);
    expect(() => readDxf('hello\nworld\n')).toThrow(/Invalid DXF/);
    expect(() => readDxf('0\nEOF\n')).toThrow(/not a valid/);
  });
  it('simplifies MTEXT markup', () => {
    expect(plainMText('{\\fArial|b0;A\\H2x;B}\\PC\\S1/2; \\{x\\} %%c\\U+96FB')).toBe('AB\nC1/2 {x} Ø電');
  });
});

describe('DWG', () => {
  it('reads a DWG 2018 file through LibreDWG', async () => {
    const b = readFileSync('tests/fixtures/libredwg_sample_2018.dwg');
    const r = readDwg(await loadLib(), b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer);
    expect(r.doc.entities.map((e) => e.type).sort()).toEqual(['circle', 'line', 'line', 'line', 'polyline', 'text']);
    const e = extents(r.doc);
    expect(e.x1).toBeCloseTo(219.681263, 5);
    expect(e.y0).toBeCloseTo(-85.304241, 5);
  }, 30_000);
});

it('leaves out hidden DWG objects', async () => {
  const b = readFileSync('tests/fixtures/libredwg_sample_2018.dwg');
  const lib = await loadLib();
  const data = lib.dwg_read_data(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer, 0)!;
  const db = lib.convert(data);
  db.entities.find((e) => e.type === 'CIRCLE')!.isVisible = false;
  const r = convertDwg(db);
  expect(r.doc.entities.some((e) => e.type === 'circle')).toBe(false);
  expect(r.notes.join(' ')).toMatch(/1 hidden object/);
}, 30_000);

describe('PDF', () => {
  const options: PdfOptions = { pageW: 420, pageH: 297, margin: 10, scale: null, mirror: false, negative: false, mono: true, artworkOnly: false, lineWidth: 0.13, titleBlock: null };
  it('fits, checks the page size and filters layers', () => {
    const plot = plotDoc(doc, true);
    expect(plot.entities.every((e) => ['PATTERN', 'MARKS'].includes(e.layer))).toBe(true);
    expect(pdfLayout(plot, options).fits).toBe(true);
    expect(pdfLayout(plot, { ...options, scale: 50 }).fits).toBe(false);
    expect(() => pdfLayout(plotDoc(newDoc(), false), options)).toThrow(/nothing to plot/);
  });
  it('prints only closed artwork on film and names the rest', () => {
    const c = filmContent(doc);
    expect(c.printed.sort()).toEqual(['MARKS', 'PATTERN']);
    expect(c.omitted).toEqual(expect.arrayContaining(['CENTER', 'NOTES']));
    expect(c.open).toBe(1);
    expect(plotDoc(doc, true).entities.some((e) => e.type === 'line')).toBe(false);
  });
  it('stays small for huge arrays and has a valid cross-reference table', async () => {
    const big: Doc = { ...doc, entities: [makeInsert('電極 A', { x: 0, y: 0 }, { cols: 1000, rows: 1000, dx: 2, dy: 2 })] };
    const bytes = await writePdf(big, options);
    expect(bytes.length).toBeLessThan(200_000);
    const text = new TextDecoder('latin1').decode(bytes);
    const start = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    [...text.slice(start).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => expect(text.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });
});

describe('foreign drawings', () => {
  const file = (entities: string, tables = ''): string =>
    `0\nSECTION\n2\nTABLES\n${tables}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
  const dim = (extra: string): string => `0\nDIMENSION\n8\nA\n70\n0\n${extra}10\n12\n20\n3\n13\n0\n23\n0\n14\n12\n24\n0\n`;
  const style = (name: string, factor: number): string => `0\nDIMSTYLE\n2\n${name}\n140\n3\n40\n1\n144\n${factor}\n`;

  it('applies the value factor of the dimension style or its override', () => {
    const over = (v: number): string => `1001\nACAD\n1000\nDSTYLE\n1002\n{\n1070\n144\n1040\n${v}\n1002\n}\n`;
    const r = readDxf(file(dim('3\nENLARGED\n') + dim('3\nPAPER\n') + dim('3\nENLARGED\n') + over(0.5), style('Enlarged', 0.1) + style('Paper', -0.1)));
    const shown = (d: Doc) => d.entities.map((e) => e.type === 'dim' && [dimText(e), e.h]);
    expect(shown(r.doc)).toEqual([['1.2', 3], ['12', 3], ['6', 3]]);
    expect(shown(readDxf(writeDxf(r.doc)).doc)).toEqual(shown(r.doc));
  });
  it('reads the vertical position of attributes from their own group', () => {
    const r = readDxf(file('0\nATTRIB\n8\nA\n10\n0\n20\n0\n11\n5\n21\n5\n40\n1\n1\nX\n72\n1\n73\n7\n74\n2\n'));
    expect(r.doc.entities[0]).toMatchObject({ ha: 1, va: 2, p: { x: 5, y: 5 } });
  });
  it('wraps MTEXT at its frame width', () => {
    const r = readDxf(file('0\nMTEXT\n8\nA\n10\n0\n20\n0\n40\n2\n41\n30\n71\n1\n1\nKeep the emulsion side away from the light\\PEND\n'));
    const t = r.doc.entities[0]!;
    const lines = t.type === 'text' ? t.text.split('\n') : [];
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.at(-1)).toBe('END');
    expect(lines.join(' ')).toBe('Keep the emulsion side away from the light END');
    expect(wrapText('電極の位置を確認する', 2, 8).split('\n').join('')).toBe('電極の位置を確認する');
    expect(wrapText('電極の位置を確認する', 2, 8)).toContain('\n');
    expect(wrapText('no frame width', 2, 0)).toBe('no frame width');
  });
  it('remembers plate parts', () => {
    const marked: Doc = { ...doc, entities: shapes.map((e) => ({ ...e, plate: true })) };
    const r = readDxf(writeDxf(marked)).doc.entities;
    for (const t of ['line', 'polyline', 'text', 'hatch', 'dim']) expect(r.filter((e) => e.type === t).every((e) => e.plate)).toBe(true);
    expect(readDxf(writeDxf(doc)).doc.entities.some((e) => e.plate)).toBe(false);
  });
});

it('reads native DWG flags, attributes, frames and dimension factors', async () => {
  const b = readFileSync('tests/fixtures/libredwg_sample_2018.dwg');
  const lib = await loadLib();
  const db = lib.convert(lib.dwg_read_data(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer, 0)!);
  const closed = (flag: number): unknown => {
    Object.assign(db.entities.find((e) => e.type === 'LWPOLYLINE')!, { flag });
    const p = convertDwg(db).doc.entities.find((e) => e.type === 'polyline');
    return p?.type === 'polyline' && p.closed;
  };
  expect([closed(512), closed(513), closed(1), closed(0)]).toEqual([true, true, false, false]);

  const common = { layer: '0', isVisible: true };
  const attrib = (handle: string, flags: number) => ({ ...common, handle, flags, text: { text: handle, startPoint: { x: 0, y: 0 }, textHeight: 1 } });
  const style = db.tables.DIMSTYLE.entries[0]!;
  style.DIMLFAC = 0.1;
  db.entities = [
    { ...common, type: 'INSERT', handle: 'i', name: 'NONE', insertionPoint: { x: 0, y: 0 }, attribs: [attrib('hidden', 1), attrib('shown', 0)] },
    { ...common, type: 'MTEXT', handle: 'm', insertionPoint: { x: 0, y: 0 }, textHeight: 2, rectWidth: 20, text: 'one two three four five' },
    { ...common, type: 'DIMENSION', handle: 'd', dimensionType: 32, styleName: style.name, definitionPoint: { x: 12, y: 3 }, subDefinitionPoint1: { x: 0, y: 0 }, subDefinitionPoint2: { x: 12, y: 0 } },
  ] as unknown as typeof db.entities;
  const [attribute, note, dimension] = convertDwg(db).doc.entities;
  expect(attribute).toMatchObject({ type: 'text', text: 'shown' });
  expect(note?.type === 'text' && note.text).toContain('\n');
  expect(dimension?.type === 'dim' && dimText(dimension)).toBe('1.2');
}, 30_000);

it('reads dimension overrides from the extended data of LibreDWG', async () => {
  const lib = await loadLib();
  const dims: Entity[] = [0.1, 1].map((factor) => ({ type: 'dim', layer: 'NOTES', p1: { x: 0, y: 0 }, p2: { x: 12, y: 0 }, at: { x: 12, y: 3 }, angle: 0, h: 3, factor }));
  // File type 1 is DXF: the library then returns the same structures as for a DWG.
  const data = lib.dwg_read_data(new TextEncoder().encode(writeDxf({ ...newDoc(), entities: dims })).buffer as ArrayBuffer, 1)!;
  const r = convertDwg(lib.convert(data)).doc.entities;
  expect(r.map((e) => e.type === 'dim' && [dimText(e), e.h])).toEqual([['1.2', 3], ['12', 3]]);
}, 30_000);

describe('film fills', () => {
  const sq = (a: number, b: number, more: Partial<Entity> = {}): Entity =>
    ({ type: 'polyline', layer, closed: true, pts: [{ x: a, y: a }, { x: b, y: a }, { x: b, y: b }, { x: a, y: b }], ...more }) as Entity;
  const hatch: Entity = { type: 'hatch', layer, solid: true, loops: [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]] };
  /** Number of separate fill operators in the page content. */
  const fills = async (entities: Entity[]): Promise<number> => {
    const bytes = await writePdf({ ...newDoc(), entities }, { pageW: 100, pageH: 100, margin: 5, scale: 1, mirror: false, negative: false, mono: false, artworkOnly: true, lineWidth: 0.1, titleBlock: null });
    const raw = new TextDecoder('latin1').decode(bytes);
    let n = 0;
    for (const m of raw.matchAll(/FlateDecode[^]*?stream\r?\n/g)) {
      const from = m.index + m[0].length;
      try {
        n += (inflateSync(bytes.subarray(from, raw.indexOf('endstream', from))).toString('latin1').match(/^f\*$/gm) ?? []).length;
      } catch { /* not a page stream */ }
    }
    return n || (raw.match(/^f\*$/gm) ?? []).length;
  };
  it('paints a hatch apart from the outline around it', async () => {
    expect(await fills([sq(0, 4), hatch])).toBe(2);
  });
  it('keeps a hole open that has a colour of its own', async () => {
    expect(await fills([sq(0, 4), sq(1, 2, { color: 1 })])).toBe(1);
  });
});
