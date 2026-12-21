import { COLS, ROWS } from '../shared/constants.js';
import { Game } from '../shared/game.js';
import { wireGame, routeToGame } from '../shared/netglue.js';
import { ITEMS, ITEM_CODES } from '../shared/items.js';
import { parseField, stackHeight } from '../shared/field.js';
import { WS_PATH, DEFAULT_ROOM, BOT_LEVELS, cleanRoom, cleanName } from '../shared/protocol.js';
import { t, initLang, setLang, getLang, onLangChange, applyStatic } from './i18n.js';
import { itemChip } from './icons.js';
import { FieldView, drawNext, startBackdrop, PALETTE } from './render.js';
import { createInput } from './input.js';
import { play, setSound, soundEnabled, unlockAudio } from './audio.js';

// Where the game is served from; everything is addressed relative to it, so it can live at
// the root of a host or under a path such as /lanslide/.
const BASE = new URL('.', location.href);

// On a LAN everyone who opens the address should meet in the same room. On a public host that
// would throw strangers together, so there each visitor starts in a room of their own and
// brings friends in with the invite link.
const IS_LOCAL = /^(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
const URL_ROOM = new URLSearchParams(location.search).get('room');

// A room name that is easy to say out loud: two syllables and two digits, like "moki-42".
function freshRoom() {
  const pick = (set) => set[Math.floor(Math.random() * set.length)];
  const C = 'bdfgklmnprstvz';
  const V = 'aeiou';
  return `${pick(C)}${pick(V)}${pick(C)}${pick(V)}-${10 + Math.floor(Math.random() * 90)}`;
}
const startRoom = () => (IS_LOCAL ? DEFAULT_ROOM : freshRoom());
// The shared LAN room needs no ?room= in its address; every other room does.
const roomQuery = (room) => (IS_LOCAL && room === DEFAULT_ROOM ? '' : `?room=${encodeURIComponent(room)}`);

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ───────────────────────── state ─────────────────────────

const S = {
  ws: null,
  id: null,
  name: '',
  roomName: DEFAULT_ROOM,
  room: null, // last 'room' message
  phase: 'login', // login | lobby | playing | results
  game: null,
  flush: null,
  timers: [],
  rivals: new Map(), // id -> rival card state
  round: new Map(), // id -> { name, slot } for everyone who started this round
  dead: new Set(),
  fxUntil: new Map(), // id -> { effectId: timestamp }
  deadAt: 0,
  fogSince: 0,
  hardDrop: false,
  botLevel: 3,
  armed: null, // player id chosen with a number key, waiting for the item letter
  armTimer: 0,
  pick: null, // item code chosen by clicking it in the rack
  touch: window.matchMedia('(pointer: coarse)').matches,
  inviteUrls: null,
};

const fieldView = new FieldView($('#field'), { fx: true });
window.lanslide = S; // handy in the console when debugging

// ───────────────────────── screens ─────────────────────────

function show(phase) {
  S.phase = phase;
  $('#screen-login').hidden = phase !== 'login';
  $('#screen-lobby').hidden = phase !== 'lobby';
  $('#screen-game').hidden = phase !== 'playing' && phase !== 'results';
  const log = $('#log');
  log.hidden = phase === 'login';
  if (phase === 'lobby') $('#log-slot-lobby').append(log);
  else if (phase !== 'login') $('#log-slot-game').append(log);
  $('#room-tag').hidden = phase === 'login';
  const list = $('#log-list');
  list.scrollTop = list.scrollHeight;
  updateTopbar();
  if (phase !== 'login') layout();
}

function updateTopbar() {
  $('#room-tag').textContent = `#${S.roomName}`;
  $('#btn-stop').hidden = !(isHost() && S.room?.state === 'playing' && S.phase !== 'lobby');
}

function isHost() {
  return !!S.room && S.room.hostId === S.id;
}

function me() {
  return S.room?.players.find((p) => p.id === S.id) ?? null;
}

function nameOf(id) {
  return S.room?.players.find((p) => p.id === id)?.name ?? S.round.get(id)?.name ?? '?';
}

// ───────────────────────── log + chat ─────────────────────────

function logLine(cls, text, who) {
  const list = $('#log-list');
  const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const li = el('li', cls);
  if (who) {
    li.append(el('span', 'who', who), ` ${text}`);
  } else {
    li.textContent = text;
  }
  list.append(li);
  while (list.children.length > 120) list.firstChild.remove();
  if (stick) list.scrollTop = list.scrollHeight;
}

$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (text) send({ t: 'chat', text });
  input.value = '';
  if (S.phase === 'playing') input.blur();
});
$('#chat-input').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') e.target.blur();
});

// ───────────────────────── network ─────────────────────────

function send(msg) {
  if (S.ws && S.ws.readyState === WebSocket.OPEN) S.ws.send(JSON.stringify(msg));
}

function connect() {
  const url = new URL(WS_PATH.slice(1), BASE);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url);
  S.ws = ws;
  $('#btn-join').disabled = true;
  $('#login-error').textContent = t('connecting');
  ws.onopen = () => send({ t: 'join', name: S.name, room: S.roomName });
  ws.onmessage = (e) => {
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    const fn = HANDLERS[msg.t];
    if (fn) fn(msg);
  };
  ws.onclose = () => {
    $('#btn-join').disabled = false;
    if (S.ws !== ws) return;
    S.ws = null;
    if (S.phase === 'login') {
      if ($('#login-error').textContent === t('connecting')) $('#login-error').textContent = t('disconnected');
    } else {
      stopGame();
      $('#offline').hidden = false;
    }
  };
}

