import type { DwgBoundaryPath, DwgDatabase, DwgEntity, LibreDwgEx } from '@mlightcad/libredwg-web';
import type { Block, Entity, Pt, Vertex } from '../core/types';
import { makeLayer } from '../core/doc';
import { transform } from '../core/entity';
import { TAU } from '../core/geom';
import { nearestAci } from '../core/color';
import { arrayCount, finish, fitSplinePoints, hiddenNote, lineTypeOf, omittedNotes, patternNote, polylineEntity, scaleOr1, splineEntity, splinePoints, wideNote, type ImportResult } from './build';
import { regionOutlines } from './acis';
import { appendEdge, arcEdge, closeLoop, ellipseEdge, vertex } from './edges';
import { decodeText, dimLook, dimOverride, plainMText, wrapText, type DimStyle } from './mtext';

/** Loosely typed view of a converted entity; fields are checked where they are used. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = DwgEntity & Record<string, any>;

const xy = (p: Pt | undefined): Pt => ({ x: p?.x ?? 0, y: p?.y ?? 0 });

/** LibreDWG error bits from here on mean that parts of the file could not be read. */
const CRITICAL = 128;
const OUT_OF_MEMORY = 8192;

/** Read DWG bytes with an initialised LibreDWG module. */
export function readDwg(lib: LibreDwgEx, bytes: ArrayBuffer): ImportResult {
  // dwg_read_data() only logs the error code, so the file is read one level below it.
  const name = 'drawing.dwg';
  let read: { error: number; data: number };
  lib.FS.writeFile(name, new Uint8Array(bytes));
  try {
    read = lib.dwg_read_file(name) as typeof read;
  } finally {
    lib.FS.unlink(name);
  }
  if (read.error & OUT_OF_MEMORY) {
    lib.dwg_abandon(read.data);
    throw new Error('This DWG file is too large to be read.');
  }
  if (!read.data) throw new Error('LibreDWG could not read this DWG file.');
  let db: DwgDatabase;
  try {
    db = lib.convert(read.data);
  } finally {
    lib.dwg_free(read.data);
  }
  const damaged = read.error >= CRITICAL;
  // Every drawing has layer 0. Some damaged files only show by its absence.
  if (!db.tables.LAYER.entries.length || (damaged && !db.entities.length)) throw new Error('This DWG file is damaged or incomplete and cannot be read.');
  return convertDwg(db, damaged ? ['Warning: this DWG file is damaged. Objects may be missing or wrong.'] : []);
}

