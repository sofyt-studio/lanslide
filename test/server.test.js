import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { WebSocket } from 'ws';
import { Room } from '../server/room.js';
import { startServer } from '../server/index.js';
import { COUNTDOWN_MS, ROWS, COLS, MAX_PLAYERS } from '../shared/constants.js';
import { ITEMS } from '../shared/items.js';
import { WS_PATH } from '../shared/protocol.js';

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────

function fakeConn() {
  const conn = {
    msgs: [],
    closed: false,
    send(m) { conn.msgs.push(m); },
    close() { conn.closed = true; },
    of(t) { return conn.msgs.filter((m) => m.t === t); },
    last(t) { const a = conn.of(t); return a[a.length - 1]; },
    clear() { conn.msgs.length = 0; },
  };
  return conn;
}

function fakeBotFactory() {
  const bots = [];
  const factory = ({ level, send }) => {
    const bot = { level, send, received: [], destroyed: false };
    bot.receive = (m) => bot.received.push(m);
    bot.destroy = () => { bot.destroyed = true; };
    bots.push(bot);
    return bot;
  };
  factory.bots = bots;
  return factory;
}

const tick = () => new Promise((r) => setImmediate(r));

function makeRoom(opts = {}) {
  let t = 1000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const createBot = opts.createBot ?? fakeBotFactory();
  const room = new Room({ name: 'party', createBot, now: clock.now, ...opts });
  return { room, clock, createBot };
}

function addHumans(room, names) {
  return names.map((name) => {
    const conn = fakeConn();
    const player = room.join(conn, { t: 'join', name });
    return { conn, player };
  });
}

const field = (c = '.') => c.repeat(ROWS * COLS);
const fieldWith = (c) => '.'.repeat(ROWS * COLS - 1) + c;

function startRound(room, host, players) {
  room.handle(host.player, { t: 'start' });
  for (const p of players) p.conn.clear();
}

// ── membership ──────────────────────────────────────────────────────────────────────────────────

test('join: welcome then room, first human is host, slots, duplicate names', () => {
  const { room } = makeRoom();
  const [a, b, c] = addHumans(room, ['Ana', 'Ana', ' Bo ']);
  assert.deepEqual(a.conn.msgs[0], { t: 'welcome', id: a.player.id });
  assert.equal(a.conn.msgs[1].t, 'room');
  assert.equal(room.hostId, a.player.id);
  assert.deepEqual([a.player.slot, b.player.slot, c.player.slot], [1, 2, 3]);
  assert.equal(b.player.name, 'Ana2');
  assert.equal(c.player.name, 'Bo');
  assert.deepEqual(a.conn.last('sys'), { t: 'sys', key: 'joined', params: { name: 'Bo' } });
  const snap = c.conn.last('room').room;
  assert.equal(snap.state, 'lobby');
  assert.equal(snap.players.length, 3);
  assert.deepEqual(Object.keys(snap.players[0]).sort(), ['alive', 'bot', 'id', 'level', 'name', 'slot', 'wins']);
});

test('join: bad name is refused, 7th player gets full and is closed', () => {
  const { room } = makeRoom();
  const bad = fakeConn();
  assert.equal(room.join(bad, { name: '  <>  ' }), null);
  assert.deepEqual(bad.msgs, [{ t: 'error', key: 'badName' }]);
  assert.equal(room.join(fakeConn(), { name: 42 }), null);

  addHumans(room, ['1', '2', '3', '4', '5', '6']);
  const late = fakeConn();
  assert.equal(room.join(late, { name: 'seven' }), null);
  assert.deepEqual(late.msgs, [{ t: 'error', key: 'full' }]);
  assert.equal(late.closed, true);
  assert.equal(room.players.length, MAX_PLAYERS);
});

test('slots: the lowest free slot is reused', () => {
  const { room } = makeRoom();
  const [, b] = addHumans(room, ['a', 'b', 'c']);
  room.leave(b.player);
  const [d] = addHumans(room, ['d']);
  assert.equal(d.player.slot, 2);
  assert.deepEqual(room.players.map((p) => p.slot), [1, 2, 3]);
});

