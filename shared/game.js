import {
  PIECE_TYPES, INVENTORY_MAX, NEXT_COUNT, LOCK_DELAY, MAX_LOCK_RESETS,
  DEFAULT_SETTINGS, gravityInterval,
} from './constants.js';
import { makeRng } from './rng.js';
import { KICKS, spawnPosition, pieceCells } from './pieces.js';
import {
  createField, collides, dropY, placePiece, clearFullLines, addGarbage, serializeField, parseField,
} from './field.js';
import {
  ITEMS, TURBO_FACTOR, isItemCode, plantItem,
  applyRubble, applyTermites, applyMagnet, applySweep, applyDrill, applyGravity, applySwap,
} from './items.js';

// One player's game. It knows nothing about the network or the screen: the browser client and the
// bots both drive it the same way — call update(dt) on a timer, call the input methods, and listen
// to events.
//
// Events (game.on(type, fn)):
//   'piece'      the piece in play moved, turned or changed
//   'spawn'      { type }                       a new piece entered
//   'lock'       { type, cells }                a piece landed; cells = [[x, y], ...]
//   'lines'      { n, rows, collected }         n rows cleared by a piece; collected = item codes
//   'field'      the field changed (send it to the server)
//   'inventory'  the item queue changed
//   'effects'    a timed effect started or ended
//   'level'      { level }
//   'garbage'    { n }                          garbage rows arrived
//   'item'       { code, from }                 an item was applied to this field
//   'dead'       this player is out
export class Game {
  constructor({ seed = 1, salt = 0, settings = {} } = {}) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    // Both streams are per player (salt = their slot): everyone gets their own piece order.
    this.pieceRng = makeRng((seed ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0);
    this.rng = makeRng((seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0); // holes, items
    this.field = createField();
    this.active = null; // { type, rot, x, y }
    this.next = [];
    this.bag = [];
    this.inventory = []; // item codes; index 0 is the one that gets used next
    this.effects = { fog: 0, turbo: 0, jam: 0, shield: 0 }; // ms left
    this.level = this.settings.startLevel;
    this.lines = 0;
    this.pieces = 0;
    this.itemCounter = 0;
    this.alive = true;
    this.running = false;
    this.gravAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.lowestY = -99;
    this.listeners = new Map();
    while (this.next.length < NEXT_COUNT) this.next.push(this._draw());
  }

  // ---- events ----

  on(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
    return this;
  }

  emit(type, data) {
    const fns = this.listeners.get(type);
    if (fns) for (const fn of fns) fn(data);
  }

  // ---- lifecycle ----

  start() {
    if (this.running || !this.alive) return;
    this.running = true;
    this._spawn();
  }

  stop() {
    this.running = false;
  }

  update(dt) {
    if (!this.running || !this.alive) return;
    dt = Math.min(dt, 250);

    let ended = false;
    for (const k in this.effects) {
      if (this.effects[k] > 0) {
        this.effects[k] = Math.max(0, this.effects[k] - dt);
        if (this.effects[k] === 0) ended = true;
      }
    }
    if (ended) this.emit('effects', this.effects);

    const a = this.active;
    if (!a) return;
    if (collides(this.field, a.type, a.rot, a.x, a.y + 1)) {
      this.gravAcc = 0;
      this.lockTimer += dt;
      if (this.lockTimer >= LOCK_DELAY || this.lockResets >= MAX_LOCK_RESETS) this._lock();
      return;
    }
    this.lockTimer = 0;
    this.gravAcc += dt;
    const interval = this.currentGravity();
    let moved = false;
    while (this.gravAcc >= interval) {
      this.gravAcc -= interval;
      if (collides(this.field, a.type, a.rot, a.x, a.y + 1)) {
        this.gravAcc = 0;
        break;
      }
      a.y++;
      moved = true;
    }
    if (moved) {
      this._trackFall();
      this.emit('piece');
    }
  }

  currentGravity() {
    const base = gravityInterval(this.level);
    return this.effects.turbo > 0 ? Math.max(25, base / TURBO_FACTOR) : base;
  }

  // ---- input ----

  move(dx) {
    const a = this.active;
    if (!this._canAct() || collides(this.field, a.type, a.rot, a.x + dx, a.y)) return false;
    a.x += dx;
    this._onShift();
    return true;
  }

  // dir: 1 clockwise, -1 counter-clockwise
  rotate(dir = 1) {
    const a = this.active;
    if (!this._canAct() || this.effects.jam > 0) return false;
    const rot = (a.rot + dir + 4) % 4;
    for (const [kx, ky] of KICKS) {
      if (!collides(this.field, a.type, rot, a.x + kx, a.y + ky)) {
        a.rot = rot;
        a.x += kx;
        a.y += ky;
        this._onShift();
        return true;
      }
    }
    return false;
  }

  softDrop() {
    const a = this.active;
    if (!this._canAct() || collides(this.field, a.type, a.rot, a.x, a.y + 1)) return false;
    a.y++;
    this.gravAcc = 0;
    this.lockTimer = 0;
    this._trackFall();
    this.emit('piece');
    return true;
  }

  hardDrop() {
    const a = this.active;
    if (!this._canAct()) return false;
    a.y = dropY(this.field, a.type, a.rot, a.x, a.y);
    this._lock();
    return true;
  }

  // Row the piece in play would land on (for drawing its shadow).
  ghostY() {
    const a = this.active;
    return a ? dropY(this.field, a.type, a.rot, a.x, a.y) : 0;
  }

  // Takes an item out of the queue so the caller can send it (or just drop it): the oldest one,
  // or the oldest with the given code. Null if there is none.
  takeItem(code = null) {
    if (!this.alive) return null;
    const i = code === null ? 0 : this.inventory.indexOf(code);
    if (i < 0 || i >= this.inventory.length) return null;
    const [taken] = this.inventory.splice(i, 1);
    this.emit('inventory');
    return taken;
  }

  // ---- things that happen to you ----

  receiveGarbage(n, from = null) {
    if (!this.alive || !this.running || n <= 0) return;
    const overflow = addGarbage(this.field, n, this.rng);
    this._settlePiece();
    this.emit('garbage', { n, from });
    this._afterFieldChange(overflow);
  }

  // Applies an item to this field. swapField is the other player's field string, for code 's'.
  applyItem(code, { from = null, swapField = null } = {}) {
    if (!this.alive || !this.running || !isItemCode(code)) return;
    const def = ITEMS[code];
    let overflow = false;
    let collected = false;
    if (def.duration) {
      this.effects[def.id] = def.duration;
      this.emit('item', { code, from });
      this.emit('effects', this.effects);
      return;
    }
    switch (def.id) {
      case 'rubble': overflow = applyRubble(this.field, this.rng); break;
      case 'termites': applyTermites(this.field, this.rng); break;
      case 'magnet': applyMagnet(this.field, this.rng); break;
      case 'sweep': applySweep(this.field); break;
      case 'drill': applyDrill(this.field, this.rng); break;
      case 'gravity': collected = this._bank(applyGravity(this.field).items); break;
      case 'swap': {
        const incoming = parseField(swapField);
        if (!incoming) return;
        applySwap(this.field, incoming);
        break;
      }
    }
    this._settlePiece();
    this.emit('item', { code, from });
    this._afterFieldChange(overflow);
    if (collected) this.emit('inventory');
  }

  fieldString() {
    return serializeField(this.field);
  }

  // ---- internals ----

  _canAct() {
    return this.running && this.alive && this.active !== null;
  }

  _draw() {
    if (!this.bag.length) this.bag = this.pieceRng.shuffle(PIECE_TYPES.slice());
    return this.bag.pop();
  }

  _spawn() {
    if (!this.alive || !this.running) return;
    const type = this.next.shift();
    this.next.push(this._draw());
    const { x, y } = spawnPosition(type);
    this.active = { type, rot: 0, x, y };
    this.gravAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.lowestY = y;
    if (collides(this.field, type, 0, x, y)) {
      this._die();
      return;
    }
    this.emit('spawn', { type });
    this.emit('piece');
  }

  // A sideways move or turn while resting on something buys a little more time before locking.
  _onShift() {
    if (this.lockTimer > 0) {
      this.lockTimer = 0;
      this.lockResets++;
    }
    this._trackFall();
    this.emit('piece');
  }

  _trackFall() {
    if (this.active.y > this.lowestY) {
      this.lowestY = this.active.y;
      this.lockResets = 0;
    }
  }

  _lock() {
    const a = this.active;
    const cells = pieceCells(a.type, a.rot, a.x, a.y);
    const above = placePiece(this.field, a.type, a.rot, a.x, a.y);
    this.active = null;
    this.pieces++;
    this.emit('lock', { type: a.type, cells });

    const { rows, items } = clearFullLines(this.field);
    const n = rows.length;
    if (above && n === 0) {
      this.emit('field');
      this._die();
      return;
    }
    // Change everything first, then tell the world, field first: listeners react by sending
    // messages, and the server must have the new field before it hears about lines or items.
    let banked = false;
    let levelUp = false;
    if (n > 0) {
      this.lines += n;
      banked = this._bank(items);
      if (this.settings.items) {
        this.itemCounter += n;
        while (this.itemCounter >= this.settings.itemEvery) {
          this.itemCounter -= this.settings.itemEvery;
          plantItem(this.field, this.rng);
        }
      }
      const level = this.settings.startLevel + Math.floor(this.lines / this.settings.linesPerLevel);
      levelUp = level !== this.level;
      this.level = level;
    }
    this.emit('field');
    if (banked) this.emit('inventory');
    if (levelUp) this.emit('level', { level: this.level });
    if (n > 0) this.emit('lines', { n, rows, collected: items });
    this._spawn(); // does nothing if a listener got us killed
  }

  // Adds collected items to the queue without announcing it. Returns true if the queue changed.
  _bank(items) {
    let changed = false;
    for (const c of items) {
      if (this.inventory.length < INVENTORY_MAX) {
        this.inventory.push(c);
        changed = true;
      }
    }
    return changed;
  }

  // After the field changed under the piece in play: lift the piece out of any overlap.
  // Must run before any listener hears about the change.
  _settlePiece() {
    const a = this.active;
    if (!a) return;
    // Above the top is open space, so this always ends.
    while (collides(this.field, a.type, a.rot, a.x, a.y)) a.y--;
    this.lowestY = Math.min(this.lowestY, a.y);
    this.lockTimer = 0;
  }

  _afterFieldChange(overflow = false) {
    this._settlePiece();
    this.emit('field');
    if (overflow) this._die();
    else if (this.active) this.emit('piece');
  }

  _die() {
    if (!this.alive) return;
    this.alive = false;
    this.running = false;
    this.active = null;
    this.emit('piece');
    this.emit('dead');
  }
}

// Absolute cells [x, y] of the piece in play (empty when there is none).
export function activeCells(game) {
  const a = game.active;
  return a ? pieceCells(a.type, a.rot, a.x, a.y) : [];
}
