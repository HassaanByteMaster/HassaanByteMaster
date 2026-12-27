// Draws every card in light and dark into profile/cards/ and writes README.md.
// Everything you might want to change is in config.json.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as simpleIcons from 'simple-icons';
import sharp from 'sharp';
import subsetFont from 'subset-font';

const require = createRequire(import.meta.url);
const here = new URL('./', import.meta.url);
const root = new URL('../', import.meta.url);
const cardsDir = new URL('cards/', here);

const config = JSON.parse(await readFile(new URL('config.json', here), 'utf8'));
const dataFile = new URL('data/github.json', here);
const fetched = existsSync(dataFile) ? JSON.parse(await readFile(dataFile, 'utf8')) : null;
const isSample = !fetched;
const data = fetched ?? sampleData();

const fontFiles = {
  400: await readFile(require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2')),
};

const FULL = 1280;
const HALF = 630;
const QUARTER = 296;

// ---------------------------------------------------------------- helpers

const n = (value) => String(Math.round(value * 100) / 100);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const comma = (value) => value.toLocaleString('en-US');
const plural = (count, word) => `${comma(count)} ${word}${count === 1 ? '' : 's'}`;
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const textWidth = (s, size) => [...s].length * size * 0.6; // JetBrains Mono is 0.6em per letter
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Same seed, same drawing: a daily run only changes a card when its numbers change.
function random(seed) {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix(a, b, amount) {
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * amount).toString(16).padStart(2, '0')).join('');
}

function ramp(stops, count) {
  return Array.from({ length: count }, (_, i) => {
    const at = (i / (count - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(at), stops.length - 2);
    return mix(stops[k], stops[k + 1], at - k);
  });
}

// Largest size between max and min at which the text fits.
function fit(text, width, max, min) {
  const size = Math.min(max, Math.floor((width / (text.length * 0.6)) * 2) / 2);
  if (size < min) {
    console.warn(`"${text}" is too long for its card. Shorten it by about ${Math.ceil(text.length - width / (min * 0.6))} letters.`);
  }
  return Math.max(size, min);
}

function wrap(text, width, size, maxLines) {
  const limit = Math.floor(width / (size * 0.6));
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (next.length <= limit) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  if (lines.length > maxLines) console.warn(`"${text}" needs ${lines.length} lines but the card has room for ${maxLines}.`);
  return lines.slice(0, maxLines);
}

// ---------------------------------------------------------------- card

// One card in one mode. Every animated group gets its own keyframes that hold the whole
// loop (wait, build, hold, clear), so all groups share one clock and stay in step.
class Card {
  constructor(id, mode, { width, height, seconds, label }) {
    Object.assign(this, { id, mode, width, height, seconds, label });
    this.colors = config.colors[mode];
    this.body = [];
    this.keyframes = new Map();
    this.extraCss = [];
    this.letters = { 400: new Set(), 700: new Set() };
    this.lastStart = 0;
    this.usesSample = false;
    this.random = random(id);
  }

  add(...parts) {
    this.body.push(...parts);
  }

  // kind: pop (squares), fade (text), drop (blocks), flip (tiles)
  anim(kind, start, extra = 0) {
    const at = Math.round(start * 40) / 40;
    this.lastStart = Math.max(this.lastStart, at);
    const key = `${kind}|${at}|${extra}`;
    if (!this.keyframes.has(key)) this.keyframes.set(key, { name: `a${this.keyframes.size.toString(36)}`, kind, at, extra });
    return `a ${this.keyframes.get(key).name}`;
  }

  // Squares as one path. Each is a small square with a rounded stroke, so animating the
  // stroke width makes every square in the path grow from its own centre.
  squares(points, size, radius) {
    const inner = size - radius * 2;
    return points.map(([x, y]) => `M${n(x + radius)} ${n(y + radius)}h${n(inner)}v${n(inner)}h${n(-inner)}z`).join('');
  }

  still(points, size, radius, cls) {
    if (points.length) this.add(`<path class="${cls}" stroke-width="${n(radius * 2)}" d="${this.squares(points, size, radius)}"/>`);
  }

  // cells: { x, y, cls, start }. Cells that share a start time and colour share one path.
  pop(cells, size, radius) {
    const groups = new Map();
    for (const cell of cells) {
      const key = this.anim('pop', cell.start, n(radius * 2));
      if (!groups.has(key)) groups.set(key, new Map());
      const byColor = groups.get(key);
      if (!byColor.has(cell.cls)) byColor.set(cell.cls, []);
      byColor.get(cell.cls).push([cell.x, cell.y]);
    }
    for (const [cls, byColor] of groups) {
      const paths = [...byColor].map(([color, pts]) => `<path class="${color}" d="${this.squares(pts, size, radius)}"/>`).join('');
      this.add(`<g class="${cls}" stroke-width="${n(radius * 2)}">${paths}</g>`);
    }
  }

  text(x, y, value, { size = 24, weight = 400, cls = 't', anchor = '', anim = '' } = {}) {
    const s = String(value);
    for (const letter of s) this.letters[weight].add(letter);
    const classes = [cls, weight === 700 ? 'b' : '', anim].filter(Boolean).join(' ');
    return `<text x="${n(x)}" y="${n(y)}" font-size="${size}" class="${classes}"${anchor ? ` text-anchor="${anchor}"` : ''}>${esc(s)}</text>`;
  }

  title(value, y = 58) {
    this.add(this.text(this.width === FULL ? 40 : 32, y, value, { size: 28, weight: 700 }));
  }

  sampleLabel(x = this.width - 32, y = 57) {
    if (!isSample) return;
    this.usesSample = true;
    this.add(this.text(x, y, 'Sample data', { size: 20, cls: 'm', anchor: 'end' }));
  }

  css() {
    const T = this.seconds;
    const clearAt = T - 1.3;
    const pct = (s) => `${n((clamp(s, 0, T) / T) * 100)}%`;
    const states = {
      pop: (w) => ['opacity:0;stroke-width:0', `opacity:1;stroke-width:${n(w * 1.55)}`, `opacity:1;stroke-width:${w}`, 0.16, 0.34],
      fade: () => ['opacity:0', 'opacity:1', 'opacity:1', 0.3, 0.32],
      drop: (h) => [`opacity:0;transform:translateY(-${h}px)`, 'opacity:1;transform:translateY(3px)', 'opacity:1;transform:none', 0.2, 0.32],
      flip: () => ['opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1.06)', 'opacity:1;transform:none', 0.28, 0.42],
    };
    const frames = [...this.keyframes.values()].map(({ name, kind, at, extra }) => {
      const [hidden, over, shown, t1, t2] = states[kind](extra);
      const clear = clearAt + 0.6 * (at / (this.lastStart || 1));
      const gone = kind === 'pop' ? hidden : 'opacity:0';
      const back = kind === 'pop' || kind === 'fade' ? '' : `${pct(clear + 0.32)}{opacity:0;transform:none}`;
      return (
        `@keyframes ${name}{0%,${pct(at)}{${hidden}}${pct(at + t1)}{${over}}${pct(at + t2)}{${shown}}` +
        `${pct(clear)}{${shown}}${back || `${pct(clear + 0.3)}{${gone}}`}100%{${hidden}}}`
      );
    });
    const names = [...this.keyframes.values()].map(({ name }) => `.${name}{animation-name:${name}}`).join('');
    const { text, muted, levels } = this.colors;
    // The clock starts in the hold, so the first frame is the finished card. Each card waits a
    // different time before its first clear, so the page never empties all at once.
    const wait = this.id === 'header' ? 1.4 : 1.8 + random(`wait-${this.id}`)() * 4.4;
    return (
      `text{font-family:"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;font-variant-ligatures:none;white-space:pre}.b{font-weight:700}` +
      `path{stroke-linejoin:round}.t{fill:${text}}.m{fill:${muted}}` +
      levels.map((c, i) => `.c${i}{fill:${c};stroke:${c}}`).join('') +
      this.extraCss.join('') +
      `@media (prefers-reduced-motion:no-preference){` +
      `.a{animation-duration:${T}s;animation-delay:-${n(clearAt - wait)}s;animation-iteration-count:infinite;animation-timing-function:ease-out;transform-box:fill-box;transform-origin:center}` +
      names +
      frames.join('') +
      `}`
    );
  }

  async svg() {
    const fonts = [];
    for (const weight of [400, 700]) {
      const letters = [...this.letters[weight]].sort().join('');
      if (!letters) continue;
      const font = await subsetFont(fontFiles[weight], letters, { targetFormat: 'woff2' });
      fonts.push(
        `@font-face{font-family:"JetBrains Mono";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`,
      );
    }
    const { card, border } = this.colors;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.width}" height="${this.height}" viewBox="0 0 ${this.width} ${this.height}" role="img" aria-label="${esc(this.label)}">` +
      `<style>${fonts.join('')}${this.css()}</style>` +
      `<rect x="1" y="1" width="${this.width - 2}" height="${this.height - 2}" rx="14" fill="${card}" stroke="${border}" stroke-width="2"/>` +
      this.body.join('') +
      `</svg>\n`
    );
  }
}