test('host migrates to the next human; last human leaving destroys the room and its bots', async () => {
  let emptied = 0;
  const { room, createBot } = makeRoom({ onEmpty: () => emptied++ });
  const [a, b] = addHumans(room, ['a', 'b']);
  room.handle(a.player, { t: 'addBot', level: 3 });
  room.leave(a.player);
  assert.equal(room.hostId, b.player.id);
  assert.deepEqual(b.conn.of('sys').slice(-2), [
    { t: 'sys', key: 'left', params: { name: 'a' } },
    { t: 'sys', key: 'host', params: { name: 'b' } },
  ]);
  assert.equal(b.conn.last('room').room.hostId, b.player.id);
  room.leave(b.player);
  assert.equal(emptied, 1);
  assert.equal(room.destroyed, true);
  assert.equal(createBot.bots[0].destroyed, true);
});

// ── host actions ────────────────────────────────────────────────────────────────────────────────

test('settings: host and lobby only, validated', () => {
  const { room } = makeRoom();
  const [a, b] = addHumans(room, ['a', 'b']);
  room.handle(b.player, { t: 'settings', patch: { startLevel: 5 } });
  assert.deepEqual(b.conn.last('error'), { t: 'error', key: 'notHost' });
  assert.equal(room.settings.startLevel, 1);

  room.handle(a.player, {
    t: 'settings',
    patch: { startLevel: 5, linesPerLevel: 3, itemEvery: 6, items: 'no', garbage: false, evil: 1 },
  });
  assert.deepEqual(room.settings, { startLevel: 5, linesPerLevel: 8, items: true, itemEvery: 6, garbage: false });
  assert.equal(b.conn.last('room').room.settings.startLevel, 5);
  room.handle(a.player, { t: 'settings', patch: { startLevel: 16 } });
  room.handle(a.player, { t: 'settings', patch: { startLevel: 2.5 } });
  room.handle(a.player, { t: 'settings', patch: null });
  assert.equal(room.settings.startLevel, 5);
});

test('start: host only, lobby only; start then room; fields and shields reset', () => {
  const { room } = makeRoom();
  const [a, b] = addHumans(room, ['a', 'b']);
  room.handle(b.player, { t: 'start' });
  assert.equal(room.state, 'lobby');
  a.player.wins = 2;
  a.player.field = fieldWith('T');
  a.player.shieldUntil = 1e12;
  a.conn.clear();
  room.handle(a.player, { t: 'start' });
  assert.equal(room.state, 'playing');
  const [s, r] = a.conn.msgs;
  assert.equal(s.t, 'start');
  assert.equal(s.startsIn, COUNTDOWN_MS);
  assert.ok(Number.isInteger(s.seed) && s.seed >= 0 && s.seed < 2 ** 32);
  assert.deepEqual(s.settings, room.settings);
  assert.equal(r.t, 'room');
  assert.equal(r.room.state, 'playing');
  assert.ok(r.room.players.every((p) => p.alive));
  assert.equal(a.player.wins, 2);
  assert.equal(a.player.field, null);
  assert.equal(a.player.shieldUntil, 0);

  room.handle(a.player, { t: 'start' });
  assert.deepEqual(a.conn.last('error'), { t: 'error', key: 'busy' });
});

test('addBot: host, lobby, level clamped, unique names, async in-order delivery, kick destroys', async () => {
  const { room, createBot } = makeRoom();
  const [a, b] = addHumans(room, ['a', 'b']);
  room.handle(b.player, { t: 'addBot', level: 2 });
  assert.equal(createBot.bots.length, 0);

  room.handle(a.player, { t: 'addBot', level: 99 });
  room.handle(a.player, { t: 'addBot', level: -3 });
  const [bot1, bot2] = createBot.bots;
  assert.equal(bot1.level, 5);
  assert.equal(bot2.level, 1);
  const botPlayers = room.players.filter((p) => p.bot);
  assert.equal(botPlayers.length, 2);
  assert.notEqual(botPlayers[0].name, botPlayers[1].name);
  assert.deepEqual(botPlayers.map((p) => p.slot), [3, 4]);

  // Nothing delivered synchronously; then welcome first, in order.
  assert.equal(bot1.received.length, 0);
  await tick();
  assert.deepEqual(bot1.received[0], { t: 'welcome', id: botPlayers[0].id });
  assert.equal(bot1.received[1].t, 'room');

  // The bot plays through its send().
  room.handle(a.player, { t: 'start' });
  bot1.send({ t: 'chat', text: 'beep' });
  assert.deepEqual(a.conn.last('chat'), { t: 'chat', id: botPlayers[0].id, name: botPlayers[0].name, text: 'beep' });
  bot1.send({ t: 'join', name: 'x' }); // ignored
  room.handle(a.player, { t: 'stop' });

  room.handle(a.player, { t: 'kick', id: botPlayers[0].id });
  assert.equal(bot1.destroyed, true);
  assert.equal(room.players.length, 3);
  const before = bot1.received.length;
  await tick();
  assert.equal(bot1.received.length, before);
});

