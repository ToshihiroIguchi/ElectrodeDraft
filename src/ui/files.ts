import type { Doc } from '../core/types';
import { extents } from '../core/entity';
import { fmt, isEmpty } from '../core/geom';
import { keep } from '../core/text';
import { importAsBlock, makeInsert } from '../core/doc';
import { decodeDxf, readDxf } from '../io/dxfReader';
import { writeDxf, type DxfVersion } from '../io/dxfWriter';
import { isDwg, type ImportResult } from '../io/build';
import { MAX_PAGE, PAPER, filmContent, pdfLayout, plotDoc, writePdf, type PdfOptions } from '../io/pdf';
import type { Store } from './store';
import { openForm, type Values } from './dialog';
import { placeTool } from './tools';
import type { CanvasView } from './canvas';

export function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function readFile(file: File): Promise<ImportResult> {
  const buffer = await file.arrayBuffer();
  if (isDwg(new Uint8Array(buffer))) {
    // The DWG reader is large, so it is only fetched when it is needed.
    const [{ loadDwgLibrary }, { readDwg }] = await Promise.all([import('../io/dwgLibrary'), import('../io/dwg')]);
    return readDwg(await loadDwgLibrary(), buffer);
  }
  const text = decodeDxf(new Uint8Array(buffer));
  // Some programs save DXF under the name of a DWG file.
  if (/\.dwg$/i.test(file.name) && !/^\s*(0|999)\s*[\r\n]/.test(text)) throw new Error('This file is not a DWG drawing.');
  return readDxf(text);
}

const UNITS: [number, string][] = [[1, 'Millimetres'], [25.4, 'Inches'], [0.001, 'Micrometres'], [0.0254, 'Mils'], [10, 'Centimetres'], [1000, 'Metres'], [304.8, 'Feet']];

/**
 * Let the user confirm the unit unless the file states millimetres. Many drawings are made in
 * millimetres although the file states inches, which would enlarge a plate by 25.4.
 */
export function confirmUnit(r: ImportResult, name: string, load: (r: ImportResult) => void): void {
  const box = extents(r.doc);
  if (r.unit === 1 || isEmpty(box)) return load(r);
  const now = r.unit ?? 1;
  const units = UNITS.some(([mm]) => mm === now) ? UNITS : [...UNITS, [now, `${now} mm`] as [number, string]];
  const stated = units.find(([mm]) => mm === r.unit)?.[1].toLowerCase();
  openForm({
    title: 'Drawing Unit',
    intro: `${keep(name)} ${stated ? `states its unit as ${stated}, but some programs write a wrong one` : 'does not state its unit'}. Check the size below.`,
    fields: [{ key: 'unit', label: 'Unit of the file', type: 'select', value: String(now), options: units.map(([mm, label]) => [String(mm), label]) }],
    summary: (v) => {
      const k = Number(v['unit']) / now;
      return `Size of the drawing: ${fmt((box.x1 - box.x0) * k, 3)} x ${fmt((box.y1 - box.y0) * k, 3)} mm`;
    },
    submit: 'Open',
    onSubmit: (v) => load(Number(v['unit']) === now ? r : r.withUnit(Number(v['unit']))),
  });
}
export const stem = (name: string): string => name.replace(/\.[^.]+$/, '') || 'untitled';

