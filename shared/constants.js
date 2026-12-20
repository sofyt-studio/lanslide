// Shared constants. Imported by the browser client, the server and the bots.

export const COLS = 12;
export const ROWS = 22;

// A field is an Array(ROWS * COLS) of one-character codes, index = y * COLS + x, y = 0 is the top.
//   '.'            empty
//   'I O T S Z J L' a block left by that piece (uppercase)
//   'X'            garbage
//   lowercase      an item block (see items.js)
export const EMPTY = '.';
export const GARBAGE = 'X';
export const PIECE_TYPES = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'];

export const MAX_PLAYERS = 6;
export const INVENTORY_MAX = 18;
export const NEXT_COUNT = 3;

// Timing (milliseconds)
export const LOCK_DELAY = 450;
export const MAX_LOCK_RESETS = 12;
export const COUNTDOWN_MS = 3000;

// The landslide: after this long, every living player gets a rubble row at a shrinking interval.
export const PRESSURE_AFTER_MS = 150000;
export const PRESSURE_EVERY_MS = 8000;
export const PRESSURE_MIN_MS = 2500;

export const DEFAULT_SETTINGS = Object.freeze({
  startLevel: 1,
  linesPerLevel: 8,
  items: true, // item blocks appear in the stacks
  itemEvery: 2, // one item block appears for every N lines you clear
  garbage: true, // clearing 2+ lines at once sends garbage to everyone else
});

// Lines sent to every other player when clearing n lines at once.
export function garbageFor(n) {
  return n >= 4 ? 4 : n === 3 ? 2 : n === 2 ? 1 : 0;
}

// Milliseconds per gravity step at a given level.
export function gravityInterval(level) {
  return Math.max(40, Math.round(900 * Math.pow(0.84, level - 1)));
}
