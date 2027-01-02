import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Doc, Entity } from '../src/core/types';
import { bounds, dimText, extents } from '../src/core/entity';
import { makeInsert, makeLayer, newDoc } from '../src/core/doc';
import { apply, invert, type Mat } from '../src/core/geom';
import { decodeDxf, readDxf } from '../src/io/dxfReader';
import { writeDxf } from '../src/io/dxfWriter';
import { convertDwg, readDwg } from '../src/io/dwg';
import { regionOutlines } from '../src/io/acis';
import { fitSplinePoints, isDwg, unitScale } from '../src/io/build';
import { readFile } from '../src/ui/files';
import { View, clustersOf } from '../src/ui/renderer';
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

describe('opening files', () => {
  const line = '0\nLINE\n8\nA\n10\n0\n20\n0\n11\n5\n21\n5\n';
  const file = (entities: string, before = ''): string => `${before}0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
  const text = (s: string): Uint8Array => new TextEncoder().encode(s);
  const dwg = readFileSync('tests/fixtures/libredwg_sample_2018.dwg');
  const buffer = (b: Uint8Array): ArrayBuffer => new Uint8Array(b).buffer;

  it('rejects damaged DWG files instead of opening an empty drawing', async () => {
    const lib = await loadLib();
    for (const part of [dwg.subarray(0, 6), dwg.subarray(0, dwg.length / 2), dwg.subarray(0, dwg.length * 0.95)])
      expect(() => readDwg(lib, buffer(part))).toThrow(/damaged or incomplete/);
    // The library stays usable afterwards.
    expect(readDwg(lib, buffer(dwg)).doc.entities).toHaveLength(6);
  }, 30_000);

  it('rejects or reports DXF files that were cut off', () => {
    const blocks = '0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nX\n0\nENDBLK\n';
    expect(() => readDxf(blocks)).toThrow(/incomplete/);
    expect(() => readDxf(`${blocks}0\nENDSEC\n`)).toThrow(/incomplete/);
    expect(() => readDxf('0\nSECTION\n2\nHEADER\n9\n$ACADVER\n')).toThrow(/incomplete/);
    // The last object may be incomplete, so it is left out.
    const cut = readDxf(`0\nSECTION\n2\nENTITIES\n${line}0\nLINE\n8\nA\n10\n7\n`);
    expect(cut.doc.entities).toHaveLength(1);
    expect(cut.notes.join(' ')).toMatch(/incomplete/);
    expect(readDxf(file(line)).notes.join(' ')).not.toMatch(/incomplete/);
    // Cut off before the first object is complete: there is nothing to open.
    for (const part of ['', '0\n', '0\nLINE']) expect(() => readDxf(`0\nSECTION\n2\nENTITIES\n${part}`)).toThrow(/incomplete/);
    // A missing end mark alone loses nothing.
    expect(readDxf(file(line).replace('0\nEOF\n', '')).notes.join(' ')).not.toMatch(/incomplete/);
  });

  it('names external references, paper space objects and empty drawings', () => {
    const r = readDxf(file('0\nINSERT\n8\nA\n2\nXR\n' + line.replace('8\nA', '8\nA\n67\n1'),
      '0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nXR\n70\n4\n1\nother.dwg\n0\nENDBLK\n0\nBLOCK\n2\n*Paper_Space0\n' + line + '0\nVIEWPORT\n0\nENDBLK\n0\nENDSEC\n'));
    expect(r.notes.join(' ')).toMatch(/external reference.*XR/);
    expect(r.notes.join(' ')).toMatch(/2 object\(s\) in paper space/);
    expect(readDxf(file('')).notes.join(' ')).toMatch(/drawing area is empty/);
    expect(readDxf(file(line)).notes.join(' ')).not.toMatch(/external|paper|empty/);
  });

  it('keeps paper space out of model space, unless model space is empty', async () => {
    const other = line.replace('8\nA', '8\nB');
    const paper = (s: string): string => s.replace('0\nLINE\n', '0\nLINE\n67\n1\n');
    expect(readDxf(file(line + paper(other))).doc.entities.map((e) => e.layer)).toEqual(['A']);
    const only = readDxf(file(paper(other)));
    expect(only.doc.entities.map((e) => e.layer)).toEqual(['B']);
    expect(only.notes.join(' ')).toMatch(/Model space is empty/);

    // A model with only hidden or unsupported objects is not empty.
    for (const rest of ['0\nLINE\n60\n1\n', '0\n3DSOLID\n8\n0\n']) {
      const r = readDxf(file(rest + paper(other)));
      expect(r.doc.entities).toEqual([]);
      expect(r.notes.join(' ')).toMatch(/1 object\(s\) in paper space/);
    }

    const lib = await loadLib();
    const db = lib.convert(lib.dwg_read_data(buffer(dwg), 0)!);
    const layout = db.tables.BLOCK_RECORD.entries.find((b) => /^\*paper_space$/i.test(b.name))!;
    layout.entities = db.entities.filter((e) => e.type === 'LINE');
    const mixed = convertDwg(db);
    expect(mixed.doc.entities.map((e) => e.type).sort()).toEqual(['circle', 'polyline', 'text']);
    expect(mixed.notes.join(' ')).toMatch(/3 object\(s\) in paper space/);
    const rest = db.entities.filter((e) => e.type !== 'LINE');
    for (const e of rest) e.isVisible = false;
    expect(convertDwg(db).doc.entities).toEqual([]);
    for (const e of rest) e.isVisible = true;
    layout.entities = [...db.entities];
    const moved = convertDwg(db);
    expect(moved.doc.entities).toHaveLength(6);
    expect(moved.notes.join(' ')).toMatch(/Model space is empty/);
  }, 30_000);

  it('knows survey units and names unknown ones', () => {
    expect(unitScale(21)).toBeCloseTo(304.8006096, 7);
    expect([unitScale(3), unitScale(7), unitScale(0), unitScale(99)]).toEqual([1_609_344, 1e6, undefined, undefined]);
    const unit = (n: number): string => readDxf(file(line, `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n${n}\n0\nENDSEC\n`)).notes.join(' ');
    expect(unit(99)).toMatch(/code 99/);
    expect(unit(0)).toMatch(/does not state/);
  });

  it('draws splines without control points as curves through their fit points', () => {
    const fit = [{ x: 70, y: 0 }, { x: 75, y: 5 }, { x: 80, y: 0 }, { x: 85, y: 4 }];
    const pts = fitSplinePoints(fit);
    for (const [i, p] of fit.entries()) expect(pts[i * 24]).toEqual(p);
    // Slope at the start, from the first two steps.
    const [o, p1, p2] = fitSplinePoints(fit, false, { x: 1, y: 0 });
    expect((4 * (p1!.y - o!.y) - (p2!.y - o!.y)) / (4 * (p1!.x - o!.x) - (p2!.x - o!.x))).toBeCloseTo(0, 2);
    // Degree 1 means straight lines.
    const corner = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    const straight = (flag: number) => readDxf(file(`0\nSPLINE\n8\n0\n70\n${flag}\n71\n1\n` + corner.map((p) => `11\n${p.x}\n21\n${p.y}\n`).join(''))).doc.entities[0];
    expect(straight(8)).toMatchObject({ pts: corner, closed: false });
    expect(straight(9)).toMatchObject({ pts: corner, closed: true });
    // Points on a circle give a closed curve close to that circle.
    const ring = Array.from({ length: 12 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 6), y: Math.sin((i * Math.PI) / 6) }));
    const round = fitSplinePoints(ring, true);
    expect(round).toHaveLength(12 * 24 + 1);
    for (const p of round) expect(Math.hypot(p.x, p.y)).toBeCloseTo(1, 3);
    const e = readDxf(file('0\nSPLINE\n8\n0\n70\n1\n71\n3\n' + ring.map((p) => `11\n${p.x}\n21\n${p.y}\n`).join(''))).doc.entities[0]!;
    expect(e.type === 'polyline' && [e.closed, e.pts.length]).toEqual([true, 288]);
  });

  it('reads binary DXF of both generations', () => {
    const encode = (ascii: string, short: boolean): Uint8Array => {
      const out: number[] = [...text('AutoCAD Binary DXF\r\n\x1a\0')];
      const lines = ascii.trimEnd().split('\n');
      for (let i = 0; i < lines.length; i += 2) {
        const code = Number(lines[i]);
        if (!short) out.push(code & 255, code >> 8);
        else if (code < 255) out.push(code);
        else out.push(255, code & 255, code >> 8);
        const value = new DataView(new ArrayBuffer(8));
        if (code >= 10 && code < 60) {
          value.setFloat64(0, Number(lines[i + 1]), true);
          out.push(...new Uint8Array(value.buffer));
        } else if (code >= 60 && code < 80) {
          value.setInt16(0, Number(lines[i + 1]), true);
          out.push(...new Uint8Array(value.buffer, 0, 2));
        } else if (code === 310) out.push(2, 1, 0);
        else out.push(...text(lines[i + 1]!), 0);
      }
      return new Uint8Array(out);
    };
    const source = file(`${line}62\n3\n310\nxx\n1001\nAPP\n`.replace('8\nA', '8\n電極'));
    for (const short of [false, true]) {
      const bytes = encode(source, short);
      expect(readDxf(decodeDxf(bytes)).doc.entities).toEqual([{ type: 'line', layer: '電極', color: 3, p1: { x: 0, y: 0 }, p2: { x: 5, y: 5 } }]);
      expect(() => readDxf(decodeDxf(bytes.subarray(0, 40)))).toThrow();
    }
  });

  it('keeps one layer when a file defines it twice', () => {
    const r = readDxf(file(line, '0\nSECTION\n2\nTABLES\n0\nLAYER\n2\n0\n62\n1\n0\nLAYER\n2\n0\n62\n2\n0\nENDSEC\n'));
    expect(r.doc.layers.map((l) => [l.name, l.color])).toEqual([['0', 1], ['A', 7]]);
  });

  it('measures circles and arcs exactly', () => {
    const box = (e: object): number[] => Object.values(bounds({}, e as Entity)).map((v) => Math.round(v * 1e9) / 1e9 + 0);
    const c = { x: 1, y: 2 };
    expect(box({ type: 'circle', layer, c, r: 3 })).toEqual([-2, -1, 4, 5]);
    expect(box({ type: 'arc', layer, c, r: 3, a0: 0, a1: Math.PI })).toEqual([-2, 2, 4, 5]);
    expect(box({ type: 'arc', layer, c, r: 3, a0: -Math.PI / 2, a1: Math.PI / 2 })).toEqual([1, -1, 4, 5]);
    expect(box({ type: 'arc', layer, c, r: 3, a0: 1.5 * Math.PI, a1: 0 })).toEqual([1, -1, 4, 2]);
  });

  it('separates filled shapes that do not touch, and joins those that do', () => {
    const square = (x: number, s: number): Entity => ({ type: 'polyline', layer, closed: true, pts: [{ x, y: 0 }, { x: x + s, y: 0 }, { x: x + s, y: s }, { x, y: s }] });
    const row = Array.from({ length: 100 }, (_, i) => square(i * 2, 1));
    expect(new Set(clustersOf(newDoc(), row).values()).size).toBe(100);
    expect(new Set(clustersOf(newDoc(), [...row, square(0.5, 2)]).values()).size).toBe(99);
    for (const all of [[...row, square(-1, 300)], [square(-1, 300), ...row]]) expect(new Set(clustersOf(newDoc(), all).values()).size).toBe(1);
  });

  it('groups filled shapes like a comparison of all pairs, also with outliers and long shapes', () => {
    const rect = (x: number, y: number, w: number, h: number): Entity => ({ type: 'polyline', layer, closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
    let seed = 1;
    const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 20; round++) {
      const list = Array.from({ length: 150 }, () => {
        const long = rnd();
        return rect(rnd() * 100 - 50, rnd() * 100 - 50, long < 0.03 ? 150 * rnd() : rnd() * 2, long > 0.97 ? 150 * rnd() : rnd() * 2);
      });
      list.push(rect(1e9, 1e9, 1, 1));
      const group = list.map((_, i) => i);
      for (let i = 0; i < list.length; i++)
        for (let j = 0; j < i; j++) {
          const [a, b] = [bounds({}, list[i]!), bounds({}, list[j]!)];
          if (a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0 && group[i] !== group[j]) {
            const [from, to] = [group[i], group[j]!];
            group.forEach((g, k) => { if (g === from) group[k] = to; });
          }
        }
      const found = clustersOf(newDoc(), list);
      const pairs = new Set(list.map((e, i) => `${group[i]} ${found.get(e)}`));
      expect([pairs.size, new Set(found.values()).size]).toEqual([new Set(group).size, new Set(group).size]);
    }
    // Comparing all pairs would take minutes here.
    const far = Array.from({ length: 100_000 }, (_, i) => rect((i % 400) * 2, Math.floor(i / 400) * 2, 1, 1));
    const stripes = Array.from({ length: 50_000 }, (_, i) => rect(i * 2, 0, 1, 1000));
    for (const many of [[...far, rect(1e9, 1e9, 1, 1)], stripes]) expect(new Set(clustersOf(newDoc(), many).values()).size).toBe(many.length);
  }, 20_000);

  it('skips DWG meshes instead of drawing their faces as lines to the origin', async () => {
    const lib = await loadLib();
    const db = lib.convert(lib.dwg_read_data(buffer(dwg), 0)!);
    const common = { layer: '0', isVisible: true };
    const corners = [{ x: 7, y: 3, flag: 192 }, { x: 8, y: 4, flag: 192 }, { x: 7, y: 4, flag: 192 }];
    const poly = (handle: string, type: string, flag: number, vertices: object[]): object => ({ ...common, handle, type, flag, vertices });
    db.entities = [
      // A polyface mesh as LibreDWG returns it: corners first, then the faces without a position.
      poly('a', 'POLYLINE2D', 64, [...corners, { x: 0, y: 0, flag: 128, polyfaceIndex0: 1 }]),
      poly('b', 'POLYLINE3D', 16, corners),
      poly('c', 'POLYLINE2D', 1, corners.map(({ x, y }) => ({ x, y }))),
      // In LWPOLYLINE, 16 is part of the native flags and does not mean a mesh.
      poly('d', 'LWPOLYLINE', 528, corners.map(({ x, y }) => ({ x, y }))),
    ] as unknown as typeof db.entities;
    const r = convertDwg(db);
    expect(r.doc.entities.map((e) => e.type === 'polyline' && [e.closed, e.pts.length])).toEqual([[true, 3], [true, 3]]);
    expect(extents(r.doc)).toEqual({ x0: 7, y0: 3, x1: 8, y1: 4 });
    expect(r.notes.join(' ')).toMatch(/POLYLINE mesh \(2\)/);
  }, 30_000);

  it('names pattern hatches, which lose their pattern', async () => {
    const hatch = (solid: number): string =>
      `0\nHATCH\n8\nA\n2\n${solid ? 'SOLID' : 'ANSI31'}\n70\n${solid}\n91\n1\n92\n2\n72\n0\n73\n1\n93\n3\n10\n0\n20\n0\n10\n1\n20\n0\n10\n1\n20\n1\n`;
    const lib = await loadLib();
    const db = lib.convert(lib.dwg_read_data(buffer(dwg), 0)!);
    const native = (handle: string, solidFill: number): object =>
      ({ layer: '0', isVisible: true, type: 'HATCH', handle, solidFill, boundaryPaths: [{ boundaryPathTypeFlag: 2, vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }] });
    const read = (...kinds: number[]) => {
      db.entities = kinds.map((k, i) => native(String(i), k)) as unknown as typeof db.entities;
      return [readDxf(file(kinds.map(hatch).join(''))), convertDwg(db)];
    };
    for (const r of read(0, 1)) {
      expect(r.doc.entities.map((e) => e.type === 'hatch' && e.solid)).toEqual([false, true]);
      expect(r.notes.join(' ')).toMatch(/1 pattern hatch/);
    }
    for (const r of read(1)) expect(r.notes.join(' ')).not.toMatch(/pattern/);
  }, 30_000);

  it('fits drawings of any size into the view', () => {
    const view = new View();
    [view.w, view.h] = [600, 400];
    for (const size of [0.01, 300, 3.5e6, 1e9]) {
      const box = { x0: -size, y0: 0, x1: size, y1: size };
      view.fit(box);
      const seen = view.box();
      expect(seen.x0 < box.x0 && seen.x1 > box.x1 && seen.y0 < box.y0 && seen.y1 > box.y1, String(size)).toBe(true);
      // The drawing uses most of the view, and one step of the wheel does not jump.
      expect((seen.x1 - seen.x0) / (2 * size)).toBeLessThan(1.2);
      const before = view.zoom;
      view.zoomAt({ x: 300, y: 200 }, 0.8);
      expect(view.zoom / before).toBeCloseTo(0.8, 9);
    }
  });

  it('inverts tiny scales, but not collapsed axes', () => {
    // A block of scale 0.001 in a drawing of 1000 km, fitted into the view.
    const k = 5e-10;
    const inv = invert([k, 0, 0, -k, 300, 200])!;
    const p = apply(inv, { x: 301, y: 199 });
    expect([p.x * k, p.y * k]).toEqual([expect.closeTo(1, 9), expect.closeTo(1, 9)]);
    for (const flat of [[0, 0, 0, 0, 1, 1], [1, 0, 0, 0, 0, 0], [1, 2, 2, 4, 0, 0], [NaN, 0, 0, 1, 0, 0]] as Mat[]) expect(invert(flat)).toBeNull();
  });

  it('reads a file again with another unit', () => {
    // Made in millimetres, although the header says inches.
    const inches = '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n';
    const r = readDxf(file('0\nLINE\n8\nA\n10\n0\n20\n0\n11\n30\n21\n0\n', inches));
    expect(r.unit).toBe(25.4);
    expect(extents(r.doc).x1).toBeCloseTo(762, 9);
    const mm = r.withUnit(1);
    expect(extents(mm.doc).x1).toBe(30);
    expect(mm.notes.join(' ')).toMatch(/chosen unit/);
    expect(mm.notes.join(' ')).not.toMatch(/Converted/);
    expect(extents(mm.withUnit(25.4).doc).x1).toBeCloseTo(762, 9);
    expect(readDxf(file(line)).unit).toBeUndefined();
  });

  it('recognises DWG files of all versions', () => {
    for (const v of ['AC1032', 'AC1009', 'AC1.40', 'AC2.10']) expect(isDwg(text(v))).toBe(true);
    for (const v of ['', 'AC', 'ACME', '0\nSECTION']) expect(isDwg(text(v))).toBe(false);
  });

  it('reads a negative radius as its size', () => {
    const shape = (type: string): string => `0\n${type}\n8\nA\n10\n1\n20\n0\n40\n-2\n50\n0\n51\n90\n`;
    expect(readDxf(file(shape('CIRCLE') + shape('ARC'))).doc.entities).toMatchObject([{ type: 'circle', r: 2 }, { type: 'arc', r: 2 }]);
  });

  it('accepts UTF-16, blank lines at the start and DXF named .dwg', async () => {
    const utf16 = (little: boolean): Uint8Array => {
      const s = '\ufeff' + file(line);
      const v = new DataView(new ArrayBuffer(s.length * 2));
      [...s].forEach((c, i) => v.setUint16(i * 2, c.charCodeAt(0), little));
      return new Uint8Array(v.buffer);
    };
    for (const b of [utf16(true), utf16(false), text(`\n\r\n${file(line)}`)]) expect(readDxf(decodeDxf(b)).doc.entities).toHaveLength(1);
    expect((await readFile(new File([file(line)], 'a.dwg'))).doc.entities).toHaveLength(1);
    await expect(readFile(new File(['%PDF-1.4\n'], 'a.dwg'))).rejects.toThrow(/not a DWG/);
    await expect(readFile(new File([], 'a.dwg'))).rejects.toThrow(/not a DWG/);
  });
});

describe('regions', () => {
  type Field = number | boolean | string;
  const ref = (n: number): string => `$${n}`;
  /** A half disc of radius 2 with a hole, turned by 90 degrees and moved to (10, 20). */
  const model = (version: number, normal = 1): [string, Field[]][] => {
    const head: Field[] = version >= 700 ? [ref(-1), -1, ref(-1)] : [ref(-1)];
    const edge = (from: number, to: number, a: number, b: number, curve: number): Field[] =>
      version >= 500 ? [...head, ref(from), a, ref(to), b, ref(-1), ref(curve), false] : [...head, ref(from), ref(to), ref(-1), ref(curve), false];
    return [
      ['body', [...head, ref(2), ref(-1), ref(1)]],
      ['transform', [...head.slice(0, 2), 0, 1, 0, -1, 0, 0, 0, 0, 1, 10, 20, 0, 1, true, false, false]],
      ['lump', [...head, ref(-1), ref(3), ref(0)]],
      ['shell', [...head, ref(-1), ref(-1), ref(4), ref(-1), ref(2)]],
      ['face', [...head, ref(-1), ref(6), ref(3), ref(-1), ref(5), false, true, false]],
      ['plane-surface', [...head, 0, 0, 0, 0, normal ? 0 : 1, normal, 1, 0, 0, false]],
      ['loop', [...head, ref(7), ref(8), ref(4)]],
      ['loop', [...head, ref(-1), ref(10), ref(4)]],
      // The straight edge runs against its loop.
      ['coedge', [...head, ref(9), ref(9), ref(-1), ref(11), false, ref(6), ref(-1)]],
      ['coedge', [...head, ref(8), ref(8), ref(-1), ref(12), true, ref(6), ref(-1)]],
      ['coedge', [...head, ref(10), ref(10), ref(-1), ref(13), false, ref(7), ref(-1)]],
      ['edge', edge(14, 15, 0, Math.PI, 17)],
      ['edge', edge(14, 15, 0, 4, 18)],
      ['edge', edge(16, 16, 0, 2 * Math.PI, 19)],
      ['vertex', [...head, ref(11), ref(20)]],
      ['vertex', [...head, ref(11), ref(21)]],
      ['vertex', [...head, ref(13), ref(22)]],
      ['ellipse-curve', [...head, 0, 0, 0, 0, 0, 1, 2, 0, 0, 1, false, false]],
      ['straight-curve', [...head, 2, 0, 0, -1, 0, 0, false, false]],
      ['ellipse-curve', [...head, 0, 1, 0, 0, 0, -1, 0.5, 0, 0, 1, false, false]],
      ['point', [...head, 2, 0, 0]],
      ['point', [...head, -2, 0, 0]],
      ['point', [...head, 0.5, 1, 0]],
    ];
  };
  const word = (v: Field, version: number): Field => (typeof v !== 'boolean' ? v : version < 200 ? Number(v) : v ? 'reversed' : 'forward');
  const sat = (version: number, normal = 1): string =>
    [
      `${version} 23 1 0`,
      ...(version >= 200 ? ['4 Test 4 Test 4 Date', '1 1e-06 1e-10'] : []),
      ...model(version, normal).map(([type, f]) => `${type} ${f.map((v) => word(v, version)).join(' ')} #`),
    ].join('\n');
  const sab = (wide = false): Uint8Array => {
    const out: number[] = [];
    const put = (size: number, set: (v: DataView) => void): void => {
      const b = new DataView(new ArrayBuffer(size));
      set(b);
      out.push(...new Uint8Array(b.buffer));
    };
    const int = (n: number): void => put(wide ? 8 : 4, (b) => (wide ? b.setBigInt64(0, BigInt(n), true) : b.setInt32(0, n, true)));
    const real = (n: number): void => put(8, (b) => b.setFloat64(0, n, true));
    const str = (s: string): number[] => [s.length, ...new TextEncoder().encode(s)];
    out.push(...new TextEncoder().encode(wide ? 'ASM BinaryFile8' : 'ACIS BinaryFile'));
    [21800, 0, 1, 0].forEach(int);
    for (const t of ['Test', 'Test', 'Date']) out.push(7, ...str(t));
    for (const n of [1, 1e-6, 1e-10]) {
      out.push(6);
      real(n);
    }
    for (const [type, fields] of model(21800)) {
      const parts = type.split('-');
      parts.forEach((p, i) => out.push(i < parts.length - 1 ? 14 : 13, ...str(p)));
      fields.forEach((f, i) => {
        if (typeof f === 'boolean') out.push(f ? 10 : 11);
        else if (typeof f === 'string') {
          out.push(12);
          int(Number(f.slice(1)));
        } else if (i === 1) {
          out.push(4);
          int(f);
        } else {
          out.push(6);
          real(f);
        }
      });
      out.push(17);
    }
    return Uint8Array.from(out);
  };
  const verify = (e: Entity[] | null): void => {
    expect(e).toHaveLength(2);
    const want = [[8, 18, 10, 22], [8.5, 19.5, 9.5, 20.5]];
    e!.forEach((x, i) => {
      const b = bounds({}, x);
      // Bounds follow arcs within a small tolerance; the vertices below are exact.
      [b.x0, b.y0, b.x1, b.y1].forEach((v, k) => expect(v).toBeCloseTo(want[i]![k]!, 3));
      expect(x).toMatchObject({ type: 'polyline', closed: true, layer: 'A' });
    });
    const near = (v: number): unknown => expect.closeTo(v, 9);
    expect(e!.map((x) => x.type === 'polyline' && x.pts)).toEqual([
      [{ x: near(10), y: near(22), b: near(1) }, { x: near(10), y: near(18) }],
      [{ x: near(9), y: near(20.5), b: near(-1) }, { x: near(9), y: near(19.5), b: near(-1) }],
    ]);
  };
  const dxf = (tags: string, after = ''): string => `0\nSECTION\n2\nENTITIES\n0\nREGION\n5\nAB\n8\nA\n${tags}0\nENDSEC\n${after}0\nEOF\n`;
  const encode = (s: string): string =>
    [...s].map((c) => (c === ' ' ? c : String.fromCharCode(159 - c.charCodeAt(0)))).join('').replaceAll('^', '^ ');

  it('reads outlines and holes from all model formats', () => {
    for (const version of [106, 400, 700]) verify(regionOutlines(sat(version), { layer: 'A' }));
    for (const wide of [false, true]) verify(regionOutlines(sab(wide), { layer: 'A' }));
  });

  it('reads regions of DXF files before and after R2013', () => {
    // Long lines are split into a group 1 and a group 3.
    const split = (l: string): string => `1\n${encode(l.slice(0, 40))}\n${l.length > 40 ? `3\n${encode(l.slice(40))}\n` : ''}`;
    const old = readDxf(dxf(sat(400).split('\n').map(split).join('')));
    verify(old.doc.entities);
    expect(old.notes.join(' ')).not.toMatch(/REGION/);
    const hex = Buffer.from(sab()).toString('hex').toUpperCase().match(/.{1,254}/g)!;
    const data = `0\nSECTION\n2\nACDSDATA\n0\nACDSRECORD\n320\nAB\n${hex.map((h) => `310\n${h}\n`).join('')}0\nENDSEC\n`;
    verify(readDxf(dxf('', data)).doc.entities);
  });

  it('names regions that it cannot read', () => {
    // Tilted, cut off, with a curve of another type, or without a model.
    expect(regionOutlines(sat(400, 0), { layer: 'A' })).toBeNull();
    expect(regionOutlines(sab().subarray(0, 900), { layer: 'A' })).toBeNull();
    expect(regionOutlines(sat(400).replace('straight-curve', 'intcurve-curve'), { layer: 'A' })).toBeNull();
    expect(readDxf(dxf('')).notes.join(' ')).toMatch(/REGION \(1\)/);
  });

  it('reads regions of DWG files', async () => {
    const lib = await loadLib();
    const b = readFileSync('tests/fixtures/libredwg_sample_2018.dwg');
    const db = lib.convert(lib.dwg_read_data(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer, 0)!);
    const read = (part: object) => {
      db.entities = [{ type: 'REGION', layer: 'A', isVisible: true, handle: 'r', ...part }] as unknown as typeof db.entities;
      return convertDwg(db);
    };
    db.header.INSUNITS = 4;
    verify(read({ data: sat(400) }).doc.entities);
    verify(read({ sabBytes: sab() }).doc.entities);
    expect(read({}).notes.join(' ')).toMatch(/REGION \(1\)/);
  }, 30_000);
});