// ---------------------------------------------------------------- pixel font

const PIXELS = {
  A: '01110 10001 10001 11111 10001 10001 10001',
  B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110',
  D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01110',
  H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111',
  J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 11001 10101 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110',
  P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110',
  V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001',
  X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100',
  Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110',
  1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111',
  3: '11110 00001 00001 01110 00001 00001 11110',
  4: '10010 10010 10010 11111 00010 00010 00010',
  5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 10000 11110 10001 10001 01110',
  7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00001 01110',
  '-': '00000 00000 00000 01110 00000 00000 00000',
  '.': '00000 00000 00000 00000 00000 00000 00100',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};

// ---------------------------------------------------------------- portrait

const GRID = 40;

// Returns 40x40 numbers: 0 (darkest) to 6 (lightest), or null where the background is.
async function readPortrait() {
  const file = new URL(config.photo.file, root);
  if (!existsSync(file)) {
    console.log(`No photo at ${config.photo.file}, so the header shows a placeholder figure.`);
    return placeholderPortrait();
  }

  const upright = await sharp(fileURLToPath(file)).rotate().toColourspace('srgb').flatten({ background: '#ffffff' }).png().toBuffer();
  const { width, height } = await sharp(upright).metadata();
  let image = sharp(upright);
  const side = 160;
  const { crop } = config.photo;
  if (crop) {
    // Fractions of the photo: left, top and size (of the shorter side).
    const size = Math.round(crop.size * Math.min(width, height));
    image = image.extract({
      left: clamp(Math.round(crop.left * width), 0, width - size),
      top: clamp(Math.round(crop.top * height), 0, height - size),
      width: size,
      height: size,
    });
    image = image.resize(side, side);
  } else {
    image = image.resize(side, side, { fit: 'cover', position: sharp.strategy.attention });
  }
  const { data: rgb } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true });

  const lab = new Float32Array(side * side * 3);
  for (let i = 0; i < side * side; i++) lab.set(toLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]), i * 3);

  // Background: flood in from the top and the upper sides, crossing only small colour steps.
  const tolerance = config.photo.backgroundTolerance;
  const gap = (a, b) => Math.hypot(lab[a * 3] - lab[b * 3], lab[a * 3 + 1] - lab[b * 3 + 1], lab[a * 3 + 2] - lab[b * 3 + 2]);
  const background = new Uint8Array(side * side);
  const seedOf = new Int32Array(side * side).fill(-1);
  const queue = [];
  const plant = (i) => {
    if (seedOf[i] < 0) {
      seedOf[i] = i;
      background[i] = 1;
      queue.push(i);
    }
  };
  for (let x = 0; x < side; x++) plant(x);
  for (let y = 0; y < side * 0.45; y++) {
    plant(y * side);
    plant(y * side + side - 1);
  }
  while (queue.length) {
    const i = queue.pop();
    const x = i % side;
    const y = (i / side) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const u = x + dx;
      const v = y + dy;
      if (u < 0 || v < 0 || u >= side || v >= side) continue;
      const j = v * side + u;
      if (background[j] || gap(i, j) > tolerance * 0.45 || gap(seedOf[i], j) > tolerance) continue;
      background[j] = 1;
      seedOf[j] = seedOf[i];
      queue.push(j);
    }
  }

  // Average each cell, counting only the pixels that belong to the person.
  const step = side / GRID;
  const cells = [];
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      let sum = 0;
      let count = 0;
      for (let y = 0; y < step; y++) {
        for (let x = 0; x < step; x++) {
          const i = (gy * step + y) * side + gx * step + x;
          if (background[i]) continue;
          sum += lab[i * 3];
          count++;
        }
      }
      cells.push(count >= (step * step) / 2 ? sum / count : null);
    }
  }
  dropSpecks(cells);
  sharpen(cells);

  // Spread the tones over the full range, half by rank so faces keep their detail.
  const sorted = cells.filter((v) => v !== null).sort((a, b) => a - b);
  if (!sorted.length) throw new Error('The whole photo was read as background. Lower photo.backgroundTolerance in config.json.');
  const lo = sorted[Math.floor(sorted.length * 0.02)];
  const hi = sorted[Math.floor(sorted.length * 0.98)];
  return cells.map((v) => {
    if (v === null) return null;
    const linear = clamp((v - lo) / (hi - lo || 1), 0, 1);
    const rank = sorted.findIndex((s) => s >= v) / sorted.length;
    return clamp(Math.floor((linear * 0.6 + rank * 0.4) * 7), 0, 6);
  });
}

