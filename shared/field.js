import { COLS, ROWS, EMPTY, GARBAGE } from './constants.js';
import { SHAPES } from './pieces.js';

// Pure helpers over a field (Array(ROWS * COLS) of one-char codes). They mutate the array they get.

export function createField() {
  return new Array(ROWS * COLS).fill(EMPTY);
}

export function serializeField(field) {
  return field.join('');
}

export function parseField(str) {
  if (typeof str !== 'string' || str.length !== ROWS * COLS) return null;
  return str.split('');
}

export function isValidFieldString(str) {
  return typeof str === 'string' && str.length === ROWS * COLS && /^[.A-Za-z]+$/.test(str);
}

export function isItemCell(c) {
  return c >= 'a' && c <= 'z';
}

export function collides(field, type, rot, x, y) {
  const shape = SHAPES[type][rot];
  for (let i = 0; i < shape.length; i++) {
    const cx = x + shape[i][0];
    const cy = y + shape[i][1];
    if (cx < 0 || cx >= COLS || cy >= ROWS) return true;
    if (cy < 0) continue; // above the top is open space
    if (field[cy * COLS + cx] !== EMPTY) return true;
  }
  return false;
}

// Lowest y the piece can fall to from (x, y).
export function dropY(field, type, rot, x, y) {
  while (!collides(field, type, rot, x, y + 1)) y++;
  return y;
}

// Writes the piece into the field. Returns true if part of it stuck out above the top.
export function placePiece(field, type, rot, x, y) {
  const shape = SHAPES[type][rot];
  let above = false;
  for (let i = 0; i < shape.length; i++) {
    const cx = x + shape[i][0];
    const cy = y + shape[i][1];
    if (cy < 0) {
      above = true;
      continue;
    }
    field[cy * COLS + cx] = type;
  }
  return above;
}

export function isRowFull(field, y) {
  for (let x = 0; x < COLS; x++) if (field[y * COLS + x] === EMPTY) return false;
  return true;
}

export function isRowEmpty(field, y) {
  for (let x = 0; x < COLS; x++) if (field[y * COLS + x] !== EMPTY) return false;
  return true;
}

function removeRow(field, y) {
  field.splice(y * COLS, COLS);
  for (let x = 0; x < COLS; x++) field.unshift(EMPTY);
}

// Removes every full row. Returns the rows removed (their y before removal, top to bottom)
// and the item codes that were sitting in them.
export function clearFullLines(field) {
  const rows = [];
  const items = [];
  for (let y = 0; y < ROWS; y++) {
    if (!isRowFull(field, y)) continue;
    rows.push(y);
    for (let x = 0; x < COLS; x++) {
      const c = field[y * COLS + x];
      if (isItemCell(c)) items.push(c);
    }
  }
  // Removing a row shifts everything above it down by one, so rows below keep their index:
  // go top to bottom and each y is still valid when its turn comes.
  for (const y of rows) removeRow(field, y);
  return { rows, items };
}

// Pushes the stack up by n rows of garbage, each with one hole.
// Returns true if blocks were pushed out through the top.
export function addGarbage(field, n, rng) {
  let overflow = false;
  for (let i = 0; i < n; i++) {
    if (!isRowEmpty(field, 0)) overflow = true;
    field.splice(0, COLS);
    const hole = rng.int(COLS);
    for (let x = 0; x < COLS; x++) field.push(x === hole ? EMPTY : GARBAGE);
  }
  return overflow;
}

// Height of each column (0 = empty column).
export function columnHeights(field) {
  const h = new Array(COLS).fill(0);
  for (let x = 0; x < COLS; x++) {
    for (let y = 0; y < ROWS; y++) {
      if (field[y * COLS + x] !== EMPTY) {
        h[x] = ROWS - y;
        break;
      }
    }
  }
  return h;
}

export function stackHeight(field) {
  for (let y = 0; y < ROWS; y++) if (!isRowEmpty(field, y)) return ROWS - y;
  return 0;
}

export function countBlocks(field) {
  let n = 0;
  for (let i = 0; i < field.length; i++) if (field[i] !== EMPTY) n++;
  return n;
}
