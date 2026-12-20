import { COLS, ROWS, EMPTY } from './constants.js';
import { addGarbage, clearFullLines, columnHeights, isItemCell } from './field.js';

// Item blocks. The code is the character stored in the field and sent over the wire.
//   kind 'attack' — meant for rivals; a Shield on the target blocks it.
//   kind 'boost'  — meant for yourself (or a friend); never blocked.
//   duration      — timed effects, in ms. Items without one change the field at once.
//   weight        — how often it shows up.
export const ITEMS = Object.freeze({
  r: { id: 'rubble', kind: 'attack', weight: 18 }, // +1 garbage row
  t: { id: 'termites', kind: 'attack', weight: 10 }, // eats random blocks, leaving holes
  m: { id: 'magnet', kind: 'attack', weight: 6 }, // every row slides to one side
  f: { id: 'fog', kind: 'attack', weight: 8, duration: 10000 }, // field hidden except near the piece
  u: { id: 'turbo', kind: 'attack', weight: 8, duration: 10000 }, // pieces fall 4x faster
  k: { id: 'jam', kind: 'attack', weight: 6, duration: 6000 }, // rotation is jammed
  s: { id: 'swap', kind: 'attack', weight: 4 }, // trade fields with the target
  c: { id: 'sweep', kind: 'boost', weight: 16 }, // removes the bottom row
  d: { id: 'drill', kind: 'boost', weight: 8 }, // removes the tallest column
  g: { id: 'gravity', kind: 'boost', weight: 6 }, // every block falls, holes close
  h: { id: 'shield', kind: 'boost', weight: 6, duration: 12000 }, // blocks attacks and garbage
});

export const ITEM_CODES = Object.keys(ITEMS);
export const TIMED_EFFECTS = ITEM_CODES.filter((c) => ITEMS[c].duration).map((c) => ITEMS[c].id);
export const TURBO_FACTOR = 4;
export const TERMITE_BITES = 10;
export const SWAP_HEADROOM = 6; // rows kept clear at the top after a swap

const TOTAL_WEIGHT = ITEM_CODES.reduce((s, c) => s + ITEMS[c].weight, 0);

export function isItemCode(c) {
  return typeof c === 'string' && c.length === 1 && Object.hasOwn(ITEMS, c);
}

export function randomItemCode(rng) {
  let roll = rng() * TOTAL_WEIGHT;
  for (const c of ITEM_CODES) {
    roll -= ITEMS[c].weight;
    if (roll < 0) return c;
  }
  return ITEM_CODES[0];
}

// Turns one random plain block into an item block. Returns the code, or null if there was no room.
export function plantItem(field, rng) {
  const candidates = [];
  for (let i = 0; i < field.length; i++) {
    const c = field[i];
    if (c !== EMPTY && !isItemCell(c)) candidates.push(i);
  }
  if (!candidates.length) return null;
  const code = randomItemCode(rng);
  field[rng.pick(candidates)] = code;
  return code;
}

// ---- Instant field effects. Each mutates the field. ----

export function applyRubble(field, rng) {
  return addGarbage(field, 1, rng);
}

export function applyTermites(field, rng) {
  const blocks = [];
  for (let i = 0; i < field.length; i++) if (field[i] !== EMPTY) blocks.push(i);
  rng.shuffle(blocks);
  for (let i = 0; i < Math.min(TERMITE_BITES, blocks.length); i++) field[blocks[i]] = EMPTY;
}

export function applyMagnet(field, rng) {
  const toLeft = rng() < 0.5;
  for (let y = 0; y < ROWS; y++) {
    const row = [];
    for (let x = 0; x < COLS; x++) {
      const c = field[y * COLS + x];
      if (c !== EMPTY) row.push(c);
    }
    if (!row.length || row.length === COLS) continue;
    const pad = new Array(COLS - row.length).fill(EMPTY);
    const out = toLeft ? row.concat(pad) : pad.concat(row);
    for (let x = 0; x < COLS; x++) field[y * COLS + x] = out[x];
  }
}

export function applySweep(field) {
  field.splice((ROWS - 1) * COLS, COLS);
  for (let x = 0; x < COLS; x++) field.unshift(EMPTY);
}

export function applyDrill(field, rng) {
  const heights = columnHeights(field);
  const max = Math.max(...heights);
  if (max === 0) return;
  const tallest = [];
  heights.forEach((h, x) => h === max && tallest.push(x));
  const col = rng.pick(tallest);
  for (let y = 0; y < ROWS; y++) field[y * COLS + col] = EMPTY;
}

// Every block falls straight down. Returns what clearFullLines returns for the rows this completes.
export function applyGravity(field) {
  for (let x = 0; x < COLS; x++) {
    let write = ROWS - 1;
    for (let y = ROWS - 1; y >= 0; y--) {
      const c = field[y * COLS + x];
      if (c === EMPTY) continue;
      field[y * COLS + x] = EMPTY;
      field[write * COLS + x] = c;
      write--;
    }
  }
  return clearFullLines(field);
}

// Replaces the field with the other player's, keeping the top rows clear so the piece in play has room.
export function applySwap(field, incoming) {
  for (let i = 0; i < field.length; i++) {
    field[i] = i < SWAP_HEADROOM * COLS ? EMPTY : incoming[i];
  }
}