function toLab(r, g, b) {
  const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// Push each cell away from the average around it, so eyes, brows and mouth stand out.
function sharpen(cells) {
  const before = [...cells];
  for (let i = 0; i < cells.length; i++) {
    if (before[i] === null) continue;
    let sum = 0;
    let count = 0;
    for (let y = -4; y <= 4; y++) {
      for (let x = -4; x <= 4; x++) {
        const gx = (i % GRID) + x;
        const gy = Math.floor(i / GRID) + y;
        if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID || before[gy * GRID + gx] === null) continue;
        sum += before[gy * GRID + gx];
        count++;
      }
    }
    cells[i] = before[i] + (before[i] - sum / count) * 0.8;
  }
}

// Keep the biggest connected shape, so stray background squares go empty.
function dropSpecks(cells) {
  const group = new Int32Array(cells.length).fill(-1);
  const counts = [];
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] === null || group[start] >= 0) continue;
    const id = counts.push(0) - 1;
    const queue = [start];
    group[start] = id;
    while (queue.length) {
      const i = queue.pop();
      counts[id]++;
      const x = i % GRID;
      for (const j of [x > 0 ? i - 1 : -1, x < GRID - 1 ? i + 1 : -1, i - GRID, i + GRID]) {
        if (j < 0 || j >= cells.length || cells[j] === null || group[j] >= 0) continue;
        group[j] = id;
        queue.push(j);
      }
    }
  }
  const keep = counts.indexOf(Math.max(...counts));
  for (let i = 0; i < cells.length; i++) if (group[i] !== keep) cells[i] = null;
}

// A plain head and shoulders, shaded from the upper left.
function placeholderPortrait() {
  const cells = [];
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const px = x - 19.5;
      const head = Math.hypot(px / 8.6, (y - 15) / 10.4);
      const neck = Math.abs(px) < 4.2 && y > 22 && y < 32;
      const shoulders = y > 28.5 && Math.hypot(px / 17, (y - 43) / 14.5) < 1;
      const light = (rx, ry, cy) => 1 - Math.hypot(px / rx + 0.45, (y - cy) / ry + 0.5) / 1.75;
      let value = null;
      const hair = (y - 15) / 10.4 < -0.42 + (px / 8.6) ** 2 * 0.5;
      if (head < 1.1 && hair) value = light(8.6, 10.4, 15) * 1.8;
      else if (head < 1) value = 2.2 + light(8.6, 10.4, 15) * 4.6;
      else if (shoulders) value = light(17, 14.5, 43) * 4.6;
      else if (neck) value = 1.4;
      cells.push(value === null ? null : clamp(Math.round(value), 0, 6));
    }
  }
  return cells;
}

// ---------------------------------------------------------------- icons

// Simple line icons for logos that simple-icons does not have.
const LINE_ICONS = {
  linkedin: 'M4 3.5h16a.5.5 0 0 1 .5.5v16a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM8 10.5v6M8 7.4v.1M12 16.5v-6M12 13.2c0-1.700 1-2.700 2.300-2.700s2.200.9 2.200 2.700v3.300',
  code: 'M8.500 6.500 3 12l5.500 5.500M15.500 6.500 21 12l-5.500 5.500',
};