const HANDLERS = {
  welcome(msg) {
    S.id = msg.id;
    $('#login-error').textContent = '';
  },

  error(msg) {
    if (S.phase === 'login') {
      $('#login-error').textContent = t(`error.${msg.key}`);
      $('#btn-join').disabled = false;
    } else {
      logLine('sys', t(`error.${msg.key}`));
      play('nope');
    }
  },

  room(msg) {
    S.room = msg.room;
    S.roomName = msg.room.name;
    if (S.phase === 'login') {
      if (msg.room.state === 'playing') {
        watchRound();
      } else {
        show('lobby');
        loadInvite();
      }
    }
    renderLobby();
    updateTopbar();
    updateResultsButtons();
    for (const r of S.rivals.values()) {
      const p = msg.room.players.find((q) => q.id === r.id);
      if (p) r.nameEl.textContent = p.name;
    }
  },

  chat(msg) {
    logLine('', msg.text, msg.name);
    if (msg.id !== S.id) play('chat');
  },

  sys(msg) {
    logLine(msg.key === 'pressure' ? 'big' : 'sys', t(`log.${msg.key}`, msg.params));
    if (msg.key === 'joined') play('join');
    if (msg.key === 'pressure' && S.phase === 'playing') {
      banner('attack', t('pressure'), t('pressureSub'));
      play('garbage');
    }
  },

  start(msg) {
    startRound(msg);
  },

  field(msg) {
    const r = S.rivals.get(msg.id);
    if (!r) return;
    r.field = parseField(msg.f);
    r.dirty = true;
  },

  piece(msg) {
    const r = S.rivals.get(msg.id);
    if (!r) return;
    r.piece = msg.p ? { type: msg.p[0], rot: msg.p[1], x: msg.p[2], y: msg.p[3] } : null;
    r.dirty = true;
  },

  lines(msg) {
    if (!msg.sent) return;
    logLine('atk', t('log.lines', { name: nameOf(msg.id), n: msg.n, sent: msg.sent }));
    const from = anchorOf(msg.id);
    for (const id of S.round.keys()) {
      if (id === msg.id || S.dead.has(id)) continue;
      for (let i = 0; i < msg.sent; i++) fly(from, anchorOf(id), el('div', 'fly rubble'), i * 70);
    }
  },

  garbage(msg) {
    if (S.game) routeToGame(S.game, msg, S.id);
  },

  item(msg) {
    const def = ITEMS[msg.code];
    if (!def) return;
    const itemName = t(`item.${msg.code}`);
    const from = nameOf(msg.from);
    const target = nameOf(msg.target);
    const self = msg.from === msg.target;

    if (msg.blocked) logLine('bst', t('log.blocked', { from, target, item: itemName }));
    else if (self) logLine(def.kind === 'boost' ? 'bst' : 'atk', t('log.itemSelf', { from, item: itemName }));
    else logLine(def.kind === 'boost' ? 'bst' : 'atk', t('log.item', { from, target, item: itemName }));

    const chip = itemChip(msg.code, 34);
    chip.classList.add('fly');
    fly(anchorOf(msg.from), anchorOf(msg.target), chip, 0, () => strike(msg.target, msg.blocked));

    if (!msg.blocked && def.duration) {
      const fx = S.fxUntil.get(msg.target) ?? {};
      fx[def.id] = performance.now() + def.duration;
      S.fxUntil.set(msg.target, fx);
    }

    if (S.game) routeToGame(S.game, msg, S.id);

    if (msg.target === S.id) {
      if (msg.blocked) {
        banner('blocked', t('blocked'), `${itemName} · ${from}`);
        play('blocked');
        zap('blocked');
      } else if (def.kind === 'boost') {
        banner('boost', itemName, self ? '' : from, msg.code);
        play('boost');
        zap('boost');
      } else {
        banner('attack', itemName, self ? '' : from, msg.code);
        play('itemHit');
        zap('attack');
      }
    } else if (msg.from === S.id && msg.blocked) {
      play('blocked');
    } else if (msg.code === 's' && msg.from === S.id && !self) {
      banner('attack', itemName, target, msg.code);
      zap('attack');
    }
  },

  dead(msg) {
    S.dead.add(msg.id);
    logLine('sys', t('log.dead', { name: nameOf(msg.id) }));
    const r = S.rivals.get(msg.id);
    if (r) {
      r.deadAt = performance.now();
      r.piece = null;
      r.place = msg.place;
      r.el.classList.add('dead');
      r.stampEl.textContent = t('place', { n: msg.place });
      r.dirty = true;
      play('out');
    } else if (msg.id === S.id) {
      S.myPlace = msg.place;
      if (S.game?.alive) {
        // the server's word is final
        stopGame();
        S.deadAt = performance.now();
      }
      showStamp();
    }
  },

  over(msg) {
    endRound(msg);
  },
};

// ───────────────────────── lobby ─────────────────────────

function renderLobby() {
  const room = S.room;
  if (!room) return;
  const host = isHost();

  const roster = $('#roster');
  roster.replaceChildren();
  for (let slot = 1; slot <= 6; slot++) {
    const p = room.players.find((q) => q.slot === slot);
    const li = el('li', `seat${p ? '' : ' empty'}${p?.id === S.id ? ' mine' : ''}`);
    li.append(el('span', 'slot-badge', String(slot)));
    const main = el('div', 'seat-main');
    if (p) {
      main.append(el('div', 'seat-name', p.name));
      const tags = el('div', 'seat-tags');
      if (p.id === S.id) tags.append(el('span', 'tag you', t('you')));
      if (p.id === room.hostId) tags.append(el('span', 'tag host', t('host')));
      if (p.bot) tags.append(el('span', 'tag bot', `${t('bot')} · ${t(`bot.${p.level}`)}`));
      main.append(tags);
      li.append(main);
      if (p.wins) li.append(el('span', 'seat-wins', `★ ${p.wins}`));
      if (host && p.id !== S.id) {
        const kick = el('button', 'seat-kick', '✕');
        kick.title = t('kick');
        kick.addEventListener('click', () => send({ t: 'kick', id: p.id }));
        li.append(kick);
      }
    } else {
      main.append(el('div', 'seat-name', t('emptySlot')));
      li.append(main);
    }
    roster.append(li);
  }

  const tools = $('#host-tools');
  tools.classList.toggle('readonly', !host);
  $('#lvl-val').textContent = room.settings.startLevel;
  $('#set-items').checked = !!room.settings.items;
  $('#set-garbage').checked = !!room.settings.garbage;
  $('#btn-add-bot').disabled = room.players.length >= 6;

  const pills = $('#bot-levels');
  pills.replaceChildren();
  for (const lvl of BOT_LEVELS) {
    const b = el('button', lvl === S.botLevel ? 'on' : '', `${lvl} · ${t(`bot.${lvl}`)}`);
    b.type = 'button';
    b.addEventListener('click', () => {
      S.botLevel = lvl;
      renderLobby();
    });
    pills.append(b);
  }

  const playing = room.state === 'playing';
  const start = $('#btn-start');
  start.hidden = !host || playing;
  start.textContent = room.players.length > 1 ? t('start') : t('startSolo');
  const hostName = room.players.find((p) => p.id === room.hostId)?.name ?? '';
  $('#waiting-host').textContent = playing ? t('roundInProgress') : host ? '' : t('waitingHost', { name: hostName });
}

