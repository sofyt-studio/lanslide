import { ITEMS } from '../shared/items.js';

// Item pictograms on a 24×24 grid. Each part is [svg path, 'f' filled | 's' stroked].
// The same paths draw on canvas (Path2D) and in the DOM (inline SVG).
export const ICONS = {
  // rubble: three bricks
  r: [['M3 14h8v6H3z M13 14h8v6h-8z M8 5h8v6H8z', 'f']],
  // termites: bite holes
  t: [['M7 4.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z M16.5 6a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M8.5 13a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M17 15.5a2 2 0 1 0 0 4a2 2 0 1 0 0-4z', 'f']],
  // magnet: horseshoe
  m: [['M5 3h5v9a2 2 0 0 0 4 0V3h5v9a7 7 0 0 1-14 0z', 'f'], ['M5 7h5 M14 7h5', 'k']],
  // fog: three waves
  f: [['M3 8q3-3 6 0t6 0t6 0 M3 13q3-3 6 0t6 0t6 0 M3 18q3-3 6 0t6 0t6 0', 's']],
  // turbo: bolt
  u: [['M14 2L4 14h6l-1 8l10-12h-6z', 'f']],
  // jam: padlock
  k: [['M7.5 11V8a4.5 4.5 0 0 1 9 0v3', 's'], ['M5 11h14v10H5z', 'f']],
  // swap: two arrows
  s: [['M4 8h14 M14 4l4 4l-4 4 M20 16H6 M10 12l-4 4l4 4', 's']],
  // sweep: broom
  c: [['M20 3l-8 8', 's'], ['M11 10l3 3l-5 8l-6-6z', 'f']],
  // drill: bit pointing down
  d: [['M8 2h8v6l-4 14L8 8z', 'f']],
  // gravity: arrow onto a floor
  g: [['M12 3v13 M6 11l6 6l6-6 M4 21h16', 's']],
  // shield
  h: [['M12 2l8 3v6c0 5-3.4 9-8 11c-4.6-2-8-6-8-11V5z', 'f']],
};

export const KIND_COLOR = { attack: '#e3184f', boost: '#0b9a69' };

export function itemColor(code) {
  return KIND_COLOR[ITEMS[code]?.kind] ?? '#444';
}

const pathCache = new Map();
function path2d(d) {
  let p = pathCache.get(d);
  if (!p) {
    p = new Path2D(d);
    pathCache.set(d, p);
  }
  return p;
}

// Draws the icon for `code` into a size×size box at (x, y).
export function drawIcon(ctx, code, x, y, size, color, cutColor = '#fff') {
  const parts = ICONS[code];
  if (!parts) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [d, mode] of parts) {
    if (mode === 'f') {
      ctx.fillStyle = color;
      ctx.fill(path2d(d));
    } else {
      ctx.strokeStyle = mode === 'k' ? cutColor : color;
      ctx.lineWidth = mode === 'k' ? 1.6 : 2.6;
      ctx.stroke(path2d(d));
    }
  }
  ctx.restore();
}

export function iconSvg(code, size = 24, color = 'currentColor', cutColor = '#fff') {
  const parts = ICONS[code] ?? [];
  const body = parts
    .map(([d, mode]) =>
      mode === 'f'
        ? `<path d="${d}" fill="${color}"/>`
        : `<path d="${d}" fill="none" stroke="${mode === 'k' ? cutColor : color}" stroke-width="${mode === 'k' ? 1.6 : 2.6}" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join('');
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${body}</svg>`;
}

// A white tile with the item's icon — how an item looks everywhere outside the canvas.
// key: show the letter you press to use it. count: show ×n when you hold more than one.
export function itemChip(code, size = 28, { key = false, count = 0 } = {}) {
  const el = document.createElement('span');
  el.className = `chip chip-${ITEMS[code]?.kind ?? 'attack'}`;
  el.style.setProperty('--chip', `${size}px`);
  el.innerHTML = iconSvg(code, Math.round(size * 0.72), itemColor(code), '#f6f3ff');
  if (key && ITEMS[code]) {
    const k = document.createElement('i');
    k.className = 'chip-key';
    k.textContent = code.toUpperCase();
    el.append(k);
  }
  if (count > 1) {
    const c = document.createElement('i');
    c.className = 'chip-count';
    c.textContent = `×${count}`;
    el.append(c);
  }
  return el;
}
