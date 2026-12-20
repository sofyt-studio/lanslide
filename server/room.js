// Room logic, independent of the transport. A connection is any { send(msgObject), close() }.
// index.js feeds parsed messages in with join()/handle()/leave(); tests do the same with fakes.

import {
  MAX_PLAYERS, COUNTDOWN_MS, DEFAULT_SETTINGS, PIECE_TYPES, garbageFor,
  PRESSURE_AFTER_MS, PRESSURE_EVERY_MS, PRESSURE_MIN_MS,
} from '../shared/constants.js';
import { ITEMS, isItemCode } from '../shared/items.js';
import { isValidFieldString, createField, serializeField } from '../shared/field.js';
import { cleanName, CHAT_MAX, NAME_MAX } from '../shared/protocol.js';

export const BOT_NAMES = [
  'Bleep', 'Bolt', 'Sprocket', 'Gizmo', 'Rusty', 'Widget',
  'Circuit', 'Byte', 'Clank', 'Servo', 'Pixel', 'Ratchet',
];

const EMPTY_FIELD = serializeField(createField());

const SETTING_RULES = {
  startLevel: (v) => Number.isInteger(v) && v >= 1 && v <= 15,
  linesPerLevel: (v) => Number.isInteger(v) && v >= 4 && v <= 20,
  itemEvery: (v) => Number.isInteger(v) && v >= 1 && v <= 6,
  items: (v) => typeof v === 'boolean',
  garbage: (v) => typeof v === 'boolean',
};

function isValidPiece(p) {
  if (p === null) return true;
  return (
    Array.isArray(p) && p.length === 4 &&
    PIECE_TYPES.includes(p[0]) &&
    Number.isInteger(p[1]) && p[1] >= 0 && p[1] <= 3 &&
    Number.isInteger(p[2]) && Math.abs(p[2]) < 100 &&
    Number.isInteger(p[3]) && Math.abs(p[3]) < 100
  );
}

function cleanChat(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, CHAT_MAX);
}

export class Room {
  // createBot: ({ level, send }) => { receive(msg), destroy() }, or null when bots are unavailable.
  // onEmpty: called once when the last human leaves and the room is destroyed.
  constructor({ name, createBot = null, now = Date.now, random = Math.random, onEmpty = () => {} } = {}) {
    this.name = name;
    this.createBot = createBot;
    this.now = now;
    this.random = random;
    this.onEmpty = onEmpty;
    this.state = 'lobby';
    this.hostId = null;
    this.settings = { ...DEFAULT_SETTINGS };
    this.players = []; // kept sorted by slot
    this.nextId = 1;
    this.destroyed = false;
    this.round = null; // { startedWith, deaths: [ids in order of death] }
  }

  get humanCount() {
    return this.players.filter((p) => !p.bot).length;
  }