test('addBot: full room and missing factory', () => {
  const { room } = makeRoom();
  const [a] = addHumans(room, ['1', '2', '3', '4', '5', '6']);
  room.handle(a.player, { t: 'addBot', level: 3 });
  assert.deepEqual(a.conn.last('error'), { t: 'error', key: 'full' });

  const noBots = new Room({ name: 'x', createBot: null });
  const h = fakeConn();
  const hp = noBots.join(h, { name: 'h' });
  noBots.handle(hp, { t: 'addBot', level: 3 });
  assert.deepEqual(h.last('error'), { t: 'error', key: 'busy' });
  assert.equal(noBots.players.length, 1);
});

test('a bot answering inside receive never re-enters mid-broadcast', async () => {
  let room;
  const order = [];
  const createBot = ({ send }) => ({
    receive(m) {
      order.push(m.t);
      if (m.t === 'start') send({ t: 'chat', text: 'go' });
    },
    destroy() {},
  });
  ({ room } = makeRoom({ createBot }));
  const [a] = addHumans(room, ['a']);
  room.handle(a.player, { t: 'addBot', level: 1 });
  a.conn.clear();
  room.handle(a.player, { t: 'start' });
  // Synchronously, the human saw start then room, and no chat in between.
  assert.deepEqual(a.conn.msgs.map((m) => m.t), ['start', 'room']);
  await tick();
  assert.deepEqual(a.conn.msgs.map((m) => m.t), ['start', 'room', 'chat']);
  assert.deepEqual(order.slice(-3), ['start', 'room', 'chat']);
});

test('kick a human closes them; non-host kick refused', () => {
  const { room } = makeRoom();
  const [a, b] = addHumans(room, ['a', 'b']);
  room.handle(b.player, { t: 'kick', id: a.player.id });
  assert.equal(room.players.length, 2);
  room.handle(a.player, { t: 'kick', id: b.player.id });
  assert.equal(b.conn.closed, true);
  assert.equal(room.players.length, 1);
});

// ── round play ──────────────────────────────────────────────────────────────────────────────────

test('field and piece are validated and relayed to the others only, during a round', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b']);
  const [a, b] = ps;
  room.handle(a.player, { t: 'field', f: fieldWith('T') });
  assert.equal(b.conn.of('field').length, 0); // lobby
  startRound(room, a, ps);

  room.handle(a.player, { t: 'field', f: fieldWith('T') });
  assert.deepEqual(b.conn.msgs, [{ t: 'field', id: a.player.id, f: fieldWith('T') }]);
  assert.equal(a.conn.of('field').length, 0);
  assert.equal(a.player.field, fieldWith('T'));

  for (const f of ['short', fieldWith('1'), fieldWith('#'), 7, null]) room.handle(a.player, { t: 'field', f });
  room.handle(a.player, { t: 'piece', p: ['T', 1, 4, 0] });
  room.handle(a.player, { t: 'piece', p: null });
  for (const p of [['Q', 0, 0, 0], ['T', 4, 0, 0], ['T', 0, 1.5, 0], ['T', 0, 0], 'T', undefined]) {
    room.handle(a.player, { t: 'piece', p });
  }
  assert.deepEqual(b.conn.msgs.slice(1), [
    { t: 'piece', id: a.player.id, p: ['T', 1, 4, 0] },
    { t: 'piece', id: a.player.id, p: null },
  ]);
});

