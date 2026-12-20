// All sound is synthesised with Web Audio: no files to load, works offline on a LAN.

let ctx = null;
let master = null;
let enabled = localStorage.getItem('lanslide.sound') !== 'off';

function ensure() {
  if (!enabled) return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, { to = freq, type = 'square', dur = 0.08, vol = 0.12, delay = 0 } = {}) {
  const c = ensure();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
}

function noise({ dur = 0.12, vol = 0.15, delay = 0, lowpass = 1200 } = {}) {
  const c = ensure();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = lowpass;
  const gain = c.createGain();
  gain.gain.value = vol;
  src.connect(filter).connect(gain).connect(master);
  src.start(t0);
}

const SCALE = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568];

const SOUNDS = {
  move: () => tone(210, { dur: 0.03, vol: 0.05 }),
  rotate: () => tone(420, { to: 560, type: 'triangle', dur: 0.05, vol: 0.09 }),
  nope: () => tone(140, { to: 100, dur: 0.09, vol: 0.08 }),
  lock: () => {
    tone(120, { to: 70, type: 'sine', dur: 0.09, vol: 0.2 });
  },
  hard: () => {
    tone(160, { to: 45, type: 'sine', dur: 0.14, vol: 0.3 });
    noise({ dur: 0.08, vol: 0.12, lowpass: 900 });
  },
  line: (n = 1) => {
    for (let i = 0; i < n + 1; i++) tone(SCALE[i], { type: 'triangle', dur: 0.12, vol: 0.14, delay: i * 0.055 });
    if (n >= 4) for (let i = 0; i < 4; i++) tone(SCALE[i + 2], { type: 'square', dur: 0.16, vol: 0.07, delay: 0.3 + i * 0.06 });
  },
  garbage: () => {
    tone(90, { to: 48, type: 'sawtooth', dur: 0.28, vol: 0.2 });
    noise({ dur: 0.22, vol: 0.18, lowpass: 500 });
  },
  itemGet: () => {
    tone(880, { type: 'triangle', dur: 0.07, vol: 0.12 });
    tone(1320, { type: 'triangle', dur: 0.1, vol: 0.12, delay: 0.07 });
  },
  itemUse: () => tone(280, { to: 1400, type: 'sawtooth', dur: 0.18, vol: 0.1 }),
  itemHit: () => {
    tone(700, { to: 140, type: 'square', dur: 0.32, vol: 0.13 });
    noise({ dur: 0.15, vol: 0.1, lowpass: 2000 });
  },
  boost: () => {
    tone(440, { to: 880, type: 'triangle', dur: 0.14, vol: 0.13 });
    tone(660, { to: 1320, type: 'triangle', dur: 0.16, vol: 0.1, delay: 0.08 });
  },
  blocked: () => {
    tone(1500, { to: 1900, type: 'triangle', dur: 0.2, vol: 0.12 });
    tone(2250, { type: 'sine', dur: 0.3, vol: 0.06, delay: 0.02 });
  },
  discard: () => tone(300, { to: 160, type: 'triangle', dur: 0.08, vol: 0.08 }),
  level: () => {
    tone(660, { type: 'square', dur: 0.08, vol: 0.08 });
    tone(990, { type: 'square', dur: 0.14, vol: 0.08, delay: 0.09 });
  },
  count: () => tone(440, { type: 'square', dur: 0.12, vol: 0.12 }),
  go: () => tone(880, { type: 'square', dur: 0.35, vol: 0.14 }),
  dead: () => {
    tone(420, { to: 50, type: 'sawtooth', dur: 0.9, vol: 0.16 });
    noise({ dur: 0.5, vol: 0.12, lowpass: 600, delay: 0.1 });
  },
  out: () => tone(300, { to: 120, type: 'triangle', dur: 0.25, vol: 0.08 }),
  win: () => {
    [0, 1, 2, 3, 2, 3, 5].forEach((n, i) => tone(SCALE[n], { type: 'square', dur: 0.16, vol: 0.1, delay: i * 0.1 }));
  },
  chat: () => tone(1050, { type: 'sine', dur: 0.05, vol: 0.05 }),
  join: () => tone(520, { to: 780, type: 'sine', dur: 0.12, vol: 0.07 }),
};

export function play(name, arg) {
  if (!enabled) return;
  try {
    SOUNDS[name]?.(arg);
  } catch {
    // audio is decoration; never let it break the game
  }
}

export function soundEnabled() {
  return enabled;
}

export function setSound(on) {
  enabled = on;
  localStorage.setItem('lanslide.sound', on ? 'on' : 'off');
  if (on) ensure();
}

// Browsers only allow audio after a user gesture.
export function unlockAudio() {
  ensure();
}
