import type { Entity, PolylineEntity, Pt, TextEntity } from '../core/types';
import { dimGeometry } from '../core/entity';
import { fmt } from '../core/geom';

export const rectangle = (layer: string, c: Pt, w: number, h: number): PolylineEntity => ({
  type: 'polyline',
  layer,
  closed: true,
  pts: [
    { x: c.x - w / 2, y: c.y - h / 2 },
    { x: c.x + w / 2, y: c.y - h / 2 },
    { x: c.x + w / 2, y: c.y + h / 2 },
    { x: c.x - w / 2, y: c.y + h / 2 },
  ],
});
/** Solid plus-shaped alignment mark as one closed outline. */
export function crossMark(c: Pt, size: number, line: number): PolylineEntity {
  const a = size / 2;
  const b = line / 2;
  const pts = [
    [b, -a], [b, -b], [a, -b], [a, b], [b, b], [b, a],
    [-b, a], [-b, b], [-a, b], [-a, -b], [-b, -b], [-b, -a],
  ].map(([x, y]) => ({ x: c.x + x!, y: c.y + y! }));
  return { type: 'polyline', layer: 'MARKS', closed: true, pts };
}
const centerLines = (w: number, h: number): Entity[] => [
  { type: 'line', layer: 'CENTER', p1: { x: -w / 2, y: 0 }, p2: { x: w / 2, y: 0 } },
  { type: 'line', layer: 'CENTER', p1: { x: 0, y: -h / 2 }, p2: { x: 0, y: h / 2 } },
];
/** Two-column specification list, one text entity per column so that values line up. */
function specTable(at: Pt, h: number, rows: [string, string][]): Entity[] {
  const used = rows.filter(([, v]) => v !== '');
  const col = (x: number, text: string): TextEntity => ({
    type: 'text', layer: 'NOTES', p: { x, y: at.y }, h, rot: 0, text, ha: 0, va: 3,
  });
  const width = Math.max(...used.map(([k]) => k.length)) * h * 1.05;
  return [col(at.x, used.map(([k]) => k).join('\n')), col(at.x + width, used.map(([, v]) => v).join('\n'))];
}
const size = (w: number, h: number, H: number, W: number, hText: number): Entity[] => [
  ...dimGeometry({
    type: 'dim', layer: 'NOTES', p1: { x: -w / 2, y: -h / 2 }, p2: { x: w / 2, y: -h / 2 }, at: { x: 0, y: -H / 2 - hText * 4 }, angle: 0, h: hText,
  }),
  ...dimGeometry({
    type: 'dim', layer: 'NOTES', p1: { x: -w / 2, y: -h / 2 }, p2: { x: -w / 2, y: h / 2 }, at: { x: -W / 2 - hText * 4, y: 0 }, angle: Math.PI / 2, h: hText,
  }),
];
const need = (ok: boolean, message: string): void => {
  if (!ok) throw new Error(message);
};

export interface ScreenParams {
  title: string;
  frameW: number;
  frameH: number;
  barWidth: number;
  printW: number;
  printH: number;
  /** Threads per inch. */
  mesh: number;
  /** Wire diameter in micrometres. */
  wire: number;
  emulsion: number;
  biasAngle: number;
  tension: string;
  markSize: number;
  markLine: number;
  markOffset: number;
}
/** Mesh opening (um) and open area ratio from mesh count and wire diameter. */
export function meshOpening(mesh: number, wire: number): { opening: number; ratio: number } {
  const pitch = 25400 / mesh;
  const opening = pitch - wire;
  return { opening, ratio: (opening / pitch) ** 2 };
}
/** Screen plate drawing centred on the origin, seen from the print side. */
export function screenPlate(p: ScreenParams): Entity[] {
  const iw = p.frameW - 2 * p.barWidth;
  const ih = p.frameH - 2 * p.barWidth;
  need(p.frameW > 0 && p.frameH > 0 && p.barWidth > 0, 'Frame sizes must be greater than zero.');
  need(iw > 0 && ih > 0, 'The frame bar is too wide for the frame.');
  need(p.printW > 0 && p.printH > 0, 'Print area must be greater than zero.');
  need(p.printW <= iw && p.printH <= ih, 'The print area is larger than the frame opening.');
  need(p.mesh > 0 && p.wire > 0, 'Mesh count and wire diameter must be greater than zero.');
  const o = meshOpening(p.mesh, p.wire);
  need(o.opening > 0, 'The wire is thicker than the mesh pitch.');
  const reach = p.markOffset + p.markSize / 2;
  need(!(p.markSize > 0) || (p.printW / 2 + reach <= iw / 2 && p.printH / 2 + reach <= ih / 2), 'The alignment marks do not fit inside the frame opening.');
  const hText = Math.max(2, Math.min(p.frameW, p.frameH) / 80);
  return [
    rectangle('FRAME', { x: 0, y: 0 }, p.frameW, p.frameH),
    rectangle('FRAME', { x: 0, y: 0 }, iw, ih),
    rectangle('AREA', { x: 0, y: 0 }, p.printW, p.printH),
    ...centerLines(iw, ih),
    ...marks(p.printW, p.printH, p),
    ...size(p.frameW, p.frameH, p.frameH, p.frameW, hText),
    ...specTable({ x: p.frameW / 2 + hText * 5, y: p.frameH / 2 }, hText, [
      ['SCREEN PLATE', p.title],
      ['FRAME', `${fmt(p.frameW, 3)} x ${fmt(p.frameH, 3)} mm, BAR ${fmt(p.barWidth, 3)} mm`],
      ['PRINT AREA', `${fmt(p.printW, 3)} x ${fmt(p.printH, 3)} mm`],
      ['MESH', `#${fmt(p.mesh, 2)}, WIRE ${fmt(p.wire, 2)} um`],
      ['OPENING', `${fmt(o.opening, 1)} um, OPEN AREA ${fmt(o.ratio * 100, 1)} %`],
      ['EMULSION', `${fmt(p.emulsion, 2)} um`],
      ['BIAS ANGLE', `${fmt(p.biasAngle, 2)} deg`],
      ['TENSION', p.tension],
      ['VIEW', 'PRINT SIDE'],
      ['UNIT', 'mm'],
    ]),
  ];
}
function marks(w: number, h: number, p: { markSize: number; markLine: number; markOffset: number }): Entity[] {
  if (!(p.markSize > 0)) return [];
  need(p.markLine > 0 && p.markLine < p.markSize, 'Mark line width must be between zero and the mark size.');
  const x = w / 2 + p.markOffset;
  const y = h / 2 + p.markOffset;
  return [[-x, -y], [x, -y], [x, y], [-x, y]].map(([mx, my]) => crossMark({ x: mx!, y: my! }, p.markSize, p.markLine));
}