$('#btn-add-bot').addEventListener('click', () => send({ t: 'addBot', level: S.botLevel }));
$('#btn-start').addEventListener('click', () => send({ t: 'start' }));
$('#lvl-down').addEventListener('click', () => patchSettings({ startLevel: clamp(S.room.settings.startLevel - 1, 1, 15) }));
$('#lvl-up').addEventListener('click', () => patchSettings({ startLevel: clamp(S.room.settings.startLevel + 1, 1, 15) }));
$('#set-items').addEventListener('change', (e) => patchSettings({ items: e.target.checked }));
$('#set-garbage').addEventListener('change', (e) => patchSettings({ garbage: e.target.checked }));
$('#btn-stop').addEventListener('click', () => send({ t: 'stop' }));

function patchSettings(patch) {
  send({ t: 'settings', patch });
}

async function loadInvite() {
  if (!S.inviteUrls) {
    try {
      const info = await (await fetch(new URL('api/info', BASE))).json();
      S.inviteUrls = info.urls ?? [];
    } catch {
      S.inviteUrls = [];
    }
  }
  const local = IS_LOCAL;
  const here = BASE.href.replace(/\/$/, '');
  const urls = !local ? [here] : S.inviteUrls.length ? S.inviteUrls : [here];
  $('#invite .hint').textContent = t(local ? 'inviteHint' : 'inviteHintNet');
  const box = $('#invite-urls');
  box.replaceChildren();
  for (const base of urls) {
    const query = roomQuery(S.roomName);
    const url = query ? `${base}/${query}` : base;
    const row = el('div', 'invite-url');
    row.append(el('code', '', url.replace(/^https?:\/\//, '')));
    const copy = el('button', 'ghost-btn', t('copy'));
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = t('copied');
        setTimeout(() => (copy.textContent = t('copy')), 1500);
      } catch {
        // clipboard needs https or localhost; the address is selectable anyway
      }
    });
    row.append(copy);
    box.append(row);
  }
  $('#invite').hidden = false;
}

function renderHowto(root) {
  root.replaceChildren();
  const keys = el('div', 'keys');
  const rows = [
    [['←', '→'], 'key.move'],
    [['↑'], 'key.rotate'],
    [['Z'], 'key.rotateBack'],
    [['↓'], 'key.soft'],
    [[getLang() === 'es' ? 'Espacio' : 'Space'], 'key.hard'],
    [['1', '…', '6'], 'key.item'],
    [['4', '4'], 'key.itemQuick'],
    [['D'], 'key.discard'],
    [['T'], 'key.chat'],
  ];
  for (const [caps, key] of rows) {
    const row = el('div');
    for (const c of caps) row.append(c === '…' ? '…' : el('kbd', '', c));
    row.append(el('span', '', t(key)));
    keys.append(row);
  }
  root.append(keys, el('p', 'hint', t('itemsHint')));
  const list = el('div', 'item-list');
  for (const code of ITEM_CODES) {
    const row = el('div', 'item-row');
    const txt = el('div');
    txt.append(el('b', '', t(`item.${code}`)), el('span', 'd', t(`item.${code}.d`)));
    row.append(itemChip(code, 30, { key: true }), txt);
    list.append(row);
  }
  root.append(list);
}

// ───────────────────────── a round ─────────────────────────

function clearTimers() {
  for (const id of S.timers) clearTimeout(id);
  S.timers = [];
}

function stopGame() {
  clearTimers();
  if (S.game) S.game.stop();
  input.releaseAll();
}

function resetRound() {
  stopGame();
  S.game = null;
  S.flush = null;
  S.dead.clear();
  S.fxUntil.clear();
  S.round.clear();
  S.deadAt = 0;
  S.armed = null;
  S.pick = null;
  clearTimeout(S.armTimer);
  S.myPlace = 0;
  S.fogSince = 0;
  fieldView.flashes = [];
  fieldView.locks = [];
  fieldView.particles = [];
  fieldView.poofs = [];
  fieldView.wipeAt = 0;
  $('#results').hidden = true;
  $('#stamp').hidden = true;
  $('#banner').hidden = true;
  $('#countdown').hidden = true;
  $('#field-wrap').className = 'field-wrap';
  $('#my-effects').replaceChildren();
    $('#my-fx').replaceChildren();
  stopConfetti();
}

function buildRivals(players) {
  const box = $('#rivals');
  box.replaceChildren();
  S.rivals.clear();
  for (const p of players) {
    if (p.id === S.id) continue;
    const card = el('div', 'rival');
    const head = el('div', 'rival-head');
    const nameEl = el('span', 'rival-name', p.name);
    head.append(el('span', 'slot-badge', String(p.slot)), nameEl);
    const canvas = el('canvas');
    const fxEl = el('div', 'rival-fx');
    const stampEl = el('div', 'rival-stamp');
    card.append(head, canvas, fxEl, stampEl);
    card.addEventListener('click', () => useItemOn(p.id));
    box.append(card);
    S.rivals.set(p.id, {
      id: p.id, slot: p.slot, el: card, nameEl, fxEl, stampEl, view: new FieldView(canvas),
      field: null, piece: null, deadAt: 0, place: 0, dirty: true, fxKey: '',
    });
  }
}

