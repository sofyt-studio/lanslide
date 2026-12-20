import { COLS, ROWS, EMPTY } from '../shared/constants.js';
import { SHAPES, BOX } from '../shared/pieces.js';
import { ITEMS } from '../shared/items.js';
import { isItemCell } from '../shared/field.js';
import { drawIcon, itemColor } from './icons.js';

export const PALETTE = {
  I: '#ff5d73',
  O: '#7cf29c',
  T: '#ffc94d',
  S: '#5cc8ff',
  Z: '#c084fc',
  J: '#ff8a3d',
  L: '#3df0d0',
  X: '#5a6080',
};
const TILE = '#f6f3ff';

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(amt >= 0 ? v + (255 - v) * amt : v * (1 + amt))));
  return `rgb(${ch(n >> 16)}, ${ch((n >> 8) & 255)}, ${ch(n & 255)})`;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
}

// ---- block sprites, cached per (code, pixel size) ----

const sprites = new Map();

function sprite(code, px) {
  const key = code + px;
  let s = sprites.get(key);
  if (s) return s;
  s = document.createElement('canvas');
  s.width = s.height = px;
  const g = s.getContext('2d');
  const big = px >= 18;
  const gap = big ? Math.max(1, px * 0.04) : 0.5;
  const size = px - gap * 2;
  const r = big ? size * 0.22 : size * 0.18;

  if (isItemCell(code) && ITEMS[code]) {
    const col = itemColor(code);
    roundRect(g, gap, gap, size, size, r);
    g.fillStyle = TILE;
    g.fill();
    if (big) {
      g.lineWidth = Math.max(1.5, px * 0.07);
      g.strokeStyle = col;
      roundRect(g, gap + g.lineWidth / 2, gap + g.lineWidth / 2, size - g.lineWidth, size - g.lineWidth, r * 0.8);
      g.stroke();
      const pad = px * 0.2;
      drawIcon(g, code, pad, pad, px - pad * 2, col, TILE);
    } else {
      g.fillStyle = col;
      const d = size * 0.42;
      roundRect(g, gap + (size - d) / 2, gap + (size - d) / 2, d, d, d * 0.3);
      g.fill();
    }
  } else {
    const base = PALETTE[code] ?? PALETTE.X;
    const grad = g.createLinearGradient(0, gap, 0, gap + size);
    grad.addColorStop(0, shade(base, 0.22));
    grad.addColorStop(0.55, base);
    grad.addColorStop(1, shade(base, -0.28));
    roundRect(g, gap, gap, size, size, r);
    g.fillStyle = grad;
    g.fill();
    if (big) {
      // soft top shine and a darker inner foot, so blocks read as chunky tiles
      g.fillStyle = 'rgba(255,255,255,0.34)';
      roundRect(g, gap + size * 0.14, gap + size * 0.1, size * 0.72, size * 0.2, size * 0.1);
      g.fill();
      g.fillStyle = 'rgba(0,0,0,0.16)';
      roundRect(g, gap + size * 0.14, gap + size * 0.76, size * 0.72, size * 0.12, size * 0.06);
      g.fill();
    }
  }
  sprites.set(key, s);
  return s;
}

// ---- a canvas that shows one player's field ----

export class FieldView {
  constructor(canvas, { fx = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.fx = fx;
    this.cell = 0;
    this.px = 0;
    this.dpr = 1;
    this.flashes = []; // { rows, t0 }
    this.locks = []; // { cells, t0, hard }
    this.particles = [];
    this.poofs = []; // { cells, t0 } blocks that an item just removed
    this.wipeAt = 0; // the whole field was rearranged
    this.fogCanvas = null;
    this.clouds = null;
  }

  // cell: CSS pixels per cell
  resize(cell) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const px = Math.max(2, Math.round(cell * dpr));
    if (px === this.px) return;
    this.px = px;
    this.dpr = dpr;
    this.cell = px / dpr;
    this.canvas.width = px * COLS;
    this.canvas.height = px * ROWS;
    this.canvas.style.width = `${this.cell * COLS}px`;
    this.canvas.style.height = `${this.cell * ROWS}px`;
    this.fogCanvas = null;
    this.clouds = null;
  }