test('garbage fan-out: 2/3/4 lines send 1/2/4 rows to every other living player, 1 line sends none', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b', 'c', 'd']);
  const [a, b, c, d] = ps;
  startRound(room, a, ps);
  room.handle(d.player, { t: 'dead' });
  for (const p of ps) p.conn.clear();

  for (const [n, sent] of [[1, 0], [2, 1], [3, 2], [4, 4]]) {
    room.handle(a.player, { t: 'lines', n });
    for (const p of ps) assert.deepEqual(p.conn.last('lines'), { t: 'lines', id: a.player.id, n, sent });
  }
  for (const p of [b, c]) {
    assert.deepEqual(p.conn.of('garbage'), [1, 2, 4].map((n) => ({ t: 'garbage', from: a.player.id, n })));
  }
  assert.equal(a.conn.of('garbage').length, 0);
  assert.equal(d.conn.of('garbage').length, 0); // dead

  for (const n of [0, 5, 2.5, '2']) room.handle(a.player, { t: 'lines', n });
  assert.equal(b.conn.of('lines').length, 4);
});

test('garbage setting off: lines broadcast with sent 0 and no garbage', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b']);
  room.handle(ps[0].player, { t: 'settings', patch: { garbage: false } });
  startRound(room, ps[0], ps);
  room.handle(ps[0].player, { t: 'lines', n: 4 });
  assert.equal(ps[1].conn.last('lines').sent, 0);
  assert.equal(ps[1].conn.of('garbage').length, 0);
});

test('shield blocks attack items and garbage, not boosts, and expires with the clock', () => {
  const { room, clock } = makeRoom();
  const ps = addHumans(room, ['a', 'b', 'c']);
  const [a, b, c] = ps;
  startRound(room, a, ps);

  room.handle(b.player, { t: 'item', code: 'h', target: b.player.id });
  assert.deepEqual(c.conn.last('item'), { t: 'item', from: b.player.id, target: b.player.id, code: 'h', blocked: false });
  assert.equal(b.player.shieldUntil, clock.now() + ITEMS.h.duration);

  room.handle(a.player, { t: 'item', code: 'r', target: b.player.id });
  for (const p of ps) assert.deepEqual(p.conn.last('item'), { t: 'item', from: a.player.id, target: b.player.id, code: 'r', blocked: true });

  room.handle(a.player, { t: 'item', code: 'c', target: b.player.id }); // boost lands
  assert.equal(b.conn.last('item').blocked, false);

  room.handle(b.player, { t: 'item', code: 'r', target: b.player.id }); // your own attack on yourself lands
  assert.equal(b.conn.last('item').blocked, false);

  room.handle(a.player, { t: 'lines', n: 4 });
  assert.equal(b.conn.of('garbage').length, 0);
  assert.equal(c.conn.of('garbage').length, 1);

  clock.advance(ITEMS.h.duration);
  room.handle(a.player, { t: 'item', code: 'r', target: b.player.id });
  assert.equal(b.conn.last('item').blocked, false);
  room.handle(a.player, { t: 'lines', n: 4 });
  assert.equal(b.conn.of('garbage').length, 1);
});

test('items: invalid code, dead sender, dead or unknown target are dropped silently', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b', 'c']);
  const [a, b, c] = ps;
  startRound(room, a, ps);
  room.handle(c.player, { t: 'dead' });
  for (const p of ps) p.conn.clear();
  room.handle(a.player, { t: 'item', code: 'z', target: b.player.id });
  room.handle(a.player, { t: 'item', code: 'rr', target: b.player.id });
  room.handle(a.player, { t: 'item', code: 'r', target: 'nobody' });
  room.handle(a.player, { t: 'item', code: 'r', target: c.player.id });
  room.handle(c.player, { t: 'item', code: 'r', target: a.player.id });
  room.handle(a.player, { t: 'item', code: '__proto__', target: b.player.id });
  for (const p of ps) assert.deepEqual(p.conn.msgs, []);
});

test('swap: each side gets the other field, onlookers get none, stored fields swap', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b', 'c']);
  const [a, b, c] = ps;
  startRound(room, a, ps);
  const fa = fieldWith('T');
  const fb = fieldWith('X');
  room.handle(a.player, { t: 'field', f: fa });
  room.handle(b.player, { t: 'field', f: fb });

  room.handle(a.player, { t: 'item', code: 's', target: b.player.id });
  const base = { t: 'item', from: a.player.id, target: b.player.id, code: 's', blocked: false };
  assert.deepEqual(b.conn.last('item'), { ...base, f: fa, g: 1 });
  assert.deepEqual(a.conn.last('item'), { ...base, f: fb, g: 1 });
  assert.deepEqual(c.conn.last('item'), base);
  assert.equal(a.player.field, fb);
  assert.equal(b.player.field, fa);

  // A side with no stored field yet swaps an empty field.
  room.handle(a.player, { t: 'item', code: 's', target: c.player.id });
  assert.equal(a.conn.last('item').f, field());
  assert.equal(c.conn.last('item').f, fb);

  // Swap on yourself: no field attached.
  room.handle(a.player, { t: 'item', code: 's', target: a.player.id });
  assert.equal('f' in a.conn.last('item'), false);
});