function icon(name, x, y, size) {
  const found = simpleIcons[`si${name[0].toUpperCase()}${name.slice(1)}`];
  const place = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`;
  if (found) return `<path ${place} class="t" d="${found.path}"/>`;
  return `<path ${place} class="line" d="${LINE_ICONS[name] ?? LINE_ICONS.code}"/>`;
}

const lineCss = (colors) => `.line{fill:none;stroke:${colors.text};stroke-width:1.9;stroke-linecap:round}`;

// ---------------------------------------------------------------- numbers

function sampleData() {
  const next = random('sample');
  const today = new Date(Date.UTC(2026, 0, 31));
  const days = [];
  for (let i = 370; i >= 0; i--) {
    const date = new Date(today.getTime() - i * 864e5);
    const busy = i > 120 && i < 139 ? 0.95 : 0.42;
    const count = next() < busy ? 1 + Math.floor(next() ** 2 * 11) : 0;
    days.push({ date: date.toISOString().slice(0, 10), count, level: count ? Math.min(4, 1 + Math.floor(count / 3)) : 0 });
  }
  while (new Date(days[0].date).getUTCDay() !== 0) days.shift();
  return {
    stats: { commits: 640, pullRequests: 48, issues: 17, stars: 9, repos: 14 },
    calendar: { total: days.reduce((s, d) => s + d.count, 0), days },
    languages: [
      { name: 'JavaScript', size: 46 },
      { name: 'TypeScript', size: 27 },
      { name: 'CSS', size: 15 },
      { name: 'HTML', size: 9 },
      { name: 'Shell', size: 3 },
    ],
  };
}

function streaks(days) {
  let longest = { length: 0, from: 0, to: 0 };
  let start = 0;
  for (let i = 0; i <= days.length; i++) {
    if (i < days.length && days[i].count > 0) continue;
    if (i - start > longest.length) longest = { length: i - start, from: start, to: i - 1 };
    start = i + 1;
  }
  // A day that isn't over yet doesn't break the current streak.
  let end = days.length - 1;
  if (end >= 0 && days[end].count === 0) end--;
  let from = end;
  while (from >= 0 && days[from].count > 0) from--;
  return { longest, current: { length: end - from, from: from + 1, to: end } };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthYear = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const shortDate = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

// Whole percentages that always add up to 100. The four biggest languages, then "Other".
function languageShares() {
  const total = data.languages.reduce((s, l) => s + l.size, 0);
  if (!total) return [];
  const top = data.languages.slice(0, 4).map((l) => ({ name: l.name, exact: (l.size / total) * 100 }));
  const rest = 100 - top.reduce((s, l) => s + l.exact, 0);
  if (data.languages.length > 4) top.push({ name: 'Other', exact: rest });
  const shares = top.map((l, i) => ({ ...l, percent: Math.floor(l.exact), shade: l.name === 'Other' ? 0 : 4 - i }));
  let left = 100 - shares.reduce((s, l) => s + l.percent, 0);
  for (const l of [...shares].sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (left-- <= 0) break;
    l.percent++;
  }
  return shares;
}

const languages = languageShares();
const { longest, current } = streaks(data.calendar.days);
const portrait = await readPortrait();
const sampleNote = isSample ? ' Sample data.' : '';

// ---------------------------------------------------------------- 1. header

function header(mode) {
  const c = new Card('header', mode, {
    width: FULL,
    height: 420,
    seconds: 14,
    label: `${config.name}. ${config.role}. ${config.location}.`,
  });
  const { levels, card, text } = c.colors;

  // Portrait. Light mode runs from deep red to pale, dark mode from deep red to glowing,
  // so dark hair stays dark and lit skin stays bright in both.
  const shades =
    mode === 'light'
      ? ramp([mix(levels[4], text, 0.62), levels[4], levels[3], levels[2], levels[1]], 7)
      : ramp([levels[1], levels[2], levels[3], levels[4], mix(levels[4], text, 0.6)], 7);
  c.extraCss.push(shades.map((s, i) => `.p${i}{fill:${s};stroke:${s}}`).join(''));
  const pitch = 9;
  const left = 32;
  const top = 31;
  const cells = [];
  const empty = [];
  portrait.forEach((shade, i) => {
    const gx = i % GRID;
    const gy = Math.floor(i / GRID);
    const at = [left + gx * pitch, top + gy * pitch];
    empty.push(at);
    if (shade !== null) {
      const ripple = ((gx + (GRID - gy)) / (GRID * 2)) * 1.9 + c.random() * 0.5;
      cells.push({ x: at[0], y: at[1], cls: `p${shade}`, start: 0.2 + Math.round(ripple / 0.075) * 0.075 });
    }
  });
  c.still(empty, 7.6, 1.8, 'c0');
  c.pop(cells, 7.6, 1.8);

  // Name on a contribution graph, 50 weeks wide.
  const name = config.name.toUpperCase();
  if (name.length > 8) throw new Error('"name" in config.json can have up to 8 letters.');
  const cols = 50;
  const rows = 11;
  const step = 16;
  const gridX = 440;
  const gridY = 74;
  const used = name.length * 6 - 1;
  const firstCol = Math.floor((cols - used) / 2);
  const lit = new Set();
  [...name].forEach((letter, k) => {
    const shape = PIXELS[letter] ?? PIXELS['-'];
    shape.split(' ').forEach((row, r) => {
      [...row].forEach((on, q) => {
        if (on === '1') lit.add(`${firstCol + k * 6 + q},${r + 2}`);
      });
    });
  });
  const ground = [];
  const flicker = [];
  const letters = [];
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      const at = [gridX + x * step, gridY + y * step];
      ground.push(at);
      const roll = c.random();
      if (roll > 0.52) flicker.push({ at, level: 1 + Math.floor(c.random() * 4), start: 0.15 + (x / cols) * 0.8 + c.random() * 0.3 });
      if (lit.has(`${x},${y}`)) letters.push({ x: at[0], y: at[1], cls: 'name', start: 2 + ((x - firstCol) / used) * 1.7 + (y % 3) * 0.05 });
    }
  }
  c.still(ground, 13, 3, 'c0');

  // The random graph shows only while the card builds, then gives way to the name.
  const T = c.seconds;
  const p = (s) => `${n((s / T) * 100)}%`;
  const byGroup = new Map();
  for (const f of flicker) {
    const group = Math.round(f.start / 0.1);
    const key = `${group}|${f.level}`;
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(f.at);
  }
  const groups = new Set([...byGroup.keys()].map((k) => k.split('|')[0]));
  c.extraCss.push('.f{opacity:0}');
  for (const g of groups) {
    const s = g * 0.1;
    const members = [...byGroup].filter(([k]) => k.startsWith(`${g}|`));
    c.add(
      `<g class="f a f${g}" stroke-width="6">${members.map(([k, pts]) => `<path class="c${k.split('|')[1]}" d="${c.squares(pts, 13, 3)}"/>`).join('')}</g>`,
    );
    c.extraCss.push(
      `@keyframes f${g}{0%,${p(s)}{opacity:0;stroke-width:0}${p(s + 0.2)}{opacity:1;stroke-width:6}${p(s + 1.7)}{opacity:1;stroke-width:6}${p(s + 2.3)},100%{opacity:0;stroke-width:0}}`,
      `@media (prefers-reduced-motion:no-preference){.f${g}{animation-name:f${g}}}`,
    );
  }
  const nameColor = mode === 'light' ? levels[3] : levels[4];
  c.extraCss.push(`.name{fill:${nameColor};stroke:${nameColor}}`);
  c.pop(letters, 13, 3);

  // A soft light crosses the lit squares, twice per loop.
  const nameRight = gridX + cols * step;
  c.add(
    `<defs><linearGradient id="g"><stop offset="0" stop-color="${card}" stop-opacity="0"/><stop offset=".5" stop-color="${mode === 'light' ? card : text}" stop-opacity="${mode === 'light' ? 0.6 : 0.75}"/><stop offset="1" stop-color="${card}" stop-opacity="0"/></linearGradient>` +
      `<clipPath id="n"><path d="${letters.map((l) => `M${l.x} ${l.y}h13v13h-13z`).join('')}"/></clipPath></defs>` +
      `<g clip-path="url(#n)"><rect class="a sweep" x="${gridX - 220}" y="${gridY}" width="200" height="${rows * step}" fill="url(#g)"/></g>`,
  );
  const travel = nameRight - gridX + 240;
  c.extraCss.push(
    `.sweep{opacity:0}@keyframes sweep{0%,${p(4)}{opacity:1;transform:none}${p(5.7)}{opacity:1;transform:translateX(${travel}px)}${p(5.71)},${p(8.8)}{opacity:1;transform:none}${p(10.5)}{opacity:1;transform:translateX(${travel}px)}${p(10.51)},100%{opacity:0;transform:none}}` +
      `@media (prefers-reduced-motion:no-preference){.sweep{animation-name:sweep;animation-timing-function:ease-in-out}}`,
  );

  const roleSize = fit(config.role, cols * step, 30, 22);
  c.add(c.text(gridX, 306, config.role, { size: roleSize, weight: 700, anim: c.anim('fade', 3.5) }));
  c.add(c.text(gridX, 348, config.location, { size: 24, cls: 'm', anim: c.anim('fade', 3.8) }));
  return c;
}

// ---------------------------------------------------------------- 2. about

function about(mode) {
  const rowHeight = 66;
  const c = new Card('about', mode, {
    width: FULL,
    height: 104 + config.about.length * rowHeight,
    seconds: 12,
    label: `About me, as a git log. ${config.about.map((a) => `${a.message} (${a.date})`).join('. ')}.`,
  });
  c.title('git log --graph');
  const graphX = 44;
  const every = 0.75;
  const accent = mode === 'light' ? 'c3' : 'c4';
  const dateWidth = Math.max(...config.about.map((a) => textWidth(a.date, 24)));

  // Branch line: small squares running from each commit down to the next.
  const line = [];
  for (let i = 0; i < config.about.length - 1; i++) {
    for (let k = 0; k < 4; k++) {
      line.push({ x: graphX + 6, y: 103 + i * rowHeight + 23 + k * 12.4, cls: 'c2', start: 0.3 + i * every + 0.16 + k * 0.13 });
    }
  }
  c.pop(line, 8, 2);

  config.about.forEach((entry, i) => {
    const y = 121 + i * rowHeight;
    const start = 0.3 + i * every;
    c.pop([{ x: graphX, y: y - 18, cls: accent, start }], 20, 4.5);
    const hash = createHash('sha1').update(entry.message).digest('hex').slice(0, 7);
    let x = 92;
    const parts = [c.text(x, y, hash, { size: 26, cls: 'm' })];
    x += textWidth(hash, 26) + 24;
    if (i === 0) {
      const head = '(HEAD -> main)';
      parts.push(c.text(x, y, head, { size: 26, weight: 700, cls: 'accent' }));
      x += textWidth(head, 26) + 24;
    }
    const room = FULL - 40 - dateWidth - 28 - x;
    parts.push(c.text(x, y, entry.message, { size: fit(entry.message, room, 26, 20) }));
    parts.push(c.text(FULL - 40, y, entry.date, { size: 24, cls: 'm', anchor: 'end' }));
    c.add(`<g class="${c.anim('fade', start + 0.12)}">${parts.join('')}</g>`);
  });
  c.extraCss.push(`.accent{fill:${c.colors.levels[mode === 'light' ? 3 : 4]}}`);
  return c;
}

// ---------------------------------------------------------------- 3. stack

function stack(mode) {
  const tools = config.stack.slice(0, 16);
  const perRow = 8;
  const gap = 14;
  const size = (FULL - 80 - gap * (perRow - 1)) / perRow;
  const rows = Math.ceil(tools.length / perRow);
  const c = new Card('stack', mode, {
    width: FULL,
    height: Math.round(90 + rows * size + (rows - 1) * gap + 40),
    seconds: 12,
    label: `Stack: ${tools.map((t) => t.name).join(', ')}.`,
  });
  c.title('Stack');
  c.extraCss.push(lineCss(c.colors), `.tile{fill:${c.colors.levels[0]}}`);
  tools.forEach((tool, i) => {
    const col = i % perRow;
    const row = Math.floor(i / perRow);
    const x = 40 + col * (size + gap);
    const y = 90 + row * (size + gap);
    const label = c.text(x + size / 2, y + size - 24, tool.name, { size: fit(tool.name, size - 14, 20, 17), anchor: 'middle' });
    c.add(
      `<g class="${c.anim('flip', 0.25 + (col + row * 3) * 0.14)}"><rect class="tile" x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" rx="12"/>` +
        `${icon(tool.icon, x + size / 2 - 25, y + 27, 50)}${label}</g>`,
    );
  });
  return c;
}

