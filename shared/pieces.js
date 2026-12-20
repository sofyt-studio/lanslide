import { COLS, PIECE_TYPES } from './constants.js';

// Each piece lives in a square box; rotation turns the box clockwise.
const BASE = {
  I: { size: 4, cells: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  O: { size: 4, cells: [[1, 0], [2, 0], [1, 1], [2, 1]], fixed: true },
  T: { size: 3, cells: [[1, 0], [0, 1], [1, 1], [2, 1]] },
  S: { size: 3, cells: [[1, 0], [2, 0], [0, 1], [1, 1]] },
  Z: { size: 3, cells: [[0, 0], [1, 0], [1, 1], [2, 1]] },
  J: { size: 3, cells: [[0, 0], [0, 1], [1, 1], [2, 1]] },
  L: { size: 3, cells: [[2, 0], [0, 1], [1, 1], [2, 1]] },
};

// SHAPES[type][rot] -> array of [x, y] offsets inside the box. rot is 0..3, clockwise.
export const SHAPES = {};
export const BOX = {};
for (const type of PIECE_TYPES) {
  const { size, cells, fixed } = BASE[type];
  BOX[type] = size;
  const rots = [cells];
  for (let r = 1; r < 4; r++) {
    const prev = rots[r - 1];
    rots.push(fixed ? prev : prev.map(([x, y]) => [size - 1 - y, x]));
  }
  SHAPES[type] = rots;
}

// Offsets tried, in order, when a rotation does not fit in place.
export const KICKS = [[0, 0], [-1, 0], [1, 0], [0, -1], [-2, 0], [2, 0], [-1, -1], [1, -1]];

export function spawnPosition(type) {
  const minY = Math.min(...SHAPES[type][0].map(([, y]) => y));
  return { x: Math.floor((COLS - BOX[type]) / 2), y: -minY };
}

// Absolute cells [x, y] of a piece.
export function pieceCells(type, rot, x, y) {
  return SHAPES[type][rot].map(([cx, cy]) => [x + cx, y + cy]);
}