function startRound(msg) {
  resetRound();
  const players = S.room?.players ?? [];
  for (const p of players) S.round.set(p.id, { name: p.name, slot: p.slot });
  buildRivals(players);
  const mine = me();
  $('#my-slot').textContent = mine?.slot ?? '–';
  $('#my-name').textContent = mine?.name ?? S.name;
  $('#my-state').textContent = '';
  show('playing');
  logLine('big', t('log.start'));

  const game = new Game({ seed: msg.seed, salt: mine?.slot ?? 0, settings: msg.settings });
  S.game = game;
  S.flush = wireGame(game, send, { round: msg.round });
  hookGame(game);
  renderQueue();
  renderStats();
  drawNextQueue();

  // 3 · 2 · 1 · go
  const step = msg.startsIn / 3;
  for (let i = 0; i < 3; i++) {
    S.timers.push(setTimeout(() => {
      countdown(String(3 - i));
      play('count');
    }, i * step));
  }
  S.timers.push(setTimeout(() => {
    countdown(t('go'), true);
    play('go');
    game.start();
  }, msg.startsIn));
}

// Joined while a round is running: watch until the next one.
function watchRound() {
  resetRound();
  const living = S.room.players.filter((p) => p.alive);
  for (const p of living) S.round.set(p.id, { name: p.name, slot: p.slot });
  buildRivals(living);
  const mine = me();
  $('#my-slot').textContent = mine?.slot ?? '–';
  $('#my-name').textContent = mine?.name ?? S.name;
  $('#my-state').textContent = t('spectating');
  renderQueue();
  show('playing');
  logLine('sys', t('roundInProgress'));
}

function hookGame(game) {
  game.on('lock', ({ cells }) => {
    fieldView.lockFlash(cells, S.hardDrop, performance.now());
    play(S.hardDrop ? 'hard' : 'lock');
    if (S.hardDrop) bump('thud');
    S.hardDrop = false;
  });
  game.on('lines', ({ n, rows, collected }) => {
    fieldView.flashRows(rows, performance.now());
    play('line', n);
    if (collected.length) gotItems(collected, rows);
    renderStats();
  });
  game.on('spawn', drawNextQueue);
  game.on('inventory', renderQueue);
  game.on('level', () => {
    renderStats();
    play('level');
  });
  game.on('garbage', () => {
    play('garbage');
    zap('attack');
  });
  // Show what an item did to the field instead of letting blocks jump around unexplained.
  let before = game.field.slice();
  game.on('item', ({ code }) => {
    const now = performance.now();
    if (code === 'm' || code === 's' || code === 'g') {
      fieldView.wipe(now);
    } else if (code === 't' || code === 'd') {
      const gone = [];
      for (let i = 0; i < before.length; i++) {
        if (before[i] !== '.' && game.field[i] === '.') gone.push([i % COLS, Math.floor(i / COLS)]);
      }
      fieldView.poof(gone, now);
    } else if (code === 'c') {
      const gone = [];
      for (let x = 0; x < COLS; x++) if (before[(ROWS - 1) * COLS + x] !== '.') gone.push([x, ROWS - 1]);
      fieldView.poof(gone, now);
    }
  });
  game.on('field', () => {
    before = game.field.slice();
    $('#field-wrap').classList.toggle('danger', game.alive && stackHeight(game.field) >= 16);
  });
  game.on('effects', renderEffects);
  game.on('dead', () => {
    S.deadAt = performance.now();
    S.dead.add(S.id);
    input.releaseAll();
    play('dead');
    $('#field-wrap').className = 'field-wrap';
    $('#my-effects').replaceChildren();
    $('#my-fx').replaceChildren();
    showStamp();
  });
}

function showStamp(win = false) {
  const stamp = $('#stamp');
  stamp.className = win ? 'stamp win' : 'stamp';
  const box = el('div');
  box.textContent = win ? '★' : t('out');
  if (!win && S.myPlace) box.append(el('small', '', t('place', { n: S.myPlace })));
  stamp.replaceChildren(box);
  stamp.hidden = false;
}

function endRound(msg) {
  stopGame();
  const solo = S.round.size <= 1;
  const iWon = msg.winner === S.id && !solo;
  if (msg.winner && !solo) logLine('big', t('log.win', { name: nameOf(msg.winner) }));
  const wr = S.rivals.get(msg.winner);
  if (wr) wr.el.classList.add('winner');
  if (iWon) {
    showStamp(true);
    play('win');
    confetti();
  }
  $('#field-wrap').classList.remove('danger');

  $('#results-title').textContent = solo ? t('soloOver') : msg.winner ? t('winner', { name: nameOf(msg.winner) }) : t('noWinner');
  const list = $('#ranking');
  list.replaceChildren();
  msg.ranking.forEach((id, i) => {
    const li = el('li');
    li.style.animationDelay = `${i * 70}ms`;
    li.append(el('span', 'pos', t('place', { n: i + 1 })), el('span', 'nm', nameOf(id)));
    if (id === S.id) li.append(el('span', 'tag you', t('you')));
    list.append(li);
  });
  if (solo && S.game) {
    const li = el('li');
    li.append(el('span', 'nm', `${t('lines')}: ${S.game.lines} · ${t('level')}: ${S.game.level}`));
    list.replaceChildren(li);
  }
  S.phase = 'results';
  updateResultsButtons();
  S.timers.push(setTimeout(() => {
    if (S.phase === 'results') $('#results').hidden = false;
  }, 1100));
}

function updateResultsButtons() {
  const host = isHost();
  $('#btn-again').hidden = !host;
  const hostName = S.room?.players.find((p) => p.id === S.room.hostId)?.name ?? '';
  $('#results-waiting').textContent = host ? '' : t('waitingHost', { name: hostName });
}