// ---------------------------------------------------------------- 4. stats

const PAIR_HEIGHT = 420;

function stats(mode) {
  const s = data.stats;
  const towers = [
    ['commits', s.commits],
    ['PRs', s.pullRequests],
    ['issues', s.issues],
    ['stars', s.stars],
    ['repos', s.repos],
  ];
  const c = new Card('stats', mode, {
    width: HALF,
    height: PAIR_HEIGHT,
    seconds: 11,
    label: `GitHub stats: ${towers.map(([name, v]) => `${comma(v)} ${name}`).join(', ')}.${sampleNote}`,
  });
  c.title('Stats');
  c.sampleLabel();
  const most = Math.max(100, ...towers.map(([, v]) => v));
  const full = 10;
  const step = 23;
  const width = (HALF - 64) / towers.length;
  const floor = 354;
  towers.forEach(([name, value], i) => {
    const middle = 32 + width * (i + 0.5);
    const x = middle - (step * 3 - 4) / 2;
    const height = value > 0 ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(most + 1)) * full)) : 0;
    // The floor stays, so a zero still has a place.
    c.still([0, 1, 2].map((k) => [x + k * step, floor - step + 4]), 19, 4, 'c0');
    for (let row = 0; row < height; row++) {
      const level = 4 - Math.min(3, Math.floor((row / full) * 4));
      const y = floor - (row + 1) * step + 4;
      const start = 0.25 + i * 0.22 + row * 0.13;
      c.add(
        `<g class="${c.anim('drop', start, 70)}"><path class="c${level}" stroke-width="8" d="${c.squares([0, 1, 2].map((k) => [x + k * step, y]), 19, 4)}"/></g>`,
      );
    }
    const label = comma(value);
    const y = floor - Math.max(1, height) * step - 10;
    c.add(c.text(middle, y, label, { size: fit(label, width - 6, 30, 20), weight: 700, anchor: 'middle', anim: c.anim('fade', 0.45 + i * 0.22 + height * 0.13) }));
    c.add(c.text(middle, 388, name, { size: 21, cls: 'm', anchor: 'middle' }));
  });
  return c;
}

