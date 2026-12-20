// The LANslide AI player.
//
//   choosePlacement / listPlacements / evaluate   pure search, no clock, no Game needed
//   BotBrain                                      plays one Game through its public inputs; tick(dt) is the only clock
//   createBot                                     thin shell: messages in, one setInterval, messages out
//
// The brain only ever uses what a human has: move/rotate/softDrop/hardDrop/takeItem, and the fields
// the server tells it about. It never touches game.field of anybody else.
import { COLS, ROWS, EMPTY } from '../shared/constants.js';
import { SHAPES, KICKS, spawnPosition } from '../shared/pieces.js';
import {
  collides, dropY, placePiece, clearFullLines, columnHeights, parseField, isItemCell,
} from '../shared/field.js';
import { ITEMS } from '../shared/items.js';
import { makeRng } from '../shared/rng.js';
import { Game } from '../shared/game.js';
import { wireGame, routeToGame } from '../shared/netglue.js';

// ---- levels ------------------------------------------------------------------------------------

export const LEVELS = {
  //     ms between actions, ms of thinking when a piece appears, chance of a worse pick,
  //     lookahead, soft-drop only (and ms between soft-drop steps),
  //     item: ms before a head item is used, ms before an unusable one is thrown away
  1: { actionMs: 420, thinkMs: 700, mistake: 0.25, lookahead: false, softMs: 120, itemMs: 2500, discardMs: 9000 },
  2: { actionMs: 260, thinkMs: 450, mistake: 0.12, lookahead: false, softMs: 75, itemMs: 1500, discardMs: 7000 },
  3: { actionMs: 160, thinkMs: 250, mistake: 0.05, lookahead: false, softMs: 0, itemMs: 800, discardMs: 5000 },
  4: { actionMs: 90, thinkMs: 120, mistake: 0.01, lookahead: true, softMs: 0, itemMs: 300, discardMs: 4000 },
  5: { actionMs: 45, thinkMs: 40, mistake: 0, lookahead: true, softMs: 0, itemMs: 60, discardMs: 3000 },
};

// ---- evaluation --------------------------------------------------------------------------------

const W = {
  height: -0.51, // sum of column heights
  holes: -1.0,
  above: -0.12, // blocks sitting on top of a hole (they are what makes a hole expensive)
  bump: -0.18,
  well: -0.12, // columns two or more deeper than both neighbours
  tall: -0.35, // per row above TALL_FROM in the tallest column, squared growth
  lines: [0, 0.8, 1.9, 3.4, 5.5],
  item: 0.7, // per item block collected by a clear
};
const TALL_FROM = 11;

// Score of a field after a piece landed. Higher is better.
export function evaluate(field, lines = 0, itemsTaken = 0) {
  let agg = 0, holes = 0, above = 0, bump = 0, well = 0, max = 0;
  let prev = -1;
  const hs = new Array(COLS);
  for (let x = 0; x < COLS; x++) {
    let top = ROWS;
    let topHole = -1; // y of the highest hole in this column
    for (let y = 0; y < ROWS; y++) {
      const filled = field[y * COLS + x] !== EMPTY;
      if (top === ROWS) {
        if (filled) top = y;
      } else if (!filled) {
        holes++;
        if (topHole < 0) topHole = y;
      }
    }
    if (topHole >= 0) above += topHole - top;
    const h = ROWS - top;
    hs[x] = h;
    agg += h;
    if (h > max) max = h;
    if (prev >= 0) bump += Math.abs(h - prev);
    prev = h;
  }
  for (let x = 0; x < COLS; x++) {
    const l = x === 0 ? ROWS : hs[x - 1];
    const r = x === COLS - 1 ? ROWS : hs[x + 1];
    const d = Math.min(l, r) - hs[x];
    if (d >= 2) well += d;
  }
  const over = Math.max(0, max - TALL_FROM);
  return W.height * agg + W.holes * holes + W.above * above + W.bump * bump + W.well * well
    + W.tall * over * over + W.lines[lines] + W.item * itemsTaken;
}

// Field after the piece lands and full rows go. Does not touch `field`.
function land(field, type, rot, x, y) {
  const f = field.slice();
  placePiece(f, type, rot, x, y);
  const { rows, items } = clearFullLines(f);
  return { field: f, lines: rows.length, items: items.length };
}

// ---- placements --------------------------------------------------------------------------------