$('#btn-again').addEventListener('click', () => send({ t: 'start' }));
$('#btn-lobby').addEventListener('click', () => {
  $('#results').hidden = true;
  stopConfetti();
  show('lobby');
  loadInvite();
  renderLobby();
});

// ───────────────────────── items ─────────────────────────

// How items are used: press a player's number, then the item's letter ("4 S" = Swap on player 4).
// The same number twice fires the oldest item. With the mouse: click an item, then a field.

function canPlay() {
  const g = S.game;
  return !!g && g.alive && g.running;
}

function isTarget(id) {
  return S.round.has(id) && !S.dead.has(id);
}

// code: which item; left out, it is the one picked in the rack, or the oldest.
function useItemOn(id, code) {
  if (!canPlay()) return;
  const g = S.game;
  const use = code ?? currentPick();
  if (!use || !g.inventory.includes(use) || !isTarget(id)) {
    nope();
    return;
  }
  g.takeItem(use);
  S.flush.send({ t: 'item', code: use, target: id });
  play('itemUse');
}

function currentPick() {
  const inv = S.game?.inventory ?? [];
  if (S.pick && !inv.includes(S.pick)) S.pick = null;
  return S.pick ?? inv[0] ?? null;
}

function discardItem() {
  if (!canPlay()) return;
  const code = currentPick();
  if (code && S.game.takeItem(code)) play('discard');
}

function arm(slot) {
  if (!canPlay()) return;
  const p = S.room?.players.find((q) => q.slot === slot);
  if (!p || !isTarget(p.id)) {
    nope();
    return;
  }
  if (S.armed === p.id) {
    disarm();
    useItemOn(p.id, S.game.inventory[0]);
    return;
  }
  S.armed = p.id;
  clearTimeout(S.armTimer);
  S.armTimer = setTimeout(disarm, 3000);
  showArmed();
  play('move');
}

function disarm() {
  if (!S.armed) return;
  S.armed = null;
  clearTimeout(S.armTimer);
  showArmed();
}

function showArmed() {
  for (const r of S.rivals.values()) r.el.classList.toggle('armed', r.id === S.armed);
  $('#field-wrap').classList.toggle('armed', S.armed === S.id);
  renderQueue();
}

// While a player is armed, the next letter is the item to use on them.
function interceptKey(e) {
  if (!S.armed) return false;
  if (e.key === 'Escape') {
    disarm();
    return true;
  }
  const letter = e.key.length === 1 ? e.key.toLowerCase() : '';
  if (!/^[a-z]$/.test(letter)) return false;
  const target = S.armed;
  disarm();
  if (ITEMS[letter]) useItemOn(target, letter);
  else nope();
  return true;
}

function nope() {
  play('nope');
  const q = $('#queue');
  q.classList.remove('nope');
  void q.offsetWidth;
  q.classList.add('nope');
}

// The cheat sheet beside the field: every item's letter and what it does. The ones you hold light up.
function renderLegend() {
  const inv = S.game?.inventory ?? [];
  const box = $('#legend');
  box.replaceChildren();
  for (const code of ITEM_CODES) {
    const row = el('div', `legend-row ${ITEMS[code].kind}${inv.includes(code) ? ' have' : ''}`);
    row.title = t(`item.${code}.d`);
    row.append(el('kbd', '', code.toUpperCase()), el('b', '', t(`item.${code}`)), el('span', '', t(`item.${code}.s`)));
    box.append(row);
  }
}

// The rack: one tile per kind of item held, with its letter and how many.
function renderQueue() {
  renderLegend();
  const inv = S.game?.inventory ?? [];
  const rack = $('#queue-items');
  const hint = $('#queue-hint');
  rack.replaceChildren();
  hint.replaceChildren();
  const has = inv.length > 0;
  $('#btn-on-me').disabled = !has;
  $('#btn-discard').disabled = !has;
  $('#queue').classList.toggle('arming', !!S.armed);
  if (!has) {
    rack.append(el('span', 'empty', t('queueEmpty')));
    return;
  }
  const counts = new Map();
  for (const c of inv) counts.set(c, (counts.get(c) ?? 0) + 1);
  const picked = currentPick();
  for (const [code, count] of counts) {
    const b = el('button', `rack-item${code === picked ? ' on' : ''}`);
    b.type = 'button';
    b.title = `${t(`item.${code}`)} — ${t(`item.${code}.d`)}`;
    b.append(itemChip(code, 30, { key: true, count }));
    b.addEventListener('click', () => {
      S.pick = code;
      renderQueue();
    });
    rack.append(b);
  }
  if (S.armed) {
    hint.append(el('b', 'arming', t('armed', { name: nameOf(S.armed) })));
  } else {
    hint.append(el('b', '', t(`item.${picked}`)), el('span', 'd', t(`item.${picked}.s`)));
  }
}

$('#btn-on-me').addEventListener('click', () => useItemOn(S.id));
$('#btn-discard').addEventListener('click', discardItem);

function renderEffects() {
  const g = S.game;
  const box = $('#my-effects');
  const pills = $('#my-fx');
  box.replaceChildren();
  pills.replaceChildren();
  const wrap = $('#field-wrap');
  for (const code of ITEM_CODES) {
    const def = ITEMS[code];
    if (!def.duration) continue;
    const on = !!g && g.alive && g.effects[def.id] > 0;
    wrap.classList.toggle(`fx-${def.id}`, on);
    if (!on) continue;
    const row = el('div', `effect ${def.kind}`);
    const bar = el('i');
    bar.dataset.fx = def.id;
    row.append(itemChip(code, 22), el('span', '', t(`item.${code}`)), bar);
    box.append(row);
    // the same thing right above the field, with the seconds left
    const pill = el('span', `fx-pill ${def.kind}`);
    const secs = el('b');
    secs.dataset.fxsec = def.id;
    secs.textContent = `${Math.ceil(g.effects[def.id] / 1000)}s`;
    pill.append(itemChip(code, 18), el('span', '', t(`item.${code}.fx`)), secs);
    pills.append(pill);
  }
  if (g && g.effects.fog > 0) {
    if (!S.fogSince) S.fogSince = performance.now();
  } else {
    S.fogSince = 0;
  }
}

