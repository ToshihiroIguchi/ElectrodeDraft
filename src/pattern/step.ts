import type { Box, InsertEntity, Pt } from '../core/types';
import { makeInsert } from '../core/doc';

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

export const MAX_COUNT = 100_000;

function check(p: StepParams): void {
  for (const [n, label] of [
    [p.cols, 'Columns'],
    [p.rows, 'Rows'],
  ] as const)
    if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) throw new Error(`${label} must be a whole number from 1 to ${MAX_COUNT}.`);
  if (p.cols > 1 && !(p.pitchX > 0)) throw new Error('X pitch must be greater than zero.');
  if (p.rows > 1 && !(p.pitchY > 0)) throw new Error('Y pitch must be greater than zero.');
}

/** Distance covered by the cell origins, including the stagger shift. */
export function originSpan(p: StepParams): { w: number; h: number; minX: number; minY: number } {
  const sx = p.stagger === 'rows' && p.rows > 1 ? p.offset : 0;
  const sy = p.stagger === 'columns' && p.cols > 1 ? p.offset : 0;
  return {
    w: (p.cols - 1) * p.pitchX + Math.abs(sx),
    h: (p.rows - 1) * p.pitchY + Math.abs(sy),
    minX: Math.min(0, sx),
    minY: Math.min(0, sy),
  };
}

/** Overall size of the printed array for a block with the given bounds. */
export function arraySize(p: StepParams, cell: Box): { w: number; h: number } {
  const s = originSpan(p);
  return { w: s.w + cell.x1 - cell.x0, h: s.h + cell.y1 - cell.y0 };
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
  // With turned cells the outline must hold both orientations.
  const c: Box = p.turn
    ? {
        x0: Math.min(cell.x0, -cell.x1),
        x1: Math.max(cell.x1, -cell.x0),
        y0: Math.min(cell.y0, -cell.y1),
        y1: Math.max(cell.y1, -cell.y0),
      }
    : cell;
  const span = originSpan(p);
  const x = center.x - span.w / 2 - span.minX - (c.x0 + c.x1) / 2;
  const y = center.y - span.h / 2 - span.minY - (c.y0 + c.y1) / 2;
  const grid = (px: number, py: number, cols: number, rows: number, dx: number, dy: number, turn: boolean): InsertEntity =>
    makeInsert(block, { x: px, y: py }, {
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
  const count = (size: number, one: number, pitch: number): number => Math.floor((size - one) / pitch + eps) + 1;
  const w = cell.x1 - cell.x0;
  const h = cell.y1 - cell.y0;
  let cols = count(area.w, w, p.pitchX);
  let rows = count(area.h, h, p.pitchY);
  if (p.stagger === 'rows' && rows > 1) cols = count(area.w - Math.abs(p.offset), w, p.pitchX);
  if (p.stagger === 'columns' && cols > 1) rows = count(area.h - Math.abs(p.offset), h, p.pitchY);
  if (cols < 1 || rows < 1) throw new Error('The pattern does not fit into the area.');
  return { cols, rows };
}