test('swap onto a shielded player is blocked and carries no field', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b']);
  const [a, b] = ps;
  startRound(room, a, ps);
  room.handle(b.player, { t: 'item', code: 'h', target: b.player.id });
  room.handle(a.player, { t: 'field', f: fieldWith('T') });
  room.handle(a.player, { t: 'item', code: 's', target: b.player.id });
  const m = b.conn.last('item');
  assert.equal(m.blocked, true);
  assert.equal('f' in m, false);
  assert.equal(a.player.field, fieldWith('T'));
});

test('deaths are placed, the survivor wins, over carries the ranking, then lobby', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b', 'c']);
  const [a, b, c] = ps;
  startRound(room, a, ps);
  room.handle(b.player, { t: 'dead' });
  assert.deepEqual(a.conn.last('dead'), { t: 'dead', id: b.player.id, place: 3 });
  room.handle(b.player, { t: 'dead' }); // twice is ignored
  assert.equal(a.conn.of('dead').length, 1);
  room.handle(b.player, { t: 'lines', n: 4 }); // dead players can't attack
  assert.equal(a.conn.of('lines').length, 0);

  room.handle(a.player, { t: 'dead' });
  const ts = c.conn.msgs.map((m) => m.t);
  assert.deepEqual(ts.slice(-3), ['dead', 'over', 'room']);
  assert.deepEqual(c.conn.of('dead')[1], { t: 'dead', id: a.player.id, place: 2 });
  assert.deepEqual(c.conn.last('over'), { t: 'over', winner: c.player.id, ranking: [c.player.id, a.player.id, b.player.id] });
  assert.equal(c.player.wins, 1);
  assert.equal(room.state, 'lobby');
  assert.equal(c.conn.last('room').room.state, 'lobby');
});

test('solo practice: the round ends when the lone player dies, and they are the winner', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['solo']);
  const [a] = ps;
  startRound(room, a, ps);
  room.handle(a.player, { t: 'lines', n: 2 });
  assert.equal(room.state, 'playing');
  room.handle(a.player, { t: 'dead' });
  assert.deepEqual(a.conn.msgs.map((m) => m.t), ['lines', 'dead', 'over', 'room']);
  assert.deepEqual(a.conn.of('dead')[0].place, 1);
  assert.deepEqual(a.conn.last('over'), { t: 'over', winner: a.player.id, ranking: [a.player.id] });
  assert.equal(room.state, 'lobby');
});

test('disconnect mid-round counts as a death, then removal, and can end the round', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b']);
  const [a, b] = ps;
  startRound(room, a, ps);
  room.leave(a.player);
  const ts = b.conn.msgs.map((m) => m.t);
  assert.deepEqual(ts, ['dead', 'sys', 'sys', 'over', 'room']);
  assert.deepEqual(b.conn.msgs[0], { t: 'dead', id: a.player.id, place: 2 });
  assert.deepEqual(b.conn.last('over'), { t: 'over', winner: b.player.id, ranking: [b.player.id] });
  assert.equal(room.hostId, b.player.id);
  assert.equal(room.state, 'lobby');
});

test('joining mid-round: the newcomer watches and gets the living fields at once', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b']);
  const [a, b] = ps;
  startRound(room, a, ps);
  room.handle(a.player, { t: 'field', f: fieldWith('T') });
  const [late] = addHumans(room, ['late']);
  assert.equal(late.player.alive, false);
  assert.deepEqual(late.conn.of('field'), [{ t: 'field', id: a.player.id, f: fieldWith('T') }]);
  room.handle(late.player, { t: 'lines', n: 4 });
  room.handle(late.player, { t: 'dead' });
  assert.equal(a.conn.of('lines').length, 0);
  assert.equal(a.conn.of('dead').length, 0);
  // The round still ends on the original players.
  room.handle(b.player, { t: 'dead' });
  assert.equal(a.conn.last('over').winner, a.player.id);
  assert.deepEqual(a.conn.last('over').ranking, [a.player.id, b.player.id]);
});