// ---------------------------------------------------------------- 5. languages

function languageCard(mode) {
  const c = new Card('languages', mode, {
    width: HALF,
    height: PAIR_HEIGHT,
    seconds: 12,
    label: languages.length
      ? `Languages by code size: ${languages.map((l) => `${l.name} ${l.percent}%`).join(', ')}.${sampleNote}`
      : 'Languages: no code in public repos yet.',
  });
  c.title('Languages');
  c.sampleLabel();
  const step = 30;
  const at = (i) => [32 + (i % 10) * step, 90 + Math.floor(i / 10) * step];
  c.still(Array.from({ length: 100 }, (_, i) => at(i)), 25, 5, 'c0');
  // "Other" needs its own shade: the empty one would look unfilled.
  const other = mix(c.colors.muted, c.colors.card, 0.45);
  c.extraCss.push(`.other{fill:${other};stroke:${other}}`);
  const shade = (l) => (l.name === 'Other' ? 'other' : `c${l.shade}`);
  const cells = [];
  let i = 0;
  languages.forEach((l, k) => {
    const start = 0.3 + i * 0.032;
    for (let q = 0; q < l.percent; q++, i++) {
      const [x, y] = at(i);
      cells.push({ x, y, cls: shade(l), start: 0.3 + i * 0.032 });
    }
    const y = 112 + k * 60;
    c.pop([{ x: 366, y: y - 17, cls: shade(l), start }], 20, 4);
    const share = l.percent < 1 ? '<1%' : `${l.percent}%`;
    const room = HALF - 32 - 398 - textWidth(share, 22) - 12;
    c.add(
      `<g class="${c.anim('fade', start)}">${c.text(398, y, l.name, { size: fit(l.name, room, 22, 15) })}${c.text(HALF - 32, y, share, { size: 22, weight: 700, anchor: 'end' })}</g>`,
    );
  });
  c.pop(cells, 25, 5);
  if (!languages.length) c.add(c.text(366, 112, 'No code yet', { size: 22, cls: 'm' }));
  return c;
}

// ---------------------------------------------------------------- 6. streak