function renderStats() {
  $('#stat-level').textContent = S.game?.level ?? 1;
  $('#stat-lines').textContent = S.game?.lines ?? 0;
}

function drawNextQueue() {
  if (S.game) drawNext($('#next'), S.game.next.slice(0, S.nextCount ?? 3), S.nextCell ?? 18);
}

// ───────────────────────── juice ─────────────────────────

function banner(kind, title, sub, code) {
  const b = $('#banner');
  b.className = `banner ${kind}`;
  b.replaceChildren();
  if (code) b.append(itemChip(code, 26));
  const txt = el('div');
  txt.append(title);
  if (sub) txt.append(el('small', '', sub));
  b.append(txt);
  b.hidden = false;
  b.style.animation = 'none';
  void b.offsetWidth;
  b.style.animation = '';
  clearTimeout(banner.timer);
  banner.timer = setTimeout(() => (b.hidden = true), 1500);
}

function countdown(text, last = false) {
  const c = $('#countdown');
  c.replaceChildren(el('span', '', text));
  c.hidden = false;
  clearTimeout(countdown.timer);
  if (last) countdown.timer = setTimeout(() => (c.hidden = true), 900);
}

// A glow around my field: something landed on me. The field itself does not move.
function zap(kind) {
  const wrap = $('#field-wrap');
  wrap.classList.remove('zap-attack', 'zap-boost', 'zap-blocked');
  void wrap.offsetWidth;
  wrap.classList.add(`zap-${kind}`);
}

function bump(cls) {
  const wrap = $('#field-wrap');
  wrap.classList.remove('hit', 'thud');
  void wrap.offsetWidth;
  wrap.classList.add(cls);
}

function anchorOf(id) {
  if (id === S.id) return $('#field-wrap');
  return S.rivals.get(id)?.el ?? null;
}

function strike(id, blocked) {
  const r = S.rivals.get(id);
  if (!r) return;
  r.el.classList.remove('struck');
  void r.el.offsetWidth;
  if (!blocked) r.el.classList.add('struck');
}

// You just banked items: they fly from the cleared row into the rack, and a tag says what you got.
function gotItems(codes, rows) {
  const field = $('#field-wrap').getBoundingClientRect();
  const y = field.top + 6 + (rows[rows.length - 1] + 0.5) * fieldView.cell - 17;
  const rack = $('#queue');
  codes.slice(0, 6).forEach((code, i) => {
    const chip = itemChip(code, 34);
    chip.classList.add('fly');
    const x = field.left + field.width * (0.2 + 0.6 * Math.random()) - 17;
    flyFrom(x, y, rack, chip, 120 + i * 90, () => {
      play('itemGet');
      rack.classList.remove('got');
      void rack.offsetWidth;
      rack.classList.add('got');
    });
  });
  const title = codes.length === 1 ? t('got', { item: t(`item.${codes[0]}`) }) : t('gotMany', { n: codes.length });
  const keys = [...new Set(codes)].map((c) => c.toUpperCase()).join(' · ');
  banner('got', title, t('gotHint', { key: keys }), codes[0]);
}

function flyFrom(x0, y0, toEl, node, delay, done) {
  if (document.hidden || !node.animate) {
    done?.();
    return;
  }
  const b = toEl.getBoundingClientRect();
  const x1 = b.left + b.width / 2 - 17;
  const y1 = b.top + 20;
  $('#fly-layer').append(node);
  const anim = node.animate(
    [
      { transform: `translate(${x0}px, ${y0}px) scale(0.5)`, opacity: 0 },
      { transform: `translate(${x0}px, ${y0 - 40}px) scale(1.9)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${x1}px, ${y1}px) scale(1)`, opacity: 1 },
    ],
    { duration: 650, delay, easing: 'ease-in-out', fill: 'backwards' },
  );
  anim.onfinish = () => {
    node.remove();
    done?.();
  };
}

// Throws a little node from one player's field to another's.
function fly(fromEl, toEl, node, delay = 0, done) {
  if (!fromEl || !toEl || document.hidden || !node.animate) {
    done?.();
    return;
  }
  const a = fromEl.getBoundingClientRect();
  const b = toEl.getBoundingClientRect();
  const x0 = a.left + a.width / 2 - 17;
  const y0 = a.top + a.height * 0.4;
  const x1 = b.left + b.width / 2 - 17;
  const y1 = b.top + b.height * 0.4;
  const same = fromEl === toEl;
  $('#fly-layer').append(node);
  const frames = same
    ? [
        { transform: `translate(${x0}px, ${y0 + 60}px) scale(0.4)`, opacity: 0 },
        { transform: `translate(${x0}px, ${y0}px) scale(1.8)`, opacity: 1, offset: 0.5 },
        { transform: `translate(${x0}px, ${y0 - 30}px) scale(1.2)`, opacity: 0 },
      ]
    : [
        { transform: `translate(${x0}px, ${y0}px) scale(0.6) rotate(0deg)` },
        { transform: `translate(${(x0 + x1) / 2}px, ${Math.min(y0, y1) - 90}px) scale(1.5) rotate(180deg)`, offset: 0.5 },
        { transform: `translate(${x1}px, ${y1}px) scale(0.9) rotate(360deg)` },
      ];
  const anim = node.animate(frames, { duration: same ? 520 : 460, delay, easing: 'ease-in-out', fill: 'backwards' });
  anim.onfinish = () => {
    node.remove();
    done?.();
  };
}

