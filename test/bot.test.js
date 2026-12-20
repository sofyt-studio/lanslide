import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLS, ROWS, GARBAGE } from '../shared/constants.js';
import { SHAPES } from '../shared/pieces.js';
import { Game } from '../shared/game.js';
import { collides, createField, serializeField, clearFullLines, placePiece } from '../shared/field.js';
import { choosePlacement, listPlacements, fieldStats, BotBrain, createBot, LEVELS } from '../server/bot.js';

const set = (f, x, y, c = GARBAGE) => { f[y * COLS + x] = c; };

// A field string with `height` rows of garbage and one hole per row at column `hole`.
function stackString(height, hole = 0) {
  const f = createField();
  for (let y = ROWS - height; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (x !== hole) set(f, x, y);
  return serializeField(f);
}

function newGame(seed = 7, items = true) {
  return new Game({ seed, salt: 1, settings: { garbage: false, items } });
}

// Plays the server's part for a solo bot: items aimed at itself come straight back.
function soloBrain(level, { seed = 3, game = newGame() } = {}) {
  const sent = [];
  const brain = new BotBrain({
    game, level, seed, myId: 'me',
    send: (m) => {
      sent.push(m);
      if (m.target === 'me') game.applyItem(m.code, { from: 'me' });
    },
  });
  game.start();
  return { game, brain, sent };
}

function run(brain, ms, dt = 5) {
  for (let t = 0; t < ms; t += dt) brain.tick(dt);
}

// ---- placement ----

test('an I piece goes into a one-column well and clears four rows', () => {
  const f = createField();
  for (let y = ROWS - 4; y < ROWS; y++) for (let x = 0; x < COLS - 1; x++) set(f, x, y, 'T');
  const p = choosePlacement(f, 'I', []);
  placePiece(f, 'I', p.rot, p.x, p.y);
  assert.equal(clearFullLines(f).rows.length, 4);
});

test('with a flat fit available it makes no hole', () => {
  const f = createField();
  for (let x = 2; x < COLS; x++) set(f, x, ROWS - 1, 'T'); // bottom row, a two-wide gap at the left
  const p = choosePlacement(f, 'O', ['T']);
  assert.equal(p.x, -1); // box x = -1 puts the O's cells in columns 0-1
  placePiece(f, 'O', p.rot, p.x, p.y);
  assert.equal(fieldStats(f).holes, 0);
});

test('only reachable placements are listed: a covered gap is not offered', () => {
  const f = createField();
  // a ceiling over a gap at the bottom-left: nothing can slide in under it
  for (let x = 0; x < 6; x++) set(f, x, ROWS - 4, 'T');
  const piece = { type: 'O', rot: 0, x: 4, y: 0 };
  for (const p of listPlacements(f, piece)) {
    const cells = SHAPES.O[p.rot].map(([cx, cy]) => [p.x + cx, p.y + cy]);
    assert.ok(cells.every(([cx, cy]) => cx >= 6 || cy < ROWS - 4), `landed under the ceiling at ${p.x},${p.y}`);
  }
});

test('jammed rotation: only the current rotation is considered', () => {
  const f = createField();
  const piece = { type: 'T', rot: 0, x: 4, y: 0 };
  const list = listPlacements(f, piece, { jammed: true });
  assert.ok(list.length > 0);
  assert.ok(list.every((p) => p.rot === 0));
});

// ---- endurance ----

test('solo endurance by level (10 simulated minutes, garbage off)', () => {
  const results = {};
  for (const level of [1, 5]) {
    const { game, brain } = soloBrain(level);
    run(brain, 600000);
    results[level] = { alive: game.alive, lines: game.lines, pieces: game.pieces, gameLevel: game.level };
    console.log(`bot level ${level}:`, JSON.stringify(results[level]));
  }
  assert.ok(results[5].alive, 'level 5 survives');
  assert.ok(results[5].lines > 150, `level 5 cleared ${results[5].lines}`);
  assert.ok(results[1].lines > 0);
  assert.ok(results[1].pieces < results[5].pieces / 3, 'level 1 is much slower');
});

test('levels are ordered by strength', () => {
  const lines = [];
  for (const level of [1, 2, 3, 4, 5]) {
    const { game, brain } = soloBrain(level);
    run(brain, 240000, 10);
    lines.push(game.lines);
  }
  console.log('lines in 4 simulated minutes, levels 1..5:', lines.join(', '));
  for (let i = 1; i < lines.length; i++) assert.ok(lines[i] > lines[i - 1], `level ${i + 1} beats level ${i}`);
  assert.ok(Object.keys(LEVELS).length === 5);
});

// ---- re-planning ----

test('keeps playing legally through garbage, jam and swap injected mid-piece', () => {
  const { game, brain } = soloBrain(5);
  const legal = () => {
    assert.ok(!game.active || !collides(game.field, game.active.type, game.active.rot, game.active.x, game.active.y));
  };
  const spin = (ms) => { for (let t = 0; t < ms; t += 5) { brain.tick(5); legal(); } };

  spin(1500);
  let before = game.pieces;
  // right after a piece appears and the bot has started moving it
  const waitForPiece = () => { const a = game.active; while (game.active === a && game.alive) { brain.tick(5); } };
  waitForPiece(); spin(60);
  game.receiveGarbage(3, 'x');
  legal();
  spin(2000);
  assert.ok(game.pieces > before, 'still placing pieces after garbage');

  before = game.pieces;
  waitForPiece(); spin(60);
  game.applyItem('k', { from: 'x' });
  assert.ok(game.effects.jam > 0);
  spin(3000); // jam lasts 6 s; part of it is spent jammed
  assert.ok(game.pieces > before, 'still placing pieces while jammed');

  before = game.pieces;
  waitForPiece(); spin(60);
  const mess = createField();
  for (let y = ROWS - 8; y < ROWS; y++) for (let x = 0; x < COLS; x += 2) set(mess, x, y, 'Z');
  game.applyItem('s', { from: 'x', swapField: serializeField(mess) });
  legal();
  spin(2000);
  assert.ok(game.pieces > before, 'still placing pieces after a swap');
  assert.ok(game.alive);
});

test('a failed rotation does not wedge the plan (jam arrives between plan and key press)', () => {
  const { game, brain } = soloBrain(5);
  // let it plan, then jam it before the next press
  while (!brain.plan) brain.tick(5);
  game.effects.jam = 4000;
  const before = game.pieces;
  run(brain, 3000);
  assert.ok(game.pieces > before + 2);
});

// ---- items ----

function itemSetup(level = 5) {
  const { game, brain, sent } = soloBrain(level, { game: newGame(7, false) }); // no item blocks of its own
  brain.setRoster([
    { id: 'a', alive: true }, { id: 'b', alive: true }, { id: 'dead', alive: false }, { id: 'me', alive: true },
  ]);
  brain.lockRoster();
  brain.receiveField('a', stackString(6));
  brain.receiveField('b', stackString(15));
  brain.receiveField('dead', stackString(21));
  return { game, brain, sent };
}

test('an attack goes to the tallest living rival, never a dead one', () => {
  for (const code of ['r', 't', 'm', 'f', 'u', 'k']) {
    const { game, brain, sent } = itemSetup();
    game.inventory = [code];
    run(brain, 1000);
    const used = sent.filter((m) => m.t === 'item');
    assert.equal(used.length, 1, `item ${code} used once`);
    assert.deepEqual([used[0].code, used[0].target], [code, 'b']);
  }
});

test('markDead and shields redirect attacks', () => {
  let { game, brain, sent } = itemSetup();
  brain.markDead('b');
  game.inventory = ['r'];
  run(brain, 1000);
  assert.equal(sent.find((m) => m.t === 'item').target, 'a');

  ({ game, brain, sent } = itemSetup());
  brain.noteItem({ t: 'item', from: 'b', target: 'b', code: 'h', blocked: false });
  game.inventory = ['r'];
  run(brain, 1000);
  assert.equal(sent.find((m) => m.t === 'item').target, 'a', 'b is shielded');
  run(brain, 13000); // the shield runs out
  const before = sent.length;
  for (let i = 0; i < 12; i++) {
    game.inventory = ['r'];
    run(brain, 1000);
  }
  // attacks mostly go to the tallest rival, but not always (bots spread their fire a little)
  const targets = sent.slice(before).filter((m) => m.t === 'item').map((m) => m.target);
  assert.ok(targets.includes('b'), `b is a target again: ${targets}`);
});

test('spectators who were not in the room at the start are never targeted', () => {
  const { game, brain, sent } = itemSetup();
  brain.setRoster([{ id: 'late', alive: true, slot: 6 }]);
  brain.receiveField('late', stackString(21));
  game.inventory = ['r'];
  run(brain, 1000);
  assert.equal(sent.find((m) => m.t === 'item').target, 'b');
});

test('boosts go on itself when they help', () => {
  const { game, brain, sent } = itemSetup();
  for (let y = ROWS - 8; y < ROWS; y++) for (let x = 0; x < COLS - 1; x++) set(game.field, x, y, 'T');
  game.inventory = ['c'];
  run(brain, 500);
  const m = sent.find((s) => s.t === 'item');
  assert.deepEqual([m.code, m.target], ['c', 'me']);

  const calm = itemSetup(5);
  calm.game.inventory = ['h'];
  run(calm.brain, 500);
  assert.equal(calm.sent.find((s) => s.t === 'item').target, 'me', 'level 5 shields right away');
});

test('swap only when its own stack is clearly taller, and never on itself', () => {
  let { game, brain, sent } = itemSetup();
  game.inventory = ['s'];
  run(brain, 5000); // its own field is nearly empty: no swap, thrown away
  assert.equal(sent.filter((m) => m.t === 'item').length, 0);
  assert.equal(game.inventory.length, 0);

  ({ game, brain, sent } = itemSetup());
  for (let y = ROWS - 14; y < ROWS; y++) for (let x = 0; x < COLS - 1; x++) set(game.field, x, y, 'T');
  game.inventory = ['s'];
  run(brain, 300);
  const m = sent.find((s) => s.t === 'item');
  assert.deepEqual([m.code, m.target], ['s', 'a'], 'swaps with the shortest rival');
});

test('a useless head item is discarded after a few seconds and does not block the next one', () => {
  const { game, brain, sent } = itemSetup();
  game.inventory = ['d', 'r']; // drill on an empty field is pointless
  run(brain, 1000);
  assert.equal(game.inventory[0], 'd', 'still waiting');
  run(brain, LEVELS[5].discardMs + 1500);
  assert.equal(game.inventory.length, 0);
  const used = sent.filter((m) => m.t === 'item');
  assert.deepEqual(used.map((m) => m.code), ['r']);
});

test('no items are used while dead', () => {
  const { game, brain, sent } = itemSetup();
  game.inventory = ['r'];
  game._die();
  run(brain, 2000);
  assert.equal(sent.length, 0);
});

// ---- the shell ----

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('createBot: plays after start, stops for good after destroy', async () => {
  const sent = [];
  const bot = createBot({ level: 5, send: (m) => sent.push(m) });
  const players = [
    { id: 'h', slot: 1, name: 'H', bot: false, level: 0, alive: true, wins: 0 },
    { id: 'me', slot: 2, name: 'Bot', bot: true, level: 5, alive: true, wins: 0 },
  ];
  bot.receive({ t: 'welcome', id: 'me' });
  bot.receive({ t: 'room', room: { name: 'party', state: 'lobby', hostId: 'h', settings: {}, players } });
  bot.receive({ t: 'room', room: { name: 'party', state: 'playing', hostId: 'h', settings: {}, players } });
  bot.receive({ t: 'start', seed: 42, settings: { garbage: false }, startsIn: 30 });
  bot.receive({ t: 'field', id: 'h', f: stackString(5) });
  await wait(700);
  assert.ok(sent.some((m) => m.t === 'piece'), 'sent piece updates');
  assert.ok(sent.some((m) => m.t === 'field'), 'sent field updates');
  assert.ok(!sent.some((m) => m.t === 'join'), 'never joins');

  // a second start replaces the first game cleanly
  bot.receive({ t: 'start', seed: 43, settings: {}, startsIn: 20 });
  bot.receive({ t: 'garbage', from: 'h', n: 2 });
  await wait(300);

  bot.receive({ t: 'over', winner: 'h', ranking: ['h', 'me'] });
  const afterOver = sent.length;
  await wait(150);
  assert.equal(sent.length, afterOver, 'quiet after over');

  bot.receive({ t: 'start', seed: 44, settings: {}, startsIn: 10 });
  await wait(200);
  assert.ok(sent.length > afterOver, 'plays again');
  bot.destroy();
  const afterDestroy = sent.length;
  await wait(200);
  assert.equal(sent.length, afterDestroy, 'nothing after destroy');
  bot.receive({ t: 'start', seed: 45, settings: {}, startsIn: 0 }); // ignored
  await wait(100);
  assert.equal(sent.length, afterDestroy);
});

test('createBot: a throwing transport does not escape', async () => {
  const bot = createBot({ level: 5, send: () => { throw new Error('boom'); } });
  bot.receive({ t: 'welcome', id: 'me' });
  bot.receive({ t: 'start', seed: 1, settings: {}, startsIn: 0 });
  bot.receive({ t: 'garbage' });
  bot.receive(null);
  await wait(150);
  bot.destroy();
});