  flashRows(rows, now) {
    this.flashes.push({ rows, t0: now });
    for (const y of rows) {
      for (let i = 0; i < 16; i++) {
        this.particles.push({
          x: Math.random() * COLS * this.px,
          y: (y + 0.5) * this.px,
          vx: (Math.random() - 0.5) * 0.5 * this.px,
          vy: (-Math.random() * 0.45 - 0.05) * this.px,
          life: 1,
          size: (0.12 + Math.random() * 0.2) * this.px,
          color: Object.values(PALETTE)[Math.floor(Math.random() * 7)],
        });
      }
    }
  }

  poof(cells, now) {
    this.poofs.push({ cells, t0: now });
  }

  wipe(now) {
    this.wipeAt = now;
  }

  lockFlash(cells, hard, now) {
    this.locks.push({ cells, hard, t0: now });
  }

  // state: { field, active: {type, rot, x, y} | null, ghostY, fog: 0..1, deadAt, grid }
  draw(state, now) {
    const g = this.ctx;
    const px = this.px;
    const W = px * COLS;
    const H = px * ROWS;
    g.clearRect(0, 0, W, H);

    if (state.grid) {
      g.fillStyle = 'rgba(255,255,255,0.035)';
      for (let x = 1; x < COLS; x++) g.fillRect(x * px - 0.5, 0, 1, H);
      for (let y = 1; y < ROWS; y++) g.fillRect(0, y * px - 0.5, W, 1);
    }

    const field = state.field;
    const ash = state.deadAt ? Math.floor((now - state.deadAt) / 28) : -1;
    if (field) {
      for (let y = 0; y < ROWS; y++) {
        const dead = ash >= 0 && ROWS - 1 - y <= ash;
        for (let x = 0; x < COLS; x++) {
          const c = field[y * COLS + x];
          if (c === EMPTY) continue;
          g.drawImage(sprite(dead ? 'X' : c, px), x * px, y * px);
        }
      }
    }

    const a = state.active;
    if (a) {
      const shape = SHAPES[a.type][a.rot];
      if (state.ghostY != null && state.ghostY !== a.y) {
        g.strokeStyle = PALETTE[a.type];
        g.globalAlpha = 0.55;
        g.lineWidth = Math.max(1, px * 0.07);
        for (const [cx, cy] of shape) {
          const y = state.ghostY + cy;
          if (y < 0) continue;
          roundRect(g, (a.x + cx) * px + px * 0.1, y * px + px * 0.1, px * 0.8, px * 0.8, px * 0.18);
          g.stroke();
        }
        g.globalAlpha = 1;
      }
      for (const [cx, cy] of shape) {
        if (a.y + cy < 0) continue;
        g.drawImage(sprite(a.type, px), (a.x + cx) * px, (a.y + cy) * px);
      }
      // Turbo: amber speed streaks trail above the piece.
      if (state.turbo) {
        for (const [cx, cy] of shape) {
          const x = (a.x + cx) * px;
          const y = (a.y + cy) * px;
          const streak = g.createLinearGradient(0, y - px * 3, 0, y);
          streak.addColorStop(0, 'rgba(255, 201, 77, 0)');
          streak.addColorStop(1, 'rgba(255, 201, 77, 0.5)');
          g.fillStyle = streak;
          g.fillRect(x + px * 0.22, y - px * 3, px * 0.56, px * 3);
          g.strokeStyle = '#ffc94d';
          g.lineWidth = Math.max(1.5, px * 0.09);
          roundRect(g, x + 1, y + 1, px - 2, px - 2, px * 0.2);
          g.stroke();
        }
      }
      // Jammed: the piece wears a padlock on every block, so it is obvious why it will not turn.
      if (state.jam) {
        for (const [cx, cy] of shape) {
          if (a.y + cy < 0) continue;
          const x = (a.x + cx) * px;
          const y = (a.y + cy) * px;
          g.fillStyle = 'rgba(38, 14, 64, 0.62)';
          roundRect(g, x + 1, y + 1, px - 2, px - 2, px * 0.2);
          g.fill();
          drawIcon(g, 'k', x + px * 0.2, y + px * 0.2, px * 0.6, '#fff');
        }
      }
    }

    if (this.fx) this.drawFx(g, now, W);
    if (state.fog > 0) this.drawFog(g, state, W, H, now);
  }