let confettiRaf = 0;
function confetti() {
  const canvas = $('#confetti');
  const g = canvas.getContext('2d');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const colors = Object.values(PALETTE).slice(0, 7);
  const bits = Array.from({ length: 180 }, () => ({
    x: Math.random() * canvas.width,
    y: -Math.random() * canvas.height * 0.6,
    vx: (Math.random() - 0.5) * 3,
    vy: 2 + Math.random() * 4,
    s: 6 + Math.random() * 8,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    c: colors[Math.floor(Math.random() * colors.length)],
  }));
  const until = performance.now() + 4500;
  cancelAnimationFrame(confettiRaf);
  const frame = (now) => {
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (now > until) return;
    for (const b of bits) {
      b.x += b.vx;
      b.y += b.vy;
      b.r += b.vr;
      g.save();
      g.translate(b.x, b.y);
      g.rotate(b.r);
      g.fillStyle = b.c;
      g.fillRect(-b.s / 2, -b.s / 2, b.s, b.s * 0.6);
      g.restore();
    }
    confettiRaf = requestAnimationFrame(frame);
  };
  confettiRaf = requestAnimationFrame(frame);
}
function stopConfetti() {
  cancelAnimationFrame(confettiRaf);
  const canvas = $('#confetti');
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}

// ───────────────────────── input ─────────────────────────

const input = createInput((action, repeat) => {
  unlockAudio();
  if (Array.isArray(action)) {
    arm(action[1]);
    return;
  }
  if (action === 'chat') {
    if (S.phase !== 'login' && !$('#log').hidden) $('#chat-input').focus();
    return;
  }
  const g = S.game;
  if (!g || !g.running || !g.alive) return;
  switch (action) {
    case 'left':
    case 'right':
      if (g.move(action === 'left' ? -1 : 1)) play('move');
      break;
    case 'soft':
      g.softDrop();
      break;
    case 'cw':
    case 'ccw':
      if (g.rotate(action === 'cw' ? 1 : -1)) {
        play('rotate');
      } else {
        play('nope');
        // say why, so a jam never feels like a broken key
        if (g.effects.jam > 0 && performance.now() - (S.jamToldAt ?? 0) > 1300) {
          S.jamToldAt = performance.now();
          banner('attack', t('item.k'), t('jamHint', { s: Math.ceil(g.effects.jam / 1000) }), 'k');
          zap('attack');
        }
      }
      break;
    case 'hard':
      S.hardDrop = true;
      if (!g.hardDrop()) S.hardDrop = false;
      break;
    case 'discard':
      if (!repeat) discardItem();
      break;
  }
}, interceptKey);
input.bindButtons($('#touchpad'));

// ───────────────────────── layout + frame loop ─────────────────────────

function layout() {
  const W = innerWidth;
  const H = innerHeight;
  const r = S.rivals.size;
  const narrow = W <= 760;
  let cell;
  let mini;
  let rcols;
  if (narrow) {
    // Phone: the field gets all the height left by what is stacked with it (measured), and
    // leaves a column at least 112px wide on the right for next piece, stats and rivals.
    const headH = $('.me-head').offsetHeight;
    const queueH = $('#queue').offsetHeight;
    const padH = $('#touchpad').offsetHeight;
    const chrome = $('.topbar').offsetHeight + headH + queueH + 6 + 6 + 12 + (padH ? padH + 8 : 0) + 8 + 4;
    cell = Math.min(Math.floor((H - chrome) / ROWS), Math.floor((W - 16 - 8 - 112 - 12) / COLS));
    cell = clamp(cell, 10, 34);
    const sideW = W - 16 - 8 - (cell * COLS + 12);
    const sideH = headH + 6 + cell * ROWS + 12 + 6 + queueH - 96 - 8;
    let best = 0;
    rcols = 1;
    for (let rc = 1; rc <= Math.min(2, Math.max(r, 1)); rc++) {
      const rows = Math.ceil(Math.max(r, 1) / rc);
      const byW = Math.floor((sideW - rc * 10 - (rc - 1) * 6) / (rc * COLS));
      const byH = Math.floor((sideH - rows * 30 - (rows - 1) * 6) / (rows * ROWS));
      const m = Math.min(byW, byH);
      if (m > best) {
        best = m;
        rcols = rc;
      }
    }
    mini = clamp(best, 3, 12);
  } else {
    // everything stacked in my column besides the field itself, measured rather than guessed
    const chrome = $('.topbar').offsetHeight + $('.me-head').offsetHeight + $('#queue').offsetHeight + 4 + 10 + 10 + 12 + 16;
    cell = clamp(Math.floor((H - chrome) / ROWS), 14, 42);
    const fieldH = cell * ROWS + 12;
    const logW = W > 1180 ? 300 + 16 : 0;
    const availW = W - 36 - (W > 1180 ? 230 : 200) - 16 - (cell * COLS + 12) - 16 - logW;
    let best = 0;
    rcols = 1;
    for (let rc = 1; rc <= Math.min(3, Math.max(r, 1)); rc++) {
      const rows = Math.ceil(Math.max(r, 1) / rc);
      const byW = Math.floor((availW - rc * 20 - (rc - 1) * 12) / (rc * COLS));
      const byH = Math.floor((fieldH + 110 - rows * 46 - (rows - 1) * 12) / (rows * ROWS));
      const m = Math.min(byW, byH);
      if (m > best) {
        best = m;
        rcols = rc;
      }
    }
    mini = clamp(best, 4, 22);
  }
  const root = document.documentElement.style;
  fieldView.resize(cell);
  root.setProperty('--cell', `${fieldView.cell}px`);
  root.setProperty('--mini', `${mini}px`);
  root.setProperty('--rcols', rcols);
  for (const rv of S.rivals.values()) {
    rv.view.resize(mini);
    rv.dirty = true;
  }
  S.nextCell = narrow ? 9 : clamp(Math.round(cell * 0.62), 12, 22);
  S.nextCount = narrow ? 2 : 3;
  drawNextQueue();
}
window.addEventListener('resize', layout);

let lastFrame = performance.now();
let lastFxRefresh = 0;