// Everything a human could reach from where the piece is now: turn it (clockwise once, twice, or
// counter-clockwise once, kicks included), slide it along its row, drop it. `piece` = {type, rot, x, y}.
// Returns [{ rot, x, y, rotDir }] — rot/x are the targets, y the landing row, rotDir the first turn.
export function listPlacements(field, piece, { jammed = false } = {}) {
  const { type } = piece;
  const starts = [{ rot: piece.rot, x: piece.x, y: piece.y, dir: 0 }];
  if (!jammed && type !== 'O') {
    for (const seq of [[1], [1, 1], [-1]]) {
      let s = { rot: piece.rot, x: piece.x, y: piece.y };
      for (const dir of seq) {
        s = turned(field, type, s, dir);
        if (!s) break;
      }
      if (s) starts.push({ ...s, dir: seq[0] });
    }
  }
  const out = [];
  const seen = new Set();
  for (const s of starts) {
    if (collides(field, type, s.rot, s.x, s.y)) continue;
    let lo = s.x;
    while (!collides(field, type, s.rot, lo - 1, s.y)) lo--;
    let hi = s.x;
    while (!collides(field, type, s.rot, hi + 1, s.y)) hi++;
    for (let x = lo; x <= hi; x++) {
      const y = dropY(field, type, s.rot, x, s.y);
      const key = SHAPES[type][s.rot].map(([cx, cy]) => `${x + cx},${y + cy}`).sort().join(' ');
      if (seen.has(key)) continue; // e.g. an S turned twice lands exactly like an S that was not turned
      seen.add(key);
      out.push({ rot: s.rot, x, y, rotDir: s.dir });
    }
  }
  return out;
}

// Same rule as Game.rotate.
function turned(field, type, s, dir) {
  const rot = (s.rot + dir + 4) % 4;
  for (const [kx, ky] of KICKS) {
    if (!collides(field, type, rot, s.x + kx, s.y + ky)) return { rot, x: s.x + kx, y: s.y + ky };
  }
  return null;
}

const LOOK_TOP = 5; // how many first placements get a second-piece search

// Picks where to put `type`. Without `piece` it assumes a fresh piece at the spawn point.
//   nextTypes   upcoming piece types (only next[0] is used, and only with opts.lookahead)
//   opts        { piece, jammed, lookahead, mistake, rng, weights }
// Returns { rot, x, y, rotDir, score } or null if the piece has nowhere to go.
export function choosePlacement(field, type, nextTypes = [], opts = {}) {
  const piece = opts.piece || { type, rot: 0, ...spawnPosition(type) };
  const list = listPlacements(field, piece, { jammed: opts.jammed });
  if (!list.length) return null;
  const nextType = opts.lookahead ? nextTypes[0] : null;

  for (const p of list) {
    const r = land(field, type, p.rot, p.x, p.y);
    p.after = r.field;
    p.score = evaluate(r.field, r.lines, r.items)
      - 0.002 * (Math.abs(p.x - piece.x) + (p.rotDir ? 1 : 0)); // fewer key presses on a tie
  }
  list.sort((a, b) => b.score - a.score);

  if (nextType) {
    const spawn = { type: nextType, rot: 0, ...spawnPosition(nextType) };
    // only the front-runners get the second look; scores of the two kinds are not comparable,
    // so they are re-sorted among themselves and stay ahead of the rest
    const top = list.splice(0, LOOK_TOP);
    for (const p of top) {
      let best = -Infinity;
      for (const q of listPlacements(p.after, spawn)) {
        const r = land(p.after, nextType, q.rot, q.x, q.y);
        const s = evaluate(r.field, r.lines, r.items);
        if (s > best) best = s;
      }
      // no room for the next piece at all: as bad as it gets
      p.score += best === -Infinity ? -1000 : best;
    }
    top.sort((a, b) => b.score - a.score);
    list.unshift(...top);
  }

  let pick = list[0];
  if (opts.mistake && opts.rng && list.length > 1 && opts.rng() < opts.mistake) {
    pick = list[1 + opts.rng.int(Math.min(4, list.length - 1))];
  }
  return { rot: pick.rot, x: pick.x, y: pick.y, rotDir: pick.rotDir, score: pick.score };
}

// ---- field facts used by the item logic --------------------------------------------------------

export function fieldStats(field) {
  const heights = columnHeights(field);
  let holes = 0;
  for (let x = 0; x < COLS; x++) {
    let seen = false;
    for (let y = 0; y < ROWS; y++) {
      const filled = field[y * COLS + x] !== EMPTY;
      if (filled) seen = true;
      else if (seen) holes++;
    }
  }
  return { heights, holes, max: Math.max(...heights) };
}

// ---- the brain ---------------------------------------------------------------------------------

const DANGER = 13; // stack height at which it starts to panic
const MAX_ACTIONS_PER_TICK = 6;