  drawFx(g, now, W) {
    const px = this.px;

    // pieces that just landed: a white pop, plus streaks above a hard drop
    this.locks = this.locks.filter((l) => now - l.t0 < 180);
    for (const l of this.locks) {
      const k = 1 - (now - l.t0) / 180;
      for (const [x, y] of l.cells) {
        if (y < 0) continue;
        g.fillStyle = `rgba(255,255,255,${0.55 * k})`;
        roundRect(g, x * px + 1, y * px + 1, px - 2, px - 2, px * 0.2);
        g.fill();
        if (l.hard) {
          const grad = g.createLinearGradient(0, (y - 6) * px, 0, y * px);
          grad.addColorStop(0, 'rgba(255,255,255,0)');
          grad.addColorStop(1, `rgba(255,255,255,${0.22 * k})`);
          g.fillStyle = grad;
          g.fillRect(x * px + px * 0.15, (y - 6) * px, px * 0.7, 6 * px);
        }
      }
    }

    // cleared rows: a bright bar that collapses
    this.flashes = this.flashes.filter((f) => now - f.t0 < 320);
    for (const f of this.flashes) {
      const k = 1 - (now - f.t0) / 320;
      g.fillStyle = `rgba(255,255,255,${0.9 * k})`;
      for (const y of f.rows) {
        const h = px * k;
        g.fillRect(0, y * px + (px - h) / 2, W, h);
      }
    }

    // blocks an item took away shrink out instead of just vanishing
    this.poofs = this.poofs.filter((p) => now - p.t0 < 420);
    for (const p of this.poofs) {
      const k = 1 - (now - p.t0) / 420;
      const s = px * (0.3 + 0.6 * k);
      g.fillStyle = `rgba(255,255,255,${0.85 * k})`;
      for (const [x, y] of p.cells) {
        roundRect(g, x * px + (px - s) / 2, y * px + (px - s) / 2, s, s, s * 0.25);
        g.fill();
      }
    }

    // a soft white wash when the whole field was rearranged (magnet, swap, gravity)
    if (this.wipeAt && now - this.wipeAt < 360) {
      const k = 1 - (now - this.wipeAt) / 360;
      g.fillStyle = `rgba(255,255,255,${0.45 * k * k})`;
      g.fillRect(0, 0, W, px * ROWS);
    }

    if (this.particles.length) {
      for (const p of this.particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += px * 0.035;
        p.life -= 0.028;
        if (p.life <= 0) continue;
        g.globalAlpha = Math.max(0, p.life);
        g.fillStyle = p.color;
        g.fillRect(p.x, p.y, p.size, p.size);
      }
      g.globalAlpha = 1;
      this.particles = this.particles.filter((p) => p.life > 0);
    }
  }