function frame(now) {
  const dt = now - lastFrame;
  lastFrame = now;
  if (S.phase === 'playing' || S.phase === 'results') {
    const g = S.game;
    if (g && g.running) {
      input.tick(dt);
      g.update(dt);
      S.flush?.();
    }
    drawMine(now);
    for (const r of S.rivals.values()) {
      const dying = r.deadAt && now - r.deadAt < 900;
      const fogLeft = r.deadAt ? 0 : (S.fxUntil.get(r.id)?.fog ?? 0) - now;
      if (!r.dirty && !dying && fogLeft <= 0) continue;
      r.dirty = fogLeft > 0; // one more frame after the fog lifts, to clear it
      const fog = fogLeft > 0 ? Math.min(1, fogLeft / 300) * 0.9 : 0;
      r.view.draw({ field: r.field, active: r.piece, deadAt: r.deadAt, fog }, now);
    }
    if (now - lastFxRefresh > 150) {
      lastFxRefresh = now;
      refreshTimedFx(now);
    }
  }
  requestAnimationFrame(frame);
}

function drawMine(now) {
  const g = S.game;
  let fog = 0;
  if (g && g.effects.fog > 0 && g.alive) {
    fog = Math.min(1, (now - (S.fogSince || now)) / 250, g.effects.fog / 300);
  }
  fieldView.draw(
    {
      field: g?.field ?? null,
      active: g?.active ?? null,
      ghostY: g?.active ? g.ghostY() : null,
      fog,
      deadAt: S.deadAt,
      jam: !!g && g.alive && g.effects.jam > 0,
      turbo: !!g && g.alive && g.effects.turbo > 0,
      grid: true,
    },
    now,
  );
}

// Countdown bars on my effects, and the little effect chips on rival cards.
function refreshTimedFx(now) {
  const g = S.game;
  if (g) {
    for (const secs of document.querySelectorAll('#my-fx [data-fxsec]')) {
      secs.textContent = `${Math.ceil(g.effects[secs.dataset.fxsec] / 1000)}s`;
    }
    for (const bar of document.querySelectorAll('#my-effects i')) {
      const id = bar.dataset.fx;
      const code = ITEM_CODES.find((c) => ITEMS[c].id === id);
      bar.style.width = `${clamp((g.effects[id] / ITEMS[code].duration) * 100, 0, 100)}%`;
    }
  }
  for (const r of S.rivals.values()) {
    const fx = S.fxUntil.get(r.id) ?? {};
    const active = r.deadAt ? [] : ITEM_CODES.filter((c) => ITEMS[c].duration && fx[ITEMS[c].id] > now);
    const key = active.join('');
    if (key === r.fxKey) continue;
    r.fxKey = key;
    r.fxEl.replaceChildren(...active.map((c) => itemChip(c, 20)));
    r.el.classList.toggle('shielded', active.includes('h'));
    r.el.classList.toggle('fx-fog', active.includes('f'));
    r.el.classList.toggle('fx-turbo', active.includes('u'));
    r.el.classList.toggle('fx-jam', active.includes('k'));
  }
}

// rAF stops in a hidden tab; keep the game honest there with a plain timer.
setInterval(() => {
  const g = S.game;
  if (document.hidden && g && g.running) {
    g.update(100);
    S.flush?.();
  }
}, 100);

// ───────────────────────── boot ─────────────────────────

function buildLogo() {
  const logo = $('#logo');
  [...'LANslide'].forEach((ch, i) => {
    const span = el('span', i >= 3 ? 's' : '', ch);
    span.style.animationDelay = `${i * 70}ms`;
    logo.append(span);
  });
}

function syncLangButtons() {
  for (const b of document.querySelectorAll('.lang button')) b.classList.toggle('on', b.dataset.lang === getLang());
}

for (const b of document.querySelectorAll('.lang button')) b.addEventListener('click', () => setLang(b.dataset.lang));

onLangChange(() => {
  syncLangButtons();
  renderHowto($('#howto-lobby'));
  renderHowto($('#howto-modal'));
  renderLobby();
  renderQueue();
  renderEffects();
  if (S.inviteUrls) loadInvite();
  updateResultsButtons();
});

$('#btn-help').addEventListener('click', () => ($('#help').hidden = false));
$('#btn-help-close').addEventListener('click', () => ($('#help').hidden = true));
$('#help').addEventListener('click', (e) => {
  if (e.target.id === 'help') e.target.hidden = true;
});
$('#btn-reconnect').addEventListener('click', () => location.reload());

const soundBtn = $('#btn-sound');
soundBtn.setAttribute('aria-pressed', String(soundEnabled()));
soundBtn.addEventListener('click', () => {
  setSound(!soundEnabled());
  soundBtn.setAttribute('aria-pressed', String(soundEnabled()));
  play('itemGet');
});

$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  unlockAudio();
  const name = cleanName($('#in-name').value);
  if (!name) {
    $('#login-error').textContent = t('error.badName');
    return;
  }
  S.name = name;
  const typed = $('#in-room').value.trim();
  S.roomName = typed ? cleanRoom(typed) : startRoom();
  $('#in-room').value = S.roomName;
  // Keep the room in the address bar, so a reload or a copied address leads back here.
  history.replaceState(null, '', roomQuery(S.roomName) || location.pathname);
  localStorage.setItem('lanslide.name', name);
  connect();
});

$('#room-hint').dataset.i18n = URL_ROOM ? 'roomHintInvited' : IS_LOCAL ? 'roomHintLan' : 'roomHintNew';
initLang();
applyStatic();
syncLangButtons();
buildLogo();
renderHowto($('#howto-lobby'));
renderHowto($('#howto-modal'));
renderQueue();
startBackdrop($('#backdrop'));
$('#in-name').value = localStorage.getItem('lanslide.name') ?? '';
$('#in-room').value = URL_ROOM ? cleanRoom(URL_ROOM) : startRoom();
requestAnimationFrame(frame);