export class BotBrain {
  // game must already be wired to the network by the caller; send takes protocol messages.
  constructor({ game, level = 3, send = () => {}, myId = null, rng, seed = 1 }) {
    this.game = game;
    this.level = Math.min(5, Math.max(1, Math.round(level)));
    this.cfg = LEVELS[this.level];
    this.send = send;
    this.myId = myId;
    this.rng = rng || makeRng(seed);
    this.clock = 0; // ms of simulated play
    this.rivals = new Map(); // id -> { alive, field, height, shieldUntil }
    this.rosterLocked = false;

    this.cur = null; // the piece object we are working on
    this.plan = null;
    this.rotLocked = false; // a rotation failed for this piece: stop trying
    this.wait = 0;
    this.headSince = null; // when the item now at the head of the queue got there
    this.headDelay = 0;
  }

  // ---- what the server tells us ----

  // players = room.players. Once locked (at round start) strangers are ignored: they are spectators.
  setRoster(players) {
    for (const p of players || []) {
      if (p.id === this.myId) continue;
      let r = this.rivals.get(p.id);
      if (!r) {
        if (this.rosterLocked) continue;
        r = { alive: true, field: null, height: 0, shieldUntil: 0 };
        this.rivals.set(p.id, r);
      }
      r.alive = p.alive !== false;
    }
  }

  lockRoster() {
    this.rosterLocked = true;
  }

  receiveField(id, str) {
    const r = this.rivals.get(id);
    const f = parseField(str);
    if (!r || !f) return;
    r.field = str;
    r.height = fieldStats(f).max;
  }

  markDead(id) {
    const r = this.rivals.get(id);
    if (r) r.alive = false;
  }

  // Every item broadcast: all we need is who just got a shield.
  noteItem(msg) {
    if (msg.code !== 'h' || msg.blocked) return;
    const r = this.rivals.get(msg.target);
    if (r) r.shieldUntil = this.clock + ITEMS.h.duration;
  }

  // ---- the clock ----

  tick(dt) {
    const g = this.game;
    this.clock += dt;
    g.update(dt);
    if (!g.alive || !g.running) return;
    this._trackPiece();
    this._runItems();
    this._runPiece(dt);
  }

  _jitter(ms, spread = 0.25) {
    return ms * (1 - spread + 2 * spread * this.rng());
  }

  _trackPiece() {
    const a = this.game.active;
    if (a === this.cur) return;
    this.cur = a;
    this.plan = null;
    this.rotLocked = false;
    const think = this._jitter(this.cfg.thinkMs, 0.3);
    this.wait = a ? (this.game.effects.fog > 0 ? think * 2.5 + 300 : think) : 0;
    this.fresh = true; // do not count this tick's dt against the think time
  }

  _runPiece(dt) {
    if (!this.cur) return;
    if (this.fresh) {
      this.fresh = false;
      return;
    }
    this.wait -= dt;
    let n = 0;
    while (this.wait <= 0 && this.game.active === this.cur && n++ < MAX_ACTIONS_PER_TICK) {
      this.wait += this._step();
    }
    // after a stall do not fire a burst of catch-up key presses
    if (this.wait < -this.cfg.actionMs) this.wait = 0;
  }

  // One key press toward the plan. Returns the time until the next one.
  _step() {
    const g = this.game;
    const a = g.active;
    const { actionMs, softMs } = this.cfg;
    const key = g.fieldString();
    const jammed = g.effects.jam > 0 || this.rotLocked;
    if (!this.plan || this.plan.key !== key || this.plan.jammed !== jammed) {
      const p = choosePlacement(g.field, a.type, g.next, {
        // In fog a bot plays half blind: no planning ahead, and it often misjudges the spot.
        piece: a, jammed, lookahead: this.cfg.lookahead && !(g.effects.fog > 0),
        mistake: g.effects.fog > 0 ? Math.max(this.cfg.mistake, 0.55) : this.cfg.mistake, rng: this.rng,
      });
      this.plan = p && { ...p, key, jammed };
    }
    const p = this.plan;
    const act = this._jitter(actionMs);
    if (!p) { // nowhere to go: let it fall
      if (!g.softDrop()) g.hardDrop();
      return act;
    }
    if (a.rot !== p.rot) {
      const diff = (p.rot - a.rot + 4) % 4;
      if (!g.rotate(diff === 3 ? -1 : 1)) {
        this.rotLocked = true;
        this.plan = null;
      }
      return act;
    }
    if (a.x !== p.x) {
      if (!g.move(Math.sign(p.x - a.x))) this.plan = null;
      return act;
    }
    if (softMs) {
      if (!g.softDrop()) g.hardDrop();
      return this._jitter(softMs);
    }
    g.hardDrop();
    return act;
  }

  // ---- items ----

