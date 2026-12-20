import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLS, ROWS, EMPTY, GARBAGE, garbageFor } from '../shared/constants.js';
import { makeRng } from '../shared/rng.js';
import { SHAPES } from '../shared/pieces.js';
import {
  createField, collides, clearFullLines, addGarbage, columnHeights, countBlocks, stackHeight,
} from '../shared/field.js';
import { applyMagnet, applyGravity, applyDrill, applySweep, applyTermites, ITEM_CODES } from '../shared/items.js';
import { Game } from '../shared/game.js';

const set = (f, x, y, c = 'T') => { f[y * COLS + x] = c; };
const fillRow = (f, y, hole = -1, c = GARBAGE) => {
  for (let x = 0; x < COLS; x++) if (x !== hole) set(f, x, y, c);
};

test('every piece has 4 cells in every rotation', () => {
  for (const type of Object.keys(SHAPES)) {
    assert.equal(SHAPES[type].length, 4);
    for (const rot of SHAPES[type]) assert.equal(rot.length, 4);
  }
});

test('walls and floor collide, open sky does not', () => {
  const f = createField();
  assert.equal(collides(f, 'T', 0, 0, 0), false);
  assert.equal(collides(f, 'T', 0, -1, 0), true);
  assert.equal(collides(f, 'T', 0, COLS - 2, 0), true);
  assert.equal(collides(f, 'T', 0, 4, ROWS - 1), true);
  assert.equal(collides(f, 'I', 0, 4, -1), false);
});

test('clearFullLines removes rows, keeps the rest in order, reports items', () => {
  const f = createField();
  fillRow(f, ROWS - 1);
  fillRow(f, ROWS - 2, 3);
  fillRow(f, ROWS - 3);
  set(f, 5, ROWS - 1, 'r');
  set(f, 0, ROWS - 4, 'J');
  const { rows, items } = clearFullLines(f);
  assert.deepEqual(rows, [ROWS - 3, ROWS - 1]);
  assert.deepEqual(items, ['r']);
  assert.equal(f.length, ROWS * COLS);
  assert.equal(f[(ROWS - 1) * COLS + 3], EMPTY); // the row with the hole is now at the bottom
  assert.equal(f[(ROWS - 2) * COLS + 0], 'J');
  assert.equal(countBlocks(f), COLS - 1 + 1);
});

test('garbage pushes the stack up and reports overflow', () => {
  const rng = makeRng(7);
  const f = createField();
  set(f, 2, ROWS - 1);
  assert.equal(addGarbage(f, 2, rng), false);
  assert.equal(f[(ROWS - 3) * COLS + 2], 'T');
  assert.equal(countBlocks(f), 1 + 2 * (COLS - 1));
  set(f, 0, 0);
  assert.equal(addGarbage(f, 1, rng), true);
  assert.equal(f.length, ROWS * COLS);
});

test('instant items keep the field well formed', () => {
  const rng = makeRng(3);
  const f = createField();
  for (let y = ROWS - 6; y < ROWS; y++) fillRow(f, y, y % COLS);
  set(f, 4, ROWS - 9);
  const before = countBlocks(f);
  applyMagnet(f, rng);
  assert.equal(countBlocks(f), before);
  applyTermites(f, rng);
  assert.equal(countBlocks(f), before - 10);
  applyDrill(f, rng);
  assert.equal(Math.max(...columnHeights(f)) <= 9, true);
  const h = stackHeight(f);
  applySweep(f);
  assert.equal(stackHeight(f), h - 1);
  applyGravity(f);
  // after gravity no column has a hole under a block
  for (let x = 0; x < COLS; x++) {
    let seen = false;
    for (let y = 0; y < ROWS; y++) {
      if (f[y * COLS + x] !== EMPTY) seen = true;
      else assert.equal(seen, false, `hole in column ${x}`);
    }
  }
  assert.equal(f.length, ROWS * COLS);
});

test('garbage table', () => {
  assert.deepEqual([1, 2, 3, 4].map(garbageFor), [0, 1, 2, 4]);
});