export interface GravureParams {
  title: string;
  circumference: number;
  faceWidth: number;
  printWidth: number;
  cellDepth: number;
  cellPitch: number;
  wall: number;
  method: string;
  plating: string;
  markSize: number;
  markLine: number;
  markOffset: number;
}
/**
 * Developed (unrolled) gravure cylinder centred on the origin. X is the cylinder axis, Y runs
 * around the circumference, and the top and bottom edges are the same line on the cylinder.
 */
export function gravurePlate(p: GravureParams): Entity[] {
  need(p.circumference > 0 && p.faceWidth > 0, 'Cylinder sizes must be greater than zero.');
  need(p.printWidth > 0 && p.printWidth <= p.faceWidth, 'The print width must fit on the cylinder face.');
  const W = p.faceWidth;
  const C = p.circumference;
  const h = Math.max(2, Math.min(W, C) / 80);
  const entities: Entity[] = [
    rectangle('FRAME', { x: 0, y: 0 }, W, C),
    rectangle('AREA', { x: 0, y: 0 }, p.printWidth, C),
    ...centerLines(W, C),
  ];
  if (p.markSize > 0) {
    need(p.markLine > 0 && p.markLine < p.markSize, 'Mark line width must be between zero and the mark size.');
    const x = p.printWidth / 2 + p.markOffset;
    need(x + p.markSize / 2 <= W / 2, 'The register marks do not fit beside the print width.');
    for (const y of [-C / 4, C / 4]) entities.push(crossMark({ x: -x, y }, p.markSize, p.markLine), crossMark({ x, y }, p.markSize, p.markLine));
  }
  entities.push(
    ...size(W, C, C, W, h),
    ...specTable({ x: W / 2 + h * 5, y: C / 2 }, h, [
      ['GRAVURE PLATE', p.title],
      ['CIRCUMFERENCE', `${fmt(C, 4)} mm (DIA ${fmt(C / Math.PI, 4)} mm)`],
      ['FACE WIDTH', `${fmt(W, 3)} mm`],
      ['PRINT WIDTH', `${fmt(p.printWidth, 3)} mm`],
      ['CELL DEPTH', `${fmt(p.cellDepth, 2)} um`],
      ['CELL PITCH', `${fmt(p.cellPitch, 2)} um, WALL ${fmt(p.wall, 2)} um`],
      ['METHOD', p.method],
      ['PLATING', p.plating],
      ['VIEW', 'DEVELOPED OUTER SURFACE, Y = CIRCUMFERENCE'],
      ['UNIT', 'mm'],
    ]),
  );
  return entities;
}
/** Pitch that closes the pattern on the cylinder without a seam. */
export function seamlessPitch(circumference: number, repeats: number, staggered: boolean): number {
  need(circumference > 0, 'Circumference must be greater than zero.');
  need(Number.isInteger(repeats) && repeats > 0, 'Repeats around must be a positive whole number.');
  need(!staggered || repeats % 2 === 0, 'Alternating rows need an even number of repeats to close at the seam.');
  return circumference / repeats;
}