  _runItems() {
    const g = this.game;
    if (!g.inventory.length) {
      this.headSince = null;
      return;
    }
    if (this.headSince === null) {
      this.headSince = this.clock;
      this.headDelay = this._jitter(this.cfg.itemMs, 0.5);
    }
    const age = this.clock - this.headSince;
    if (age < this.headDelay) return;
    // Like a human picking by letter: the first item it holds that is worth using right now.
    for (const code of new Set(g.inventory)) {
      const target = this._itemTarget(code);
      if (!target) continue;
      g.takeItem(code);
      this.send({ t: 'item', code, target });
      this.headSince = null;
      return;
    }
    if (age >= this.cfg.discardMs) {
      g.takeItem(); // not useful: do not let it block the queue
      this.headSince = null;
    }
  }

  // Player id to use the head item on, or null if it is not worth using now.
  _itemTarget(code) {
    const g = this.game;
    const def = ITEMS[code];
    if (!def) return this.myId; // unknown code: get rid of it
    const me = fieldStats(g.field);
    const danger = me.max >= DANGER;

    if (def.kind === 'boost') {
      switch (def.id) {
        case 'sweep': return me.max >= (danger ? 1 : 6) || me.holes >= 2 ? this.myId : null;
        case 'drill': return me.max >= 11 ? this.myId : null;
        case 'gravity': return me.holes >= 3 ? this.myId : null;
        case 'shield':
          if (g.effects.shield > 0) return null;
          return danger || this.level >= 4 ? this.myId : null;
      }
      return null;
    }

    const rivals = [...this.rivals.entries()]
      .filter(([, r]) => r.alive && r.shieldUntil <= this.clock);
    if (!rivals.length) return null;
    if (def.id === 'swap') {
      const known = rivals.filter(([, r]) => r.field);
      if (!known.length) return null;
      const [id, r] = known.reduce((a, b) => (b[1].height < a[1].height ? b : a));
      return me.max >= 8 && me.max - r.height >= 6 ? id : null;
    }
    // Usually finish off whoever is closest to the top; sometimes hit anyone, so a table of bots
    // does not all pile onto the same struggling player.
    if (this.rng() < 0.4) return this.rng.pick(rivals)[0];
    const top = Math.max(...rivals.map(([, r]) => r.height));
    return this.rng.pick(rivals.filter(([, r]) => r.height === top))[0];
  }
}

// ---- the shell ---------------------------------------------------------------------------------

const TICK_MS = 16;

export function createBot({ level, send }) {
  let destroyed = false;
  let myId = null;
  let room = null;
  let game = null;
  let brain = null;
  let startTimer = null;
  let loop = null;
  let seedCounter = 0;

  const out = (msg) => {
    if (destroyed) return;
    try {
      send(msg);
    } catch { /* a broken transport is the server's business, not ours */ }
  };

  function stopPlaying() {
    clearTimeout(startTimer);
    clearInterval(loop);
    startTimer = loop = null;
    if (game) game.stop();
    game = brain = null;
  }

  function begin(msg) {
    stopPlaying();
    const me = room && room.players.find((p) => p.id === myId);
    const g = new Game({ seed: msg.seed, salt: me ? me.slot : 0, settings: msg.settings });
    const flush = wireGame(g, out, { round: msg.round });
    const b = new BotBrain({
      game: g, level, send: flush.send, myId, seed: (msg.seed ^ (++seedCounter * 7919)) >>> 0,
    });
    if (room) {
      b.setRoster(room.players);
      b.lockRoster();
    }
    game = g;
    brain = b;
    startTimer = setTimeout(() => {
      g.start();
      let last = Date.now();
      loop = setInterval(() => {
        const now = Date.now();
        const dt = now - last;
        last = now;
        try {
          b.tick(dt);
          flush();
        } catch (err) {
          console.error('bot error:', err);
        }
      }, TICK_MS);
      loop.unref?.();
    }, Math.max(0, msg.startsIn || 0));
    startTimer.unref?.();
  }

  function receive(msg) {
    if (destroyed || !msg) return;
    try {
      switch (msg.t) {
        case 'welcome':
          myId = msg.id;
          break;
        case 'room':
          room = msg.room;
          if (room.state === 'lobby') stopPlaying();
          else if (brain) brain.setRoster(room.players);
          break;
        case 'start':
          begin(msg);
          break;
        case 'over':
          stopPlaying();
          break;
        case 'field':
          if (brain) brain.receiveField(msg.id, msg.f);
          break;
        case 'dead':
          if (brain) brain.markDead(msg.id);
          break;
        case 'item':
          if (brain) brain.noteItem(msg);
          if (game) routeToGame(game, msg, myId);
          break;
        case 'garbage':
          if (game) routeToGame(game, msg, myId);
          break;
      }
    } catch (err) {
      console.error('bot error:', err);
    }
  }

  function destroy() {
    destroyed = true;
    stopPlaying();
  }

  return { receive, destroy };
}