export function importBlock(store: Store, canvas: CanvasView, src: Doc, name: string): void {
  const b = extents(src);
  if (isEmpty(b)) throw new Error('The file contains no usable geometry.');
  const r = importAsBlock(store.doc, src, name, { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
  store.commit(r.doc);
  canvas.start('place', placeTool((p) => makeInsert(r.name, p, { layer: store.layer }), `Insert "${keep(r.name)}"`));
}

export function saveDxf(store: Store, version: DxfVersion): void {
  download(`${store.fileName}${version === 'R12' ? '_R12' : ''}.dxf`, writeDxf(store.doc, version), 'image/vnd.dxf');
}

const SCALES = ['50', '20', '10', '5', '2', '1', '0.5', '0.2', '0.1'];
const scaleLabel = (v: number): string => (v >= 1 ? `${fmt(v, 4)}:1` : `1:${fmt(1 / v, 4)}`);

function pdfOptions(doc: Doc, v: Values): PdfOptions {
  const film = v['kind'] === 'film';
  const margin = v['margin'] as number;
  if (!(margin >= 0)) throw new Error('The margin cannot be negative.');
  const scale = film ? 1 : v['scale'] === 'fit' ? null : Number(v['scale']);
  let pageW: number;
  let pageH: number;
  if (film || v['paper'] === 'auto') {
    const b = extents(plotDoc(doc, film));
    if (isEmpty(b)) throw new Error(film ? 'No visible layer with the "Fill" property contains closed artwork.' : 'There is nothing to plot.');
    if (scale === null) throw new Error('Choose a fixed scale when the page follows the drawing.');
    const strip = !film && v['title'] ? 24 : 0;
    pageW = Math.max((b.x1 - b.x0) * scale, strip ? 180 : 1) + 2 * margin;
    pageH = Math.max((b.y1 - b.y0) * scale, 1) + 2 * margin + strip;
  } else {
    const [s, l] = PAPER[String(v['paper'])]!;
    [pageW, pageH] = v['orientation'] === 'portrait' ? [s, l] : [l, s];
  }
  if (!((v['lineWidth'] as number) > 0)) throw new Error('The line width must be greater than zero.');
  const t = (k: string): string => String(v[k] ?? '');
  return {
    pageW, pageH, margin, scale,
    mirror: Boolean(v['mirror']),
    negative: film && Boolean(v['negative']),
    mono: film || Boolean(v['mono']),
    artworkOnly: film,
    lineWidth: v['lineWidth'] as number,
    titleBlock: !film && v['title']
      ? { company: t('company'), title: t('name'), drawingNo: t('no'), revision: t('rev'), author: t('author'), date: t('date'), note: t('note') }
      : null,
  };
}

export function pdfDialog(store: Store): void {
  const sheet = (v: Values): boolean => v['kind'] === 'sheet';
  const titled = (v: Values): boolean => sheet(v) && Boolean(v['title']);
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  openForm({
    title: 'Export PDF',
    submit: 'Export PDF',
    remember: true,
    subject: store.drawing,
    fields: [
      { key: 'kind', label: 'Output', type: 'select', options: [['sheet', 'Drawing sheet'], ['film', 'Artwork film 1:1']] },
      { key: 'paper', label: 'Paper', type: 'select', value: 'A3', options: [...Object.keys(PAPER).map((k): [string, string] => [k, k]), ['auto', 'Match drawing size']], showIf: sheet },
      { key: 'orientation', label: 'Orientation', type: 'select', options: [['landscape', 'Landscape'], ['portrait', 'Portrait']], showIf: (v) => sheet(v) && v['paper'] !== 'auto' },
      { key: 'scale', label: 'Scale', type: 'select', options: [['fit', 'Fit to page'], ...SCALES.map((s): [string, string] => [s, scaleLabel(Number(s))])], showIf: sheet },
      { key: 'margin', label: 'Margin', type: 'number', value: 10, unit: 'mm' },
      { key: 'lineWidth', label: 'Line width', type: 'number', value: 0.13, unit: 'mm', showIf: sheet },
      { key: 'mono', label: 'Black only', type: 'check', value: false, showIf: sheet },
      { key: 'mirror', label: 'Mirror left-right', type: 'check', value: false, hint: 'For film read from the emulsion side.' },
      { key: 'negative', label: 'Negative', type: 'check', value: false, hint: 'Clear pattern on black.', showIf: (v) => v['kind'] === 'film' },
      { key: 'title', label: 'Title block', type: 'check', value: true, showIf: sheet },
      { key: 'company', label: 'Company', type: 'text', showIf: titled },
      { key: 'name', label: 'Title', type: 'text', own: true, value: store.fileName, showIf: titled },
      { key: 'no', label: 'Drawing no.', type: 'text', own: true, showIf: titled },
      { key: 'rev', label: 'Revision', type: 'text', own: true, value: '0', showIf: titled },
      { key: 'author', label: 'Drawn by', type: 'text', showIf: titled },
      { key: 'date', label: 'Date', type: 'date', own: true, value: today, showIf: titled },
      { key: 'note', label: 'Note', type: 'text', own: true, showIf: titled },
    ],
    summary: (v) => {
      const o = pdfOptions(store.doc, v);
      const l = pdfLayout(plotDoc(store.doc, o.artworkOnly), o);
      if (!l.fits) throw new Error(`At ${scaleLabel(l.scale)} the drawing needs ${fmt((l.box.x1 - l.box.x0) * l.scale, 1)} x ${fmt((l.box.y1 - l.box.y0) * l.scale, 1)} mm, but the page offers ${fmt(l.areaW, 1)} x ${fmt(l.areaH, 1)} mm.`);
      let film = '';
      if (o.artworkOnly) {
        const c = filmContent(store.doc);
        film = `\nPrinted layers: ${c.printed.map(keep).join(', ')}.`;
        if (c.omitted.length) film += `\nLeft out because "Fill" is off: ${c.omitted.map(keep).join(', ')}.`;
        if (c.open) film += `\nWarning: ${c.open} open object(s) on printed layers are left out. Only closed outlines and text are printed.`;
      }
      return `Page ${fmt(o.pageW, 2)} x ${fmt(o.pageH, 2)} mm (limit ${Math.floor(MAX_PAGE)} mm), scale ${scaleLabel(l.scale)}.${film}`;
    },
    onSubmit: async (v) => {
      const o = pdfOptions(store.doc, v);
      const bytes = await writePdf(store.doc, o);
      download(`${store.fileName}${o.artworkOnly ? '_film' : ''}.pdf`, bytes as BlobPart, 'application/pdf');
    },
  });
}