test('stop: host only, ends with no winner', () => {
  const { room } = makeRoom();
  const ps = addHumans(room, ['a', 'b']);
  const [a, b] = ps;
  startRound(room, a, ps);
  room.handle(b.player, { t: 'stop' });
  assert.equal(room.state, 'playing');
  room.handle(a.player, { t: 'stop' });
  assert.deepEqual(b.conn.msgs, [
    { t: 'error', key: 'notHost' },
    { t: 'sys', key: 'stopped', params: { name: 'a' } },
    { t: 'over', winner: null, ranking: [] },
    { t: 'room', room: room.snapshot() },
  ]);
  assert.equal(room.state, 'lobby');
  assert.equal(a.player.wins + b.player.wins, 0);
});

test('chat is cleaned and broadcast; garbage messages are ignored without throwing', () => {
  const { room } = makeRoom();
  const [a, b] = addHumans(room, ['a', 'b']);
  room.handle(a.player, { t: 'chat', text: '  hola\u0007 ' + 'x'.repeat(500) });
  const m = b.conn.last('chat');
  assert.equal(m.id, a.player.id);
  assert.ok(m.text.startsWith('hola'));
  assert.equal(m.text.length, 200);
  b.conn.clear();
  for (const msg of [null, 7, 'x', [], {}, { t: 5 }, { t: 'nope' }, { t: 'chat' }, { t: 'chat', text: '   ' },
    { t: 'constructor' }, { t: '__proto__' }, { t: 'kick' }, { t: 'kick', id: {} }, { t: 'settings' }, { t: 'item' }]) {
    room.handle(a.player, msg);
  }
  assert.deepEqual(b.conn.msgs, []);
  room.handle({ id: 'ghost' }, { t: 'start' }); // not a member
  assert.equal(room.state, 'lobby');
});

// ── end to end ──────────────────────────────────────────────────────────────────────────────────