function streakCard(mode) {
  const days = data.calendar.days;
  const range = (s) => (s.length ? (s.length === 1 ? shortDate(days[s.from].date) : `${shortDate(days[s.from].date)} – ${shortDate(days[s.to].date)}`) : 'none right now');
  const c = new Card('streak', mode, {
    width: FULL,
    height: 384,
    seconds: 14,
    label: `${plural(data.calendar.total, 'contribution')} in the past year. Current streak: ${plural(current.length, 'day')}. Longest streak: ${plural(longest.length, 'day')}${longest.length ? `, ${range(longest)}` : ''}.${sampleNote}`,
  });
  c.title('Past year');
  c.sampleLabel(930);
  const step = 16.8;
  const size = 14;
  const x0 = 40;
  const y0 = 166;
  const firstWeekday = days.length ? new Date(`${days[0].date}T00:00:00Z`).getUTCDay() : 0;
  const place = (i) => {
    const k = i + firstWeekday;
    return [x0 + Math.floor(k / 7) * step, y0 + (k % 7) * step];
  };
  c.still(days.map((_, i) => place(i)), size, 3, 'c0');
  c.pop(
    days.flatMap((d, i) => {
      if (!d.level) return [];
      const [x, y] = place(i);
      return [{ x, y, cls: `c${d.level}`, start: 0.2 + Math.round((((x - x0) / 890) * 1.5 + ((y - y0) / 100) * 0.25) / 0.05) * 0.05 }];
    }),
    size,
    3,
  );

  // Month names over the first full week of each month.
  let lastX = -100;
  days.forEach((d, i) => {
    if (Number(d.date.slice(8, 10)) !== 1) return;
    const x = x0 + Math.ceil((i + firstWeekday) / 7) * step;
    if (x - lastX < 50 || x > x0 + 51 * step) return;
    lastX = x;
    c.add(c.text(x, y0 - 14, MONTHS[Number(d.date.slice(5, 7)) - 1], { size: 19, cls: 'm' }));
  });

  // The longest streak lights up day by day: a ring around each of its squares.
  const each = Math.min(0.22, 3 / Math.max(1, longest.length));
  let last = 2.1;
  c.extraCss.push(`.ring{fill:none;stroke:${c.colors.text};stroke-width:2.6}`);
  const rings = new Map();
  for (let i = 0; i < longest.length; i++) {
    const [x, y] = place(longest.from + i);
    last = 2.1 + i * each;
    const cls = c.anim('fade', last);
    if (!rings.has(cls)) rings.set(cls, []);
    rings.get(cls).push(`<rect class="ring" x="${n(x)}" y="${n(y)}" width="${size}" height="${size}" rx="3.500"/>`);
  }
  for (const [cls, list] of rings) c.add(`<g class="${cls}">${list.join('')}</g>`);

  const facts = [
    [comma(data.calendar.total), 'contributions', days.length ? `${monthYear(days[0].date)} – ${monthYear(days.at(-1).date)}` : '', 0.5],
    [plural(current.length, 'day'), 'current streak', range(current), 1],
    [plural(longest.length, 'day'), 'longest streak', longest.length ? range(longest) : 'none yet', last + 0.15],
  ];
  facts.forEach(([value, label, when, start], i) => {
    const y = 70 + i * 112;
    c.add(
      `<g class="${c.anim('fade', start)}">${c.text(980, y, value, { size: 34, weight: 700 })}${c.text(980, y + 31, label, { size: 21 })}${c.text(980, y + 58, when, { size: 20, cls: 'm' })}</g>`,
    );
  });

  const legendY = y0 + 7 * step + 16;
  c.add(c.text(x0, legendY + 14, 'Longest streak', { size: 19, cls: 'm' }));
  c.add(`<rect class="ring" x="${n(x0 + textWidth('Longest streak', 19) + 12)}" y="${n(legendY)}" width="${size}" height="${size}" rx="3.500"/>`);
  const scaleX = 738;
  c.add(c.text(scaleX, legendY + 14, 'Less', { size: 19, cls: 'm' }));
  for (let k = 0; k < 5; k++) c.still([[scaleX + 54 + k * step, legendY]], size, 3, `c${k}`);
  c.add(c.text(scaleX + 54 + 5 * step + 6, legendY + 14, 'More', { size: 19, cls: 'm' }));
  return c;
}

// ---------------------------------------------------------------- 7. projects

function projectsHeading(mode) {
  const c = new Card('projects', mode, { width: FULL, height: 96, seconds: 10, label: 'Projects.' });
  c.title('Projects');
  const cells = [];
  const from = 236;
  const count = Math.floor((FULL - 40 - from) / 20);
  for (let x = 0; x < count; x++) {
    for (let y = 0; y < 2; y++) {
      const level = c.random() < 0.3 + (x / count) * 0.5 ? 1 + Math.floor(c.random() * 4) : 0;
      const at = [from + x * 20 + (FULL - 40 - from - count * 20) + 4, 29 + y * 20];
      if (level) cells.push({ x: at[0], y: at[1], cls: `c${level}`, start: 0.2 + x * 0.035 });
      c.still([at], 16, 3.5, 'c0');
    }
  }
  c.pop(cells, 16, 3.5);
  return c;
}

