import type { Box, InsertEntity, Pt } from '../core/types';
import { MAX_COUNT, makeInsert } from '../core/doc';
import { emptyBox, growBox } from '../core/geom';

export type Stagger = 'none' | 'rows' | 'columns';

export interface StepParams {
  cols: number;
  rows: number;
  pitchX: number;
  pitchY: number;
  stagger: Stagger;
  /** Shift of every second row (along X) or column (along Y). */
  offset: number;
  /** Turn every second row or column by 180 degrees. */
  turn: boolean;
}

function check(p: StepParams): void {
  for (const [n, label] of [
    [p.cols, 'Columns'],
    [p.rows, 'Rows'],
  ] as const)
    if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) throw new Error(`${label} must be a whole number from 1 to ${MAX_COUNT}.`);
  if (p.cols > 1 && !(p.pitchX > 0)) throw new Error('X pitch must be greater than zero.');
  if (p.rows > 1 && !(p.pitchY > 0)) throw new Error('Y pitch must be greater than zero.');
}

/**
 * Outline of the whole array, measured from the base point of its first cell.
 * Every second line may be shifted. Turned cells keep their outline, because they turn about its centre.
 */
function arrayBox(p: StepParams, cell: Box): Box {
  const byColumn = p.stagger === 'columns';
  const shift = p.stagger === 'none' ? 0 : p.offset;
  const lines = byColumn ? p.cols : p.rows;
  const out = emptyBox();
  for (const k of new Set([0, 1, lines - 2, lines - 1])) {
    if (k < 0 || k >= lines) continue;
    const odd = k % 2 === 1;
    const x = byColumn ? k * p.pitchX : odd ? shift : 0;
    const y = byColumn ? (odd ? shift : 0) : k * p.pitchY;
    const w = byColumn ? 0 : (p.cols - 1) * p.pitchX;
    const h = byColumn ? (p.rows - 1) * p.pitchY : 0;
    growBox(out, { x0: cell.x0 + x, y0: cell.y0 + y, x1: cell.x1 + x + w, y1: cell.y1 + y + h });
  }
  return out;
}

/** Overall size of the printed array for a block with the given bounds. */
export function arraySize(p: StepParams, cell: Box): { w: number; h: number } {
  const b = arrayBox(p, cell);
  return { w: b.x1 - b.x0, h: b.y1 - b.y0 };
}

/**
 * Build a step-and-repeat array whose overall outline is centred on `center`.
 * Plain arrays need one block reference, staggered or turned arrays need two.
 * `cell` is the block bounds relative to the block base point.
 */
export function stepRepeat(block: string, p: StepParams, cell: Box, center: Pt): InsertEntity[] {
  check(p);
  const alternate = p.stagger !== 'none' || p.turn;
  const byColumn = p.stagger === 'columns';
  const box = arrayBox(p, cell);
  const x = center.x - (box.x0 + box.x1) / 2;
  const y = center.y - (box.y0 + box.y1) / 2;
  const grid = (px: number, py: number, cols: number, rows: number, dx: number, dy: number, turn: boolean): InsertEntity =>
    // The block turns about its base point, so move it back onto the centre of the cell.
    makeInsert(block, turn ? { x: px + cell.x0 + cell.x1, y: py + cell.y0 + cell.y1 } : { x: px, y: py }, {
      cols,
      rows,
      dx: cols > 1 ? dx : 0,
      dy: rows > 1 ? dy : 0,
      sx: turn ? -1 : 1,
      sy: turn ? -1 : 1,
    });
  if (!alternate) return [grid(x, y, p.cols, p.rows, p.pitchX, p.pitchY, false)];
  const shift = p.stagger === 'none' ? 0 : p.offset;
  const out: InsertEntity[] = [];
  if (byColumn) {
    out.push(grid(x, y, Math.ceil(p.cols / 2), p.rows, p.pitchX * 2, p.pitchY, false));
    if (p.cols > 1) out.push(grid(x + p.pitchX, y + shift, Math.floor(p.cols / 2), p.rows, p.pitchX * 2, p.pitchY, p.turn));
  } else {
    out.push(grid(x, y, p.cols, Math.ceil(p.rows / 2), p.pitchX, p.pitchY * 2, false));
    if (p.rows > 1) out.push(grid(x + shift, y + p.pitchY, p.cols, Math.floor(p.rows / 2), p.pitchX, p.pitchY * 2, p.turn));
  }
  return out;
}

/** Largest column and row count whose array fits into the given area. */
export function fitCounts(
  p: Omit<StepParams, 'cols' | 'rows'>,
  cell: Box,
  area: { w: number; h: number },
): { cols: number; rows: number } {
  if (!(p.pitchX > 0) || !(p.pitchY > 0)) throw new Error('Pitch must be greater than zero.');
  const eps = 1e-9;
  const most = (size: number, one: number, pitch: number): number =>
    Math.max(0, Math.min(MAX_COUNT + 1, Math.floor((size - one) / pitch + eps) + 1));
  let cols = most(area.w, cell.x1 - cell.x0, p.pitchX);
  let rows = most(area.h, cell.y1 - cell.y0, p.pitchY);
  const fitCols = (r: number): void => {
    while (cols > 0 && arraySize({ ...p, cols, rows: r }, cell).w > area.w + eps) cols--;
  };
  const fitRows = (c: number): void => {
    while (rows > 0 && arraySize({ ...p, cols: c, rows }, cell).h > area.h + eps) rows--;
  };
  // The number of alternating lines decides whether the shift takes up room in the other direction.
  if (p.stagger === 'columns') {
    fitCols(1);
    fitRows(cols);
  } else {
    fitRows(1);
    fitCols(rows);
  }
  if (cols < 1 || rows < 1) throw new Error('The pattern does not fit into the area.');
  return { cols, rows };
}

/** Pitch that closes the pattern on the cylinder without a seam. */
export function seamlessPitch(circumference: number, repeats: number, staggered: boolean): number {
  if (!(circumference > 0)) throw new Error('Circumference must be greater than zero.');
  if (!(Number.isInteger(repeats) && repeats > 0)) throw new Error('Repeats around must be a positive whole number.');
  if (staggered && repeats % 2 !== 0) throw new Error('Alternating rows need an even number of repeats to close at the seam.');
  return circumference / repeats;
}