test('end to end: HTTP static, /api/info and a WebSocket round trip', async (t) => {
  const srv = await startServer({ port: 0, host: '127.0.0.1', createBot: null });
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.port}`;

  if (existsSync(new URL('../client/index.html', import.meta.url))) {
    const res = await fetch(base + '/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
  }
  const js = await fetch(base + '/shared/constants.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /^text\/javascript/);
  assert.equal(js.headers.get('cache-control'), 'no-cache');
  assert.match(await js.text(), /export const COLS/);

  for (const p of ['/shared/../package.json', '/%2e%2e/package.json', '/shared/%2e%2e/server/index.js', '/nope.js']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 404, p);
    await r.text();
  }

  const info = await (await fetch(base + '/api/info')).json();
  assert.equal(info.port, srv.port);
  assert.ok(Array.isArray(info.urls));
  for (const u of info.urls) assert.match(u, new RegExp(`^http://\\d+\\.\\d+\\.\\d+\\.\\d+:${srv.port}$`));

  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}${WS_PATH}`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    inbox.push(JSON.parse(d.toString()));
    waiters.splice(0).forEach((w) => w());
  });
  const waitFor = async (pred) => {
    for (;;) {
      const m = inbox.find(pred);
      if (m) return m;
      await new Promise((r) => waiters.push(r));
    }
  };
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  ws.send('not json {');
  ws.send(JSON.stringify([1, 2]));
  ws.send(JSON.stringify({ t: 'start' })); // before join: ignored
  ws.send(JSON.stringify({ t: 'join', name: 'Tester', room: 'E2E Room!' }));
  const welcome = await waitFor((m) => m.t === 'welcome');
  const roomMsg = await waitFor((m) => m.t === 'room');
  assert.equal(roomMsg.room.name, 'e2eroom');
  assert.equal(roomMsg.room.hostId, welcome.id);
  ws.send(JSON.stringify({ t: 'addBot', level: 3 }));
  assert.deepEqual(await waitFor((m) => m.t === 'error'), { t: 'error', key: 'busy' });
  ws.send(JSON.stringify({ t: 'start' }));
  const start = await waitFor((m) => m.t === 'start');
  assert.equal(start.startsIn, COUNTDOWN_MS);
  ws.send(JSON.stringify({ t: 'dead' }));
  const over = await waitFor((m) => m.t === 'over');
  assert.equal(over.winner, welcome.id);

  await new Promise((r) => { ws.once('close', r); ws.close(); });
  for (let i = 0; i < 50 && srv.rooms.size; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(srv.rooms.size, 0);
});

// ── landslide ───────────────────────────────────────────────────────────────────────────────────

test('landslide: late in a round rubble rises for every living player, shielded or not, then stops', async (t) => {
  const { PRESSURE_AFTER_MS, PRESSURE_EVERY_MS } = await import('../shared/constants.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { room } = makeRoom();
  const [a, b, c] = addHumans(room, ['Ana', 'Beto', 'Caro']);
  room.handle(a.player, { t: 'start' });
  room.handle(b.player, { t: 'item', code: 'h', target: b.player.id });
  room.handle(c.player, { t: 'dead' });
  for (const p of [a, b, c]) p.conn.clear();

  t.mock.timers.tick(COUNTDOWN_MS + PRESSURE_AFTER_MS - 1);
  assert.equal(a.conn.of('garbage').length, 0);
  t.mock.timers.tick(1);
  assert.equal(a.conn.of('sys').filter((m) => m.key === 'pressure').length, 1);
  assert.deepEqual(a.conn.of('garbage'), [{ t: 'garbage', from: null, n: 1 }]);
  assert.equal(b.conn.of('garbage').length, 1, 'a shield does not stop the landslide');
  assert.equal(c.conn.of('garbage').length, 0, 'the dead get nothing');

  t.mock.timers.tick(PRESSURE_EVERY_MS);
  assert.equal(a.conn.of('garbage').length, 2);

  room.handle(b.player, { t: 'dead' }); // round over
  a.conn.clear();
  t.mock.timers.tick(PRESSURE_EVERY_MS * 10);
  assert.equal(a.conn.of('garbage').length, 0);
});

test('landslide: solo practice is left alone', async (t) => {
  const { PRESSURE_AFTER_MS, PRESSURE_EVERY_MS } = await import('../shared/constants.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { room } = makeRoom();
  const [a] = addHumans(room, ['Ana']);
  room.handle(a.player, { t: 'start' });
  a.conn.clear();
  t.mock.timers.tick(COUNTDOWN_MS + PRESSURE_AFTER_MS + PRESSURE_EVERY_MS * 5);
  assert.equal(a.conn.of('garbage').length, 0);
});

// ── messages still in flight ────────────────────────────────────────────────────────────────────

test("a 'dead' from the previous round does not knock the player out of the next one", () => {
  const { room } = makeRoom();
  const [a, b, c] = addHumans(room, ['Ana', 'Beto', 'Caro']);
  room.handle(a.player, { t: 'start' });
  const first = a.conn.last('start').round;
  room.handle(a.player, { t: 'stop' });
  room.handle(a.player, { t: 'start' });
  const second = a.conn.last('start').round;
  assert.notEqual(first, second);

  room.handle(b.player, { t: 'dead', r: first }); // was in flight when the round was stopped
  assert.equal(b.player.alive, true);
  room.handle(b.player, { t: 'dead', r: second });
  assert.equal(b.player.alive, false);
  assert.equal(c.player.alive, true);
});

test('a field sent before a swap landed cannot overwrite the swapped field', () => {
  const { room } = makeRoom();
  const [a, b] = addHumans(room, ['Ana', 'Beto']);
  room.handle(a.player, { t: 'start' });
  const r = a.conn.last('start').round;
  room.handle(a.player, { t: 'field', f: fieldWith('I'), r, g: 0 });
  room.handle(b.player, { t: 'field', f: fieldWith('O'), r, g: 0 });
  room.handle(a.player, { t: 'item', code: 's', target: b.player.id, r });
  const toB = b.conn.last('item');
  assert.equal(toB.f, fieldWith('I'));
  assert.equal(toB.g, 1);

  room.handle(b.player, { t: 'field', f: fieldWith('T'), r, g: 0 }); // stale: pre-swap generation
  assert.equal(b.player.field, fieldWith('I'));
  room.handle(b.player, { t: 'field', f: fieldWith('Z'), r, g: 1 });
  assert.equal(b.player.field, fieldWith('Z'));
});

test('destroying a room mid-round stops the landslide timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { room } = makeRoom();
  const [a, b] = addHumans(room, ['Ana', 'Beto']);
  room.handle(a.player, { t: 'start' });
  room.destroy();
  assert.equal(room.pressureTimer, null);
});