test('piece order: repeatable for a seat, different between seats', () => {
  const first = (salt) => {
    const g = new Game({ seed: 42, salt });
    const seq = [];
    g.on('spawn', ({ type }) => seq.push(type));
    g.start();
    for (let i = 0; i < 13 && g.alive; i++) g.hardDrop();
    return seq.join('');
  };
  assert.equal(first(1), first(1));
  const orders = new Set([1, 2, 3, 4, 5, 6].map(first));
  assert.ok(orders.size >= 5, `seats share piece orders: ${[...orders]}`);
});

test('items can be taken from the queue by code', () => {
  const g = new Game({ seed: 3 });
  g.start();
  g.inventory.push('r', 's', 'r', 'h');
  assert.equal(g.takeItem('s'), 's');
  assert.equal(g.takeItem('s'), null);
  assert.equal(g.takeItem(), 'r');
  assert.deepEqual(g.inventory, ['r', 'h']);
});

test('two games in the same seat with the same seed get the same pieces', () => {
  const a = new Game({ seed: 42, salt: 1 });
  const b = new Game({ seed: 42, salt: 1 });
  const seqA = [];
  const seqB = [];
  a.on('spawn', ({ type }) => seqA.push(type));
  b.on('spawn', ({ type }) => seqB.push(type));
  a.start();
  b.start();
  for (let i = 0; i < 30 && a.alive && b.alive; i++) {
    a.move(i % 2 ? -1 : 1);
    a.hardDrop();
    b.hardDrop();
  }
  const n = Math.min(seqA.length, seqB.length);
  assert.ok(n >= 7);
  assert.deepEqual(seqA.slice(0, n), seqB.slice(0, n));
});

test('a game played by dropping pieces ends, and stays consistent throughout', () => {
  const g = new Game({ seed: 5 });
  let dead = false;
  let fields = 0;
  g.on('dead', () => { dead = true; });
  g.on('field', () => { fields++; assert.equal(g.field.length, ROWS * COLS); });
  g.start();
  for (let i = 0; i < 500 && !dead; i++) g.hardDrop();
  assert.equal(dead, true);
  assert.equal(g.alive, false);
  assert.equal(g.active, null);
  assert.ok(fields > 5);
});

test('gravity, lock delay and clearing a line', () => {
  const g = new Game({ seed: 9, settings: { items: false } });
  // leave room for a flat I piece on the bottom row: columns 4..7
  for (let x = 0; x < COLS; x++) if (x < 4 || x > 7) set(g.field, x, ROWS - 1, GARBAGE);
  g.next[0] = 'I';
  let cleared = 0;
  g.on('lines', ({ n }) => { cleared += n; });
  g.start();
  assert.equal(g.active.type, 'I');
  for (let t = 0; t < 60000 && cleared === 0; t += 16) g.update(16);
  assert.equal(cleared, 1);
  assert.equal(g.lines, 1);
  assert.equal(countBlocks(g.field), 0);
});

test('items: collecting, timed effects, jam, swap, garbage under the piece', () => {
  const g = new Game({ seed: 11 });
  g.start();
  fillRow(g.field, ROWS - 1, 0);
  set(g.field, 5, ROWS - 1, 'h');
  // drop a vertical I into column 0 to finish the row
  g.active = { type: 'I', rot: 1, x: -2, y: 0 };
  g.hardDrop();
  assert.deepEqual(g.inventory, ['h']);
  assert.equal(g.takeItem(), 'h');
  assert.equal(g.takeItem(), null);

  g.applyItem('k');
  assert.ok(g.effects.jam > 0);
  assert.equal(g.rotate(1), false);
  for (let i = 0; i < 30; i++) g.update(250);
  assert.equal(g.effects.jam, 0);

  const other = createField();
  for (let y = 0; y < ROWS; y++) fillRow(other, y, 1);
  g.applyItem('s', { swapField: other.join('') });
  assert.equal(g.alive, true);
  assert.equal(stackHeight(g.field), ROWS - 6);

  for (const code of ITEM_CODES) if (code !== 's') g.applyItem(code);
  assert.equal(g.field.length, ROWS * COLS);

  g.receiveGarbage(30);
  assert.equal(g.alive, false);
});