  getPlayer(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  // ── Membership ──────────────────────────────────────────────────────────────────────────────

  // Returns the new player, or null if the join was refused (the connection has been told why).
  join(conn, msg = {}) {
    if (this.destroyed) return null;
    const base = cleanName(msg.name);
    if (!base) {
      safeSend(conn, { t: 'error', key: 'badName' });
      return null;
    }
    if (this.players.length >= MAX_PLAYERS) {
      safeSend(conn, { t: 'error', key: 'full' });
      safeClose(conn);
      return null;
    }
    const player = this.addPlayer({ conn, name: this.uniqueName(base), bot: false, level: 0 });
    if (!this.hostId) this.hostId = player.id;
    this.send(player, { t: 'welcome', id: player.id });
    this.broadcastRoom();
    this.broadcast({ t: 'sys', key: 'joined', params: { name: player.name } });
    if (this.state === 'playing') {
      for (const p of this.players) {
        if (p.alive && p.field) this.send(player, { t: 'field', id: p.id, f: p.field });
      }
    }
    return player;
  }

  addPlayer({ conn, name, bot, level }) {
    const used = new Set(this.players.map((p) => p.slot));
    let slot = 1;
    while (used.has(slot)) slot++;
    const player = {
      id: 'p' + this.nextId++,
      slot, name, bot, level, conn,
      alive: false, wins: 0, field: null, shieldUntil: 0, link: null,
    };
    this.players.push(player);
    this.players.sort((a, b) => a.slot - b.slot);
    return player;
  }

  uniqueName(base) {
    const taken = new Set(this.players.map((p) => p.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) {
      const suffix = String(n);
      const name = base.slice(0, NAME_MAX - suffix.length) + suffix;
      if (!taken.has(name.toLowerCase())) return name;
    }
  }

  // The player's connection is gone (or they were kicked).
  leave(player) {
    if (!this.players.includes(player)) return;
    if (this.state === 'playing' && player.alive) this.markDead(player);
    this.players = this.players.filter((p) => p !== player);
    if (player.link) {
      player.link.stop();
      player.link = null;
    }

    if (this.humanCount === 0) {
      this.destroy();
      return;
    }
    this.broadcast({ t: 'sys', key: 'left', params: { name: player.name } });
    if (this.hostId === player.id) {
      const next = this.players.find((p) => !p.bot);
      this.hostId = next.id;
      this.broadcast({ t: 'sys', key: 'host', params: { name: next.name } });
    }
    if (!this.checkRoundEnd()) this.broadcastRoom();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearPressure();
    for (const p of this.players) {
      if (p.link) p.link.stop();
      p.link = null;
    }
    this.players = [];
    this.onEmpty(this);
  }

  // ── Messages ────────────────────────────────────────────────────────────────────────────────

  handle(player, msg) {
    if (this.destroyed || !this.players.includes(player)) return;
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    if (!Object.hasOwn(HANDLERS, msg.t)) return;
    // Round messages carry the round they were sent in; one still in flight when that round
    // ended must not leak into the next (a late 'dead' would knock the player out of it).
    if (ROUND_MESSAGES.has(msg.t) && msg.r !== undefined && msg.r !== this.roundId) return;
    HANDLERS[msg.t].call(this, player, msg);
  }

  isHost(player) {
    if (player.id === this.hostId) return true;
    this.send(player, { t: 'error', key: 'notHost' });
    return false;
  }

  playingAndAlive(player) {
    return this.state === 'playing' && player.alive;
  }

  shielded(player) {
    return player.shieldUntil > this.now();
  }

  onChat(player, msg) {
    const text = cleanChat(msg.text);
    if (text) this.broadcast({ t: 'chat', id: player.id, name: player.name, text });
  }

  onSettings(player, msg) {
    if (!this.isHost(player) || this.state !== 'lobby') return;
    const patch = msg.patch;
    if (!patch || typeof patch !== 'object') return;
    let changed = false;
    for (const key of Object.keys(SETTING_RULES)) {
      if (Object.hasOwn(patch, key) && SETTING_RULES[key](patch[key]) && this.settings[key] !== patch[key]) {
        this.settings[key] = patch[key];
        changed = true;
      }
    }
    if (changed) this.broadcastRoom();
  }

  onAddBot(player, msg) {
    if (!this.isHost(player)) return;
    if (this.state !== 'lobby' || !this.createBot) return this.send(player, { t: 'error', key: 'busy' });
    if (this.players.length >= MAX_PLAYERS) return this.send(player, { t: 'error', key: 'full' });
    let level = Math.round(Number(msg.level));
    if (!Number.isFinite(level)) level = 3;
    level = Math.min(5, Math.max(1, level));

    const taken = new Set(this.players.map((p) => p.name.toLowerCase()));
    const free = BOT_NAMES.filter((n) => !taken.has(n.toLowerCase()));
    const name = free.length ? free[Math.floor(this.random() * free.length)] : this.uniqueName('Bot');

    const link = new BotLink();
    const bot = this.addPlayer({ conn: link, name, bot: true, level });
    bot.link = link;
    try {
      link.attach(this.createBot({
        level,
        send: (m) => {
          if (m && m.t !== 'join') this.handle(bot, m);
        },
      }));
    } catch (err) {
      console.error('bot failed to start:', err);
      this.players = this.players.filter((p) => p !== bot);
      return this.send(player, { t: 'error', key: 'busy' });
    }
    this.send(bot, { t: 'welcome', id: bot.id });
    this.broadcastRoom();
    this.broadcast({ t: 'sys', key: 'joined', params: { name: bot.name } });
  }

  onKick(player, msg) {
    if (!this.isHost(player)) return;
    const target = this.getPlayer(msg.id);
    if (!target || target === player) return;
    if (!target.bot) safeClose(target.conn);
    this.leave(target);
  }

  onStart(player) {
    if (!this.isHost(player)) return;
    if (this.state !== 'lobby') return this.send(player, { t: 'error', key: 'busy' });
    this.state = 'playing';
    for (const p of this.players) {
      p.alive = true;
      p.field = null;
      p.fieldGen = 0;
      p.shieldUntil = 0;
    }
    this.roundId = (this.roundId || 0) + 1;
    this.round = { startedWith: this.players.length, deaths: [] };
    const seed = Math.floor(this.random() * 0x100000000) >>> 0;
    this.broadcast({
      t: 'start', round: this.roundId, seed, settings: { ...this.settings }, startsIn: COUNTDOWN_MS,
    });
    this.broadcastRoom();
    this.armPressure();
  }

  // The landslide: once a round has run long enough, rubble starts rising under everyone, faster
  // and faster, so a round between evenly matched players still ends. Shields do not stop it.
  armPressure() {
    this.clearPressure();
    if (this.round.startedWith < 2) return;
    let every = PRESSURE_EVERY_MS;
    const arm = (fn, ms) => {
      this.pressureTimer = setTimeout(fn, ms);
      this.pressureTimer.unref?.();
    };
    const wave = () => {
      if (this.destroyed || this.state !== 'playing') return;
      for (const p of this.players) if (p.alive) this.send(p, { t: 'garbage', from: null, n: 1 });
      every = Math.max(PRESSURE_MIN_MS, every - 500);
      arm(wave, every);
    };
    arm(() => {
      if (this.state !== 'playing') return;
      this.broadcast({ t: 'sys', key: 'pressure', params: {} });
      wave();
    }, COUNTDOWN_MS + PRESSURE_AFTER_MS);
  }

  clearPressure() {
    clearTimeout(this.pressureTimer);
    this.pressureTimer = null;
  }

  onStop(player) {
    if (!this.isHost(player) || this.state !== 'playing') return;
    this.broadcast({ t: 'sys', key: 'stopped', params: { name: player.name } });
    this.endRound(null, []);
  }

  onField(player, msg) {
    if (!this.playingAndAlive(player) || !isValidFieldString(msg.f)) return;
    // Sent before the player heard about a swap: it describes the field they no longer have.
    if (msg.g !== undefined && msg.g !== (player.fieldGen || 0)) return;
    player.field = msg.f;
    this.broadcast({ t: 'field', id: player.id, f: msg.f }, player);
  }

  onPiece(player, msg) {
    if (!this.playingAndAlive(player) || !isValidPiece(msg.p)) return;
    this.broadcast({ t: 'piece', id: player.id, p: msg.p }, player);
  }

  onLines(player, msg) {
    const n = msg.n;
    if (!this.playingAndAlive(player) || !Number.isInteger(n) || n < 1 || n > 4) return;
    const sent = this.settings.garbage ? garbageFor(n) : 0;
    this.broadcast({ t: 'lines', id: player.id, n, sent });
    if (sent <= 0) return;
    for (const p of this.players) {
      if (p !== player && p.alive && !this.shielded(p)) this.send(p, { t: 'garbage', from: player.id, n: sent });
    }
  }

  onItem(player, msg) {
    const { code } = msg;
    const target = this.getPlayer(msg.target);
    if (!this.playingAndAlive(player) || !isItemCode(code) || !target || !target.alive) return;
    const base = { t: 'item', from: player.id, target: target.id, code, blocked: false };

    if (ITEMS[code].kind === 'attack' && target !== player && this.shielded(target)) {
      this.broadcast({ ...base, blocked: true });
      return;
    }
    if (code === 'h') target.shieldUntil = this.now() + ITEMS.h.duration;

    if (code === 's' && target !== player) {
      const mine = player.field || EMPTY_FIELD;
      const theirs = target.field || EMPTY_FIELD;
      player.field = theirs;
      target.field = mine;
      player.fieldGen = (player.fieldGen || 0) + 1;
      target.fieldGen = (target.fieldGen || 0) + 1;
      for (const p of this.players) {
        if (p === target) this.send(p, { ...base, f: mine, g: target.fieldGen });
        else if (p === player) this.send(p, { ...base, f: theirs, g: player.fieldGen });
        else this.send(p, base);
      }
      return;
    }
    this.broadcast(base);
  }

  onDead(player) {
    if (!this.playingAndAlive(player)) return;
    this.markDead(player);
    this.checkRoundEnd();
  }

  // ── Round bookkeeping ───────────────────────────────────────────────────────────────────────

  markDead(player) {
    player.alive = false;
    this.round.deaths.push(player.id);
    const place = this.players.filter((p) => p.alive).length + 1;
    this.broadcast({ t: 'dead', id: player.id, place });
  }

  // Ends the round if its end condition holds. Returns true if it did.
  checkRoundEnd() {
    if (this.state !== 'playing') return false;
    const alive = this.players.filter((p) => p.alive);
    if (this.round.startedWith >= 2) {
      if (alive.length > 1) return false;
      const winner = alive[0] || null;
      if (winner) winner.wins++;
      this.endRound(winner ? winner.id : null, this.ranking(winner));
      return true;
    }
    if (alive.length > 0) return false;
    // Solo practice: the lone player "wins" so the client still shows a result screen.
    const solo = this.getPlayer(this.round.deaths[this.round.deaths.length - 1]);
    this.endRound(solo ? solo.id : null, this.ranking(null));
    return true;
  }

  // Best first: the survivor, then the dead in reverse order of death. Players who left are omitted.
  ranking(winner) {
    const ids = winner ? [winner.id] : [];
    for (let i = this.round.deaths.length - 1; i >= 0; i--) ids.push(this.round.deaths[i]);
    return ids.filter((id) => this.getPlayer(id));
  }

  endRound(winner, ranking) {
    this.clearPressure();
    this.state = 'lobby';
    this.round = null;
    for (const p of this.players) {
      p.alive = false;
      p.shieldUntil = 0;
    }
    this.broadcast({ t: 'over', winner, ranking });
    this.broadcastRoom();
  }

  // ── Output ──────────────────────────────────────────────────────────────────────────────────

  snapshot() {
    return {
      name: this.name,
      state: this.state,
      hostId: this.hostId,
      settings: { ...this.settings },
      players: this.players.map((p) => ({
        id: p.id, slot: p.slot, name: p.name, bot: p.bot, level: p.level, alive: p.alive, wins: p.wins,
      })),
    };
  }

  broadcastRoom() {
    this.broadcast({ t: 'room', room: this.snapshot() });
  }

  broadcast(msg, except = null) {
    for (const p of this.players) if (p !== except) this.send(p, msg);
  }

  send(player, msg) {
    safeSend(player.conn, msg);
  }
}

const ROUND_MESSAGES = new Set(['field', 'piece', 'lines', 'item', 'dead']);

const HANDLERS = {
  chat: Room.prototype.onChat,
  settings: Room.prototype.onSettings,
  addBot: Room.prototype.onAddBot,
  kick: Room.prototype.onKick,
  start: Room.prototype.onStart,
  stop: Room.prototype.onStop,
  field: Room.prototype.onField,
  piece: Room.prototype.onPiece,
  lines: Room.prototype.onLines,
  item: Room.prototype.onItem,
  dead: Room.prototype.onDead,
};

// The bot's "connection": queues server→bot messages and delivers them asynchronously, in order,
// so a bot that answers inside receive() never re-enters the room in the middle of a broadcast.
class BotLink {
  constructor() {
    this.bot = null;
    this.queue = [];
    this.scheduled = false;
    this.stopped = false;
  }

  attach(bot) {
    this.bot = bot;
  }

  send(msg) {
    if (this.stopped) return;
    this.queue.push(structuredClone(msg));
    if (!this.scheduled) {
      this.scheduled = true;
      setImmediate(() => this.flush());
    }
  }

  flush() {
    this.scheduled = false;
    while (this.queue.length && !this.stopped) {
      const msg = this.queue.shift();
      try {
        this.bot.receive(msg);
      } catch (err) {
        console.error('bot error:', err);
      }
    }
  }

  close() {}

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.queue = [];
    try {
      this.bot && this.bot.destroy();
    } catch (err) {
      console.error('bot destroy error:', err);
    }
  }
}

function safeSend(conn, msg) {
  try {
    conn.send(msg);
  } catch (err) {
    console.error('send failed:', err.message);
  }
}

function safeClose(conn) {
  try {
    conn.close();
  } catch {
    // already closed
  }
}