  // Fog: pale mist drifts over the field, with a clear window around the piece in play.
  drawFog(g, state, W, H, now) {
    if (!this.fogCanvas) {
      this.fogCanvas = document.createElement('canvas');
      this.fogCanvas.width = W;
      this.fogCanvas.height = H;
      // one strip of soft clouds, drawn twice side by side so it can scroll forever
      this.clouds = document.createElement('canvas');
      this.clouds.width = W;
      this.clouds.height = H;
      const c = this.clouds.getContext('2d');
      for (let i = 0; i < 26; i++) {
        const x = Math.random() * W;
        const y = Math.random() * H;
        const r = (0.18 + Math.random() * 0.3) * W;
        for (const dx of [-W, 0, W]) {
          const puff = c.createRadialGradient(x + dx, y, 0, x + dx, y, r);
          puff.addColorStop(0, 'rgba(226, 232, 255, 0.34)');
          puff.addColorStop(1, 'rgba(226, 232, 255, 0)');
          c.fillStyle = puff;
          c.fillRect(x + dx - r, y - r, r * 2, r * 2);
        }
      }
    }
    const f = this.fogCanvas.getContext('2d');
    f.globalCompositeOperation = 'source-over';
    f.clearRect(0, 0, W, H);
    f.fillStyle = '#5f678f';
    f.fillRect(0, 0, W, H);
    const drift = ((now || 0) * 0.02 * this.dpr) % W;
    f.drawImage(this.clouds, -drift, 0);
    f.drawImage(this.clouds, W - drift, 0);
    const a = state.active;
    if (a) {
      const cx = (a.x + BOX[a.type] / 2) * this.px;
      const cy = (a.y + BOX[a.type] / 2) * this.px;
      const r = this.px * 3.4;
      const hole = f.createRadialGradient(cx, cy, r * 0.35, cx, cy, r);
      hole.addColorStop(0, 'rgba(0,0,0,1)');
      hole.addColorStop(1, 'rgba(0,0,0,0)');
      f.globalCompositeOperation = 'destination-out';
      f.fillStyle = hole;
      f.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    g.globalAlpha = Math.min(1, state.fog) * 0.96;
    g.drawImage(this.fogCanvas, 0, 0);
    g.globalAlpha = 1;
  }
}

// Draws upcoming pieces stacked vertically into a small canvas.
export function drawNext(canvas, types, cell) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const px = Math.round(cell * dpr);
  const w = px * 5;
  const h = px * 3.2 * types.length;
  if (canvas.width !== w || canvas.height !== Math.round(h)) {
    canvas.width = w;
    canvas.height = Math.round(h);
    canvas.style.width = `${w / dpr}px`;
    canvas.style.height = `${Math.round(h) / dpr}px`;
  }
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, canvas.width, canvas.height);
  types.forEach((type, i) => {
    const shape = SHAPES[type][0];
    const xs = shape.map((c) => c[0]);
    const ys = shape.map((c) => c[1]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const bw = Math.max(...xs) - minX + 1;
    const bh = Math.max(...ys) - minY + 1;
    const scale = i === 0 ? 1 : 0.78;
    const s = Math.round(px * scale);
    const ox = (w - bw * s) / 2;
    const oy = i * px * 3.2 + (px * 3.2 - bh * s) / 2;
    g.globalAlpha = i === 0 ? 1 : 0.7;
    for (const [cx, cy] of shape) g.drawImage(sprite(type, s), ox + (cx - minX) * s, oy + (cy - minY) * s);
  });
  g.globalAlpha = 1;
}

// ---- slow drifting blocks behind everything ----

export function startBackdrop(canvas) {
  const g = canvas.getContext('2d');
  const types = Object.keys(SHAPES);
  let w = 0;
  let h = 0;
  let drifters = [];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function resize() {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
    const count = Math.round((w * h) / 90000);
    drifters = Array.from({ length: count }, () => spawn(true));
  }

  function spawn(anywhere) {
    const size = 14 + Math.random() * 30;
    return {
      type: types[Math.floor(Math.random() * types.length)],
      rot: Math.floor(Math.random() * 4),
      x: Math.random() * w,
      y: anywhere ? Math.random() * h : -size * 4,
      size,
      speed: 0.12 + (size / 44) * 0.35,
      alpha: 0.04 + (size / 44) * 0.07,
    };
  }

  function frame() {
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < drifters.length; i++) {
      const d = drifters[i];
      d.y += d.speed;
      if (d.y > h + d.size) drifters[i] = spawn(false);
      g.globalAlpha = d.alpha;
      g.fillStyle = PALETTE[d.type];
      for (const [cx, cy] of SHAPES[d.type][d.rot]) {
        roundRect(g, d.x + cx * d.size + 1, d.y + cy * d.size + 1, d.size - 2, d.size - 2, d.size * 0.2);
        g.fill();
      }
    }
    g.globalAlpha = 1;
    if (!reduce) requestAnimationFrame(frame);
  }

  window.addEventListener('resize', resize);
  resize();
  frame();
}