function projectCard(project, index) {
  return (mode) => {
    const c = new Card(`project-${index + 1}`, mode, {
      width: HALF,
      height: 270,
      seconds: 11 + (index % 3),
      label: `${project.name}: ${project.description} ${[project.language, ...project.tags].join(', ')}.`,
    });
    // A mirrored 5x5 mark made from the project's name, like GitHub's default avatars.
    const step = 17;
    const markX = HALF - 32 - 5 * step + 3;
    const next = random(`mark-${project.name}`);
    const cells = [];
    const ground = [];
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 3; x++) {
        const on = next() > 0.42;
        const level = 2 + Math.floor(next() * 3);
        for (const col of x === 2 ? [2] : [x, 4 - x]) {
          const at = [markX + col * step, 32 + y * step];
          ground.push(at);
          if (on) cells.push({ x: at[0], y: at[1], cls: `c${level}`, start: 0.2 + (col + y) * 0.11 });
        }
      }
    }
    c.still(ground, 14, 3, 'c0');
    c.pop(cells, 14, 3);

    const nameWidth = markX - 32 - 24;
    c.add(c.text(32, 62, project.name, { size: fit(project.name, nameWidth, 30, 20), weight: 700, anim: c.anim('fade', 0.3) }));
    wrap(project.description, nameWidth, 22, 3).forEach((line, i) => {
      c.add(c.text(32, 104 + i * 31, line, { size: 22, cls: 'm', anim: c.anim('fade', 0.55 + i * 0.18) }));
    });

    const known = languages.find((l) => l.name === project.language);
    c.pop([{ x: 32, y: 212, cls: known ? `c${known.shade}` : 'c3', start: 1.1 }], 20, 4);
    c.add(c.text(62, 229, project.language, { size: 21, anim: c.anim('fade', 1.15) }));
    c.extraCss.push(`.tag{fill:${c.colors.levels[0]}}`);
    let right = HALF - 32;
    const tags = project.tags.slice(0, 3);
    [...tags].reverse().forEach((tag, i) => {
      const w = textWidth(tag, 19) + 24;
      right -= w;
      c.add(
        `<g class="${c.anim('fade', 1.3 + (tags.length - 1 - i) * 0.15)}"><rect class="tag" x="${n(right)}" y="204" width="${n(w)}" height="36" rx="7"/>${c.text(right + 12, 228.5, tag, { size: 19 })}</g>`,
      );
      right -= 8;
    });
    if (right < 62 + textWidth(project.language, 21)) console.warn(`The tags on ${project.name} are too long for the card.`);
    return c;
  };
}

// ---------------------------------------------------------------- 8. links

function linkCard(link, index) {
  return (mode) => {
    const c = new Card(`link-${slug(link.name)}`, mode, { width: QUARTER, height: 92, seconds: 10 + index, label: link.name });
    c.extraCss.push(lineCss(c.colors));
    const size = fit(link.name, 180, 28, 20);
    const width = 38 + 16 + textWidth(link.name, size);
    const x = (QUARTER - width) / 2;
    c.add(`<g class="${c.anim('flip', 0.2 + index * 0.15)}">${icon(link.icon, x, 27, 38)}</g>`);
    c.add(c.text(x + 54, 46 + size * 0.36, link.name, { size, weight: 700, anim: c.anim('fade', 0.5 + index * 0.15) }));
    return c;
  };
}

// ---------------------------------------------------------------- 9. footer

function footer(mode) {
  const c = new Card('footer', mode, { width: FULL, height: 206, seconds: 10, label: 'git push origin main. Everything up-to-date.' });
  // The command types itself, four letters at a time per step of the clock.
  const command = 'git push origin main';
  [...command].forEach((letter, i) => {
    if (letter !== ' ') c.add(c.text(40 + i * 16.8, 64, letter, { size: 28, weight: 700, anim: c.anim('fade', 0.2 + i * 0.05) }));
  });
  const step = 24;
  const count = 50;
  const cells = [];
  const ground = [];
  for (let i = 0; i < count; i++) {
    const at = [40 + i * step + 2, 92];
    ground.push(at);
    cells.push({ x: at[0], y: at[1], cls: `c${1 + Math.min(3, Math.floor((i / count) * 4))}`, start: 1.4 + i * 0.045 });
  }
  c.still(ground, 20, 4.5, 'c0');
  c.pop(cells, 20, 4.5);
  c.add(c.text(40, 162, 'Everything up-to-date', { size: 26, cls: 'm', anim: c.anim('fade', 3.9) }));
  return c;
}

// ---------------------------------------------------------------- write files

const projects = config.projects.map((p, i) => ({ ...p, draw: projectCard(p, i) }));
const links = config.links.map((l, i) => ({ ...l, draw: linkCard(l, i) }));

await rm(cardsDir, { recursive: true, force: true });
await mkdir(cardsDir, { recursive: true });

async function draw(make) {
  let last;
  for (const mode of ['light', 'dark']) {
    last = make(mode);
    await writeFile(new URL(`${last.id}-${mode}.svg`, cardsDir), await last.svg());
  }
  return last;
}

function picture(card, width, link) {
  const file = (mode) => `profile/cards/${card.id}-${mode}.svg`;
  const image =
    `<picture><source media="(prefers-color-scheme: dark)" srcset="${file('dark')}">` +
    `<img src="${file('light')}" width="${width}" alt="${esc(card.label)}"></picture>`;
  return link ? `<a href="${esc(link)}">${image}</a>` : image;
}

const block = (...pictures) => `<p align="center">\n${pictures.map((p) => `  ${p}`).join('\n')}\n</p>`;
const pairs = (list) => Array.from({ length: Math.ceil(list.length / 2) }, (_, i) => list.slice(i * 2, i * 2 + 2));

const readme = ['<!-- Made by profile/render.mjs. Edit profile/config.json, not this file. -->'];
readme.push(block(picture(await draw(header), '100%')));
readme.push(block(picture(await draw(about), '100%')));
readme.push(block(picture(await draw(stack), '100%')));
readme.push(block(picture(await draw(stats), '49%'), picture(await draw(languageCard), '49%')));
readme.push(block(picture(await draw(streakCard), '100%')));
readme.push(block(picture(await draw(projectsHeading), '100%')));
for (const pair of pairs(projects)) {
  const row = [];
  for (const p of pair) row.push(picture(await draw(p.draw), '49%', p.link));
  readme.push(block(...row));
}
const buttons = [];
for (const l of links) {
  if (!l.url) console.warn(`The ${l.name} button has no url in config.json, so it is not clickable yet.`);
  buttons.push(picture(await draw(l.draw), '23%', l.url));
}
readme.push(block(...buttons));
readme.push(block(picture(await draw(footer), '100%')));
await writeFile(new URL('README.md', root), readme.join('\n\n') + '\n');

const files = await readdir(cardsDir);
console.log(`Drew ${files.length} files${isSample ? ' with sample data' : ''} and wrote README.md.`);
