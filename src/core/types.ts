/** All lengths are millimetres, all angles are radians, arcs run counter-clockwise. */
export interface Pt {
  x: number;
  y: number;
}

/** Polyline vertex. `b` is the DXF bulge of the segment that starts here. */
export interface Vertex extends Pt {
  b?: number;
}

export interface Common {
  layer: string;
  /** AutoCAD Color Index; undefined means "by layer". */
  color?: number;
  /** Made by the plate tools, and replaced when the plate is generated again. */
  plate?: boolean;
}

export interface LineEntity extends Common {
  type: 'line';
  p1: Pt;
  p2: Pt;
}
export interface PolylineEntity extends Common {
  type: 'polyline';
  pts: Vertex[];
  closed: boolean;
}
export interface CircleEntity extends Common {
  type: 'circle';
  c: Pt;
  r: number;
}
export interface ArcEntity extends Common {
  type: 'arc';
  c: Pt;
  r: number;
  a0: number;
  a1: number;
}
export interface EllipseEntity extends Common {
  type: 'ellipse';
  c: Pt;
  /** Major axis vector relative to the centre. */
  major: Pt;
  ratio: number;
  a0: number;
  a1: number;
}
/** Horizontal alignment: 0 left, 1 centre, 2 right. Vertical: 0 baseline, 1 bottom, 2 middle, 3 top. */
export interface TextEntity extends Common {
  type: 'text';
  p: Pt;
  h: number;
  rot: number;
  text: string;
  ha: 0 | 1 | 2;
  va: 0 | 1 | 2 | 3;
}
/**
 * Block reference, optionally repeated on a grid (DXF MINSERT). The grid axes follow `rot`
 * and the spacing is not affected by `sx` / `sy`.
 */
export interface InsertEntity extends Common {
  type: 'insert';
  block: string;
  p: Pt;
  sx: number;
  sy: number;
  rot: number;
  cols: number;
  rows: number;
  dx: number;
  dy: number;
}
/** Filled region; loops combine with the even-odd rule. */
export interface HatchEntity extends Common {
  type: 'hatch';
  loops: Vertex[][];
  solid: boolean;
}
/** Linear dimension measured along `angle`; the dimension line passes through `at`. */
export interface DimEntity extends Common {
  type: 'dim';
  p1: Pt;
  p2: Pt;
  at: Pt;
  angle: number;
  h: number;
  text?: string;
  /** The displayed value is the measured length times this factor (DXF DIMLFAC), for enlarged views. */
  factor?: number;
}
export interface PointEntity extends Common {
  type: 'point';
  p: Pt;
}

export type Entity =
  | LineEntity
  | PolylineEntity
  | CircleEntity
  | ArcEntity
  | EllipseEntity
  | TextEntity
  | InsertEntity
  | HatchEntity
  | DimEntity
  | PointEntity;

export type LineType = 'continuous' | 'dashed' | 'center';

export interface Layer {
  name: string;
  color: number;
  visible: boolean;
  locked: boolean;
  /** Closed shapes on this layer represent printed area and are drawn filled (even-odd). */
  fill: boolean;
  plot: boolean;
  ltype: LineType;
}

export interface Block {
  name: string;
  base: Pt;
  entities: Entity[];
}

/** Documents are immutable: every edit creates a new object that shares unchanged parts. */
export interface Doc {
  layers: Layer[];
  blocks: Record<string, Block>;
  entities: Entity[];
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