export function convertDwg(db: DwgDatabase, notes: string[] = []): ImportResult {
  const skipped = new Map<string, number>();
  let curves = 0;
  let wide = 0;
  let hidden = 0;
  let patterns = 0;
  const dimDefault: DimStyle = { text: db.header.DIMTXT as number, scale: db.header.DIMSCALE as number };
  const dimStyles = new Map(db.tables.DIMSTYLE.entries.map((s): [string, DimStyle] => [s.name.toUpperCase(), { text: s.DIMTXT, scale: s.DIMSCALE, factor: s.DIMLFAC ?? 1 }]));

  const shown = (e: DwgEntity): boolean => {
    if (e.isVisible !== false) return true;
    hidden++;
    return false;
  };
  const convert = (src: DwgEntity): Entity[] => {
    const e = src as Raw;
    const color = e.colorIndex && e.colorIndex > 0 && e.colorIndex < 256 ? e.colorIndex : undefined;
    const common = { layer: e.layer || '0', ...(color === undefined ? {} : { color }) };
    const below = (e['extrusionDirection']?.z ?? 1) < 0;
    const ocs = (x: Entity | null): Entity[] => {
      const t = x && below ? transform(x, [-1, 0, 0, 1, 0, 0]) : x;
      return t ? [t] : [];
    };
    switch (e.type) {
      case 'LINE':
        return [{ type: 'line', ...common, p1: xy(e['startPoint']), p2: xy(e['endPoint']) }];
      case 'POINT':
        return [{ type: 'point', ...common, p: xy(e['position'] ?? e['point']) }];
      case 'CIRCLE':
        return ocs({ type: 'circle', ...common, c: xy(e['center']), r: Math.abs(e['radius']) });
      case 'ARC':
        return ocs({ type: 'arc', ...common, c: xy(e['center']), r: Math.abs(e['radius']), a0: e['startAngle'], a1: e['endAngle'] });
      case 'ELLIPSE': {
        let a0: number = e['startAngle'];
        let a1: number = e['endAngle'];
        if (below) [a0, a1] = [-a1, -a0];
        return [{ type: 'ellipse', ...common, c: xy(e['center']), major: xy(e['majorAxisEndPoint']), ratio: e['axisRatio'], a0, a1 }];
      }
      case 'LWPOLYLINE':
      case 'POLYLINE2D':
      case 'POLYLINE_2D':
      case 'POLYLINE3D':
      case 'POLYLINE_3D': {
        // Meshes list their faces as vertices at the origin. In LWPOLYLINE these bits have another meaning.
        if (e.type !== 'LWPOLYLINE' && ((e['flag'] as number) ?? 0) & (16 | 64)) {
          skipped.set('POLYLINE mesh', (skipped.get('POLYLINE mesh') ?? 0) + 1);
          return [];
        }
        const raw = (e['vertices'] ?? []) as (Pt & { bulge?: number; flag?: number; startWidth?: number; endWidth?: number })[];
        const pts = raw.filter((v) => e.type === 'LWPOLYLINE' || !((v.flag ?? 0) & 16)).map((v) => vertex(xy(v), v.bulge ?? 0));
        if (e['constantWidth'] || raw.some((v) => v.startWidth || v.endWidth)) wide++;
        // LibreDWG reports the native flags for LWPOLYLINE: 512 is closed, 1 only means "has an extrusion".
        const flag = (e['flag'] as number) ?? 0;
        const closed = e.type === 'LWPOLYLINE' ? !!(flag & 512) : !!(flag & 1);
        return ocs(polylineEntity(common, pts, closed));
      }
      case 'SPLINE': {
        curves++;
        const ctrl = (e['controlPoints'] ?? []) as Pt[];
        const w = e['weights'] as number[] | undefined;
        const pts = ctrl.length
          ? splinePoints(e['degree'], e['knots'] ?? [], ctrl, w?.length === ctrl.length ? w : undefined)
          : fitSplinePoints((e['fitPoints'] ?? []) as Pt[], !!((e['flag'] as number) & 1), e['startTangent'] as Pt | undefined, e['endTangent'] as Pt | undefined, e['degree']);
        const s = splineEntity(common, pts);
        return s ? [s] : [];
      }
      case 'TEXT':
      case 'ATTRIB': {
        // Bit 1 marks an attribute that the source program keeps invisible.
        if (e.type === 'ATTRIB' && ((e['flags'] as number) ?? 0) & 1) return [];
        const t = (e.type === 'ATTRIB' && typeof e['text'] === 'object' ? e['text'] : e) as Raw;
        const ha = (t['halign'] as number) ?? 0;
        const va = (t['valign'] as number) ?? 0;
        const aligned = (ha !== 0 || va !== 0) && ha !== 3 && ha !== 5;
        return ocs({
          type: 'text', ...common, p: xy(aligned ? t['endPoint'] : t['startPoint']), h: t['textHeight'] || 1, rot: t['rotation'] || 0,
          text: decodeText(String(t['text'] ?? '')),
          ha: aligned ? (ha === 4 ? 1 : (Math.min(2, ha) as 0 | 1 | 2)) : 0,
          va: aligned ? (ha === 4 ? 2 : (Math.min(3, va) as 0 | 1 | 2 | 3)) : 0,
        });
      }
      case 'MTEXT': {
        const at = (e['attachmentPoint'] as number) || 1;
        const d = e['direction'] as Pt | undefined;
        return [{
          type: 'text', ...common, p: xy(e['insertionPoint']), h: e['textHeight'] || 1,
          rot: d && (d.x || d.y) ? Math.atan2(d.y, d.x) : e['rotation'] || 0,
          text: wrapText(plainMText(String(e['text'] ?? '')), e['textHeight'] || 1, e['rectWidth']),
          ha: ((at - 1) % 3) as 0 | 1 | 2, va: at <= 3 ? 3 : at <= 6 ? 2 : 1,
        }];
      }
      case 'INSERT':
      case 'MINSERT': {
        const out = ocs({
          type: 'insert', ...common, block: e['name'], p: xy(e['insertionPoint']), sx: scaleOr1(e['xScale']), sy: scaleOr1(e['yScale']),
          rot: e['rotation'] || 0, cols: arrayCount(e['columnCount']), rows: arrayCount(e['rowCount']),
          dx: e['columnSpacing'] || 0, dy: e['rowSpacing'] || 0,
        });
        for (const a of ((e['attribs'] ?? []) as Raw[]).filter(shown)) out.push(...convert({ ...a, type: 'ATTRIB' } as Raw));
        return out;
      }
      case 'SOLID':
      case 'TRACE': {
        const q = [e['corner1'], e['corner2'], e['corner4'] ?? e['corner3'], e['corner3']].map(xy);
        return ocs({ type: 'hatch', ...common, solid: true, loops: [q] });
      }
      case 'HATCH': {
        const loops = ((e['boundaryPaths'] ?? []) as DwgBoundaryPath[]).map(hatchLoop).filter((l) => l.length > 1);
        if (!loops.length) return [];
        const solid = e['solidFill'] === 1;
        if (!solid) patterns++;
        return ocs({ type: 'hatch', ...common, solid, loops });
      }
      case 'DIMENSION': {
        const kind = ((e['dimensionType'] as number) ?? 0) & 15;
        if (kind > 1 || !e['subDefinitionPoint1']) {
          if (!e['name']) {
            skipped.set('DIMENSION', (skipped.get('DIMENSION') ?? 0) + 1);
            return [];
          }
          return [{ type: 'insert', ...common, block: e['name'], p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, cols: 1, rows: 1, dx: 0, dy: 0 }];
        }
        const p1 = xy(e['subDefinitionPoint1']);
        const p2 = xy(e['subDefinitionPoint2']);
        const text = e['text'] ? plainMText(String(e['text'])) : '';
        // LibreDWG groups extended data by application.
        const groups = (e['xdata'] ?? []) as { value: { code: number; value: unknown }[] }[];
        const xdata = groups.flatMap((g) => g.value.map((x): [number, unknown] => [x.code, x.value]));
        return [{
          type: 'dim', ...common, p1, p2, at: xy(e['definitionPoint']),
          ...dimLook([dimOverride(xdata), dimStyles.get(String(e['styleName'] ?? '').toUpperCase()), dimDefault]),
          angle: kind === 1 ? Math.atan2(p2.y - p1.y, p2.x - p1.x) : e['rotationAngle'] || 0,
          ...(text && text !== '<>' ? { text } : {}),
        }];
      }
      case 'REGION': {
        const model = (e['data'] || e['sabBytes']) as string | Uint8Array | undefined;
        const out = model && regionOutlines(model, common);
        if (!out) skipped.set(e.type, (skipped.get(e.type) ?? 0) + 1);
        return out || [];
      }
      case 'VIEWPORT':
      case 'ATTDEF':
      case 'SEQEND':
        return [];
      default:
        skipped.set(e.type, (skipped.get(e.type) ?? 0) + 1);
        return [];
    }
  };
  const list = (src: readonly DwgEntity[], skip: ReadonlySet<string> = new Set()): Entity[] => {
    // LibreDWG lists attributes twice: on their insert and as entities of the space.
    const owned = new Set(src.flatMap((e) => ((e as Raw)['attribs'] ?? []).map((a: DwgEntity) => a.handle)));
    return src.filter((e) => !skip.has(e.handle) && !owned.has(e.handle) && shown(e)).flatMap(convert);
  };

  const layers = db.tables.LAYER.entries.map((l) =>
    makeLayer(l.name, {
      color: l.colorIndex > 0 && l.colorIndex < 256 ? l.colorIndex : l.color ? nearestAci(l.color) : 7,
      visible: !l.off && !l.frozen,
      locked: !!l.locked,
      plot: l.plotFlag !== 0,
      ltype: lineTypeOf(l.lineType),
    }),
  );
  const records = db.tables.BLOCK_RECORD.entries;
  // LibreDWG lists the objects of all layouts together; only the block records tell them apart.
  const layouts = records.filter((b) => /^\*paper_space/i.test(b.name));
  const paper = new Set(layouts.flatMap((b) => b.entities).map((e) => e.handle));
  const objects = layouts.flatMap((b) => b.entities).filter((e) => e.type !== 'VIEWPORT').length;
  const blocks: Block[] = db.tables.BLOCK_RECORD.entries
    .filter((b) => !/^\*(model|paper)_space/i.test(b.name))
    .map((b) => ({ name: b.name, base: xy(b.basePoint), entities: list(b.entities) }));
  let entities = list(db.entities, paper);
  const current = layouts.find((b) => /^\*paper_space$/i.test(b.name));
  // Hidden or unsupported objects also belong to the model. Attributes are listed without their insert.
  const model = db.entities.some((e) => !paper.has(e.handle) && !['VIEWPORT', 'ATTDEF', 'ATTRIB', 'SEQEND'].includes(e.type));
  const usePaper = !model && !!current?.entities.some((e) => e.type !== 'VIEWPORT');
  if (usePaper) entities = list(current!.entities);
  notes.push(...omittedNotes(records.filter((b) => b.flags & 12).map((b) => b.name), objects, usePaper));
  if (curves) notes.push(`${curves} spline(s) were converted to polylines.`);
  if (hidden) notes.push(hiddenNote(hidden));
  if (wide) notes.push(wideNote(wide));
  if (patterns) notes.push(patternNote(patterns));
  return finish(layers, blocks, entities, Number(db.header.INSUNITS) || 0, skipped, notes);
}

function hatchLoop(path: DwgBoundaryPath): Vertex[] {
  if ('vertices' in path) return path.vertices.map((v) => vertex(xy(v), v.bulge ?? 0));
  const loop: Vertex[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const e of (path.edges ?? []) as any[]) {
    if (e.type === 1) appendEdge(loop, [xy(e.start), xy(e.end)]);
    else if (e.type === 2) appendEdge(loop, arcEdge(xy(e.center), e.radius, e.startAngle, e.endAngle ?? TAU, e.isCCW !== false));
    else if (e.type === 3)
      appendEdge(loop, ellipseEdge(xy(e.center), xy(e.end), e.lengthOfMinorAxis, e.startAngle, e.endAngle, e.isCCW !== false));
    else if (e.type === 4) appendEdge(loop, splinePoints(e.degree, e.knots, e.controlPoints, e.controlPoints.map((c: { weight?: number }) => c.weight ?? 1)));
  }
  closeLoop(loop);
  return loop;
}
