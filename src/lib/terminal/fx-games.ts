/**
 * Pure, DOM-free terminal animations: live Matrix digital rain and an
 * interactive 3D spinning ASCII torus (`donut`). Rendered via ANSI escape
 * sequences so both run inside xterm.js and can be unit-tested in Node.
 */

export type Rgb = { r: number; g: number; b: number };

export function parseRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return { r: 0, g: 255, b: 65 };
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0,
  };
}

function ansiRgb({ r, g, b }: Rgb, scale = 1): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * scale)));
  return `\x1b[38;2;${clamp(r)};${clamp(g)};${clamp(b)}m`;
}

// -------------------------------------------------------------------- Matrix

const MATRIX_GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789ABCDEF';
const WHISPERS = ['wake up, neo.', 'follow the white rabbit.', 'there is no spoon.', 'can it run doom? yes.'];

export type MatrixDrop = {
  y: number;
  speed: number;
  length: number;
  chars: string[];
};

export type MatrixState = {
  cols: number;
  rows: number;
  accent: Rgb;
  bright: Rgb;
  drops: MatrixDrop[];
  speedMul: number;
  paused: boolean;
  ticks: number;
  whisper: { text: string; row: number; col: number; ttl: number } | null;
};

function randomGlyph(): string {
  return MATRIX_GLYPHS[Math.floor(Math.random() * MATRIX_GLYPHS.length)];
}

function makeDrop(rows: number, randomStart = true): MatrixDrop {
  const length = 6 + Math.floor(Math.random() * Math.max(8, Math.floor(rows * 0.65)));
  return {
    y: randomStart ? Math.random() * rows - length * 0.5 : -Math.random() * 8,
    speed: 0.38 + Math.random() * 0.72,
    length,
    chars: Array.from({ length: Math.max(rows, 40) }, () => randomGlyph()),
  };
}

export function createMatrix(opts: { cols: number; rows: number; accent: string; bright: string }): MatrixState {
  const cols = Math.max(1, opts.cols);
  const rows = Math.max(1, opts.rows);
  return {
    cols,
    rows,
    accent: parseRgb(opts.accent),
    bright: parseRgb(opts.bright),
    drops: Array.from({ length: cols }, () => makeDrop(rows, true)),
    speedMul: 1,
    paused: false,
    ticks: 0,
    whisper: null,
  };
}

export function resizeMatrix(state: MatrixState, cols: number, rows: number): void {
  state.cols = Math.max(1, cols);
  state.rows = Math.max(1, rows);
  while (state.drops.length < state.cols) state.drops.push(makeDrop(state.rows, true));
  if (state.drops.length > state.cols) state.drops.length = state.cols;
}

/** Handle a terminal key input. Returns true if the user wants to quit. */
export function handleMatrixKey(state: MatrixState, data: string): boolean {
  if (data === 'q' || data === 'Q' || data === '\x1b' || data === '\x03') return true;
  if (data === ' ') state.paused = !state.paused;
  else if (data === '\x1b[A' || data === '+' || data === '=') state.speedMul = Math.min(2.5, +(state.speedMul + 0.25).toFixed(2));
  else if (data === '\x1b[B' || data === '-') state.speedMul = Math.max(0.25, +(state.speedMul - 0.25).toFixed(2));
  else if (data === 'r' || data === 'R') state.drops = Array.from({ length: state.cols }, () => makeDrop(state.rows, true));
  return false;
}

export function stepMatrix(state: MatrixState): void {
  if (state.paused) return;
  state.ticks++;
  const worldRows = Math.max(4, state.rows - 1);

  for (let x = 0; x < state.drops.length; x++) {
    const drop = state.drops[x];
    drop.y += drop.speed * state.speedMul;
    if (Math.random() < 0.22) {
      const idx = Math.floor(Math.random() * drop.chars.length);
      drop.chars[idx] = randomGlyph();
    }
    if (drop.y - drop.length > worldRows) {
      state.drops[x] = makeDrop(worldRows, false);
    }
  }

  if (state.whisper) {
    state.whisper.ttl--;
    if (state.whisper.ttl <= 0) state.whisper = null;
  } else if (state.ticks % 130 === 45 && state.cols > 28) {
    const text = WHISPERS[Math.floor(Math.random() * WHISPERS.length)];
    state.whisper = {
      text,
      row: Math.max(1, Math.floor(worldRows * 0.45)),
      col: Math.max(1, Math.floor((state.cols - text.length) / 2)),
      ttl: 34,
    };
  }
}

export function renderMatrix(state: MatrixState): string {
  if (state.rows < 4 || state.cols < 12) {
    return `\x1b[1;1H${`too small (${state.cols}x${state.rows})`.slice(0, state.cols)}\x1b[K`;
  }
  const worldRows = state.rows - 1;
  const headColor = ansiRgb(state.bright, 1);
  const trailColors = [1, 0.78, 0.56, 0.38, 0.22].map((k) => ansiRgb(state.accent, k));
  const out: string[] = [];

  for (let y = 0; y < worldRows; y++) {
    let line = '';
    let activeColor = '';
    for (let x = 0; x < state.cols; x++) {
      const w = state.whisper;
      if (w && y === w.row && x >= w.col && x < w.col + w.text.length) {
        if (activeColor !== headColor) {
          line += headColor;
          activeColor = headColor;
        }
        line += w.text[x - w.col];
        continue;
      }

      const drop = state.drops[x];
      const head = Math.floor(drop.y);
      const dist = head - y;
      if (dist < 0 || dist >= drop.length) {
        if (activeColor) {
          line += '\x1b[0m';
          activeColor = '';
        }
        line += ' ';
        continue;
      }

      const color =
        dist === 0
          ? headColor
          : trailColors[Math.min(trailColors.length - 1, Math.floor((dist / drop.length) * trailColors.length))];
      if (color !== activeColor) {
        line += color;
        activeColor = color;
      }
      const ch = drop.chars[Math.abs(y) % drop.chars.length];
      line += ch;
    }
    if (activeColor) line += '\x1b[0m';
    out.push(`\x1b[${y + 1};1H${line}\x1b[K`);
  }

  const hud = ` MATRIX · space ${state.paused ? 'resume' : 'pause'} · ↑/↓ speed (${state.speedMul.toFixed(2)}x) · r reset · q/esc exit`;
  out.push(`\x1b[${worldRows + 1};1H\x1b[38;2;130;130;130m${hud.slice(0, state.cols)}\x1b[0m\x1b[K`);
  return out.join('');
}

// --------------------------------------------------------------------- Donut

const DONUT_CHARS = '.,-~:;=!*#$@';

export type DonutState = {
  cols: number;
  rows: number;
  accent: Rgb;
  bright: Rgb;
  a: number;
  b: number;
  va: number;
  vb: number;
  zoom: number;
  colorMode: 'theme' | 'spectrum';
  paused: boolean;
};

export function createDonut(opts: { cols: number; rows: number; accent: string; bright: string }): DonutState {
  return {
    cols: Math.max(1, opts.cols),
    rows: Math.max(1, opts.rows),
    accent: parseRgb(opts.accent),
    bright: parseRgb(opts.bright),
    a: 0.4,
    b: 0.2,
    va: 0.06,
    vb: 0.035,
    zoom: 1,
    colorMode: 'theme',
    paused: false,
  };
}

export function resizeDonut(state: DonutState, cols: number, rows: number): void {
  state.cols = Math.max(1, cols);
  state.rows = Math.max(1, rows);
}

/** Handle key input for Donut. Returns true if the user wants to quit. */
export function handleDonutKey(state: DonutState, data: string): boolean {
  if (data === 'q' || data === 'Q' || data === '\x1b' || data === '\x03') return true;
  if (data === ' ') state.paused = !state.paused;
  else if (data === 'c' || data === 'C') state.colorMode = state.colorMode === 'theme' ? 'spectrum' : 'theme';
  else if (data === '+' || data === '=') state.zoom = Math.min(1.6, +(state.zoom + 0.1).toFixed(2));
  else if (data === '-') state.zoom = Math.max(0.5, +(state.zoom - 0.1).toFixed(2));
  else if (data === '\x1b[A' || data === 'w' || data === 'W') state.va = Math.max(-0.18, state.va - 0.02);
  else if (data === '\x1b[B' || data === 's' || data === 'S') state.va = Math.min(0.18, state.va + 0.02);
  else if (data === '\x1b[D' || data === 'a' || data === 'A') state.vb = Math.max(-0.18, state.vb - 0.02);
  else if (data === '\x1b[C' || data === 'd' || data === 'D') state.vb = Math.min(0.18, state.vb + 0.02);
  return false;
}

export function stepDonut(state: DonutState): void {
  if (state.paused) return;
  state.a += state.va;
  state.b += state.vb;
}

function spectrumAnsi(level: number): string {
  const palette = [
    '\x1b[38;2;70;110;210m',
    '\x1b[38;2;80;190;220m',
    '\x1b[38;2;120;235;160m',
    '\x1b[38;2;245;210;90m',
    '\x1b[38;2;255;135;95m',
    '\x1b[38;2;255;245;245m',
  ];
  return palette[Math.min(palette.length - 1, Math.max(0, level))];
}

export function renderDonut(state: DonutState): string {
  const width = state.cols;
  if (state.rows < 5 || width < 16) {
    return `\x1b[1;1H${`too small (${width}x${state.rows})`.slice(0, width)}\x1b[K`;
  }
  const height = state.rows - 1;
  const size = width * height;
  const chars = new Array<string>(size).fill(' ');
  const levels = new Int8Array(size).fill(-1);
  const zbuf = new Float32Array(size);

  const cosA = Math.cos(state.a);
  const sinA = Math.sin(state.a);
  const cosB = Math.cos(state.b);
  const sinB = Math.sin(state.b);

  // Terminal cells are ~2x taller than wide, so scale X by 2x relative to Y.
  const k2 = 5;
  const scaleY = Math.min(height * 0.42, (width * 0.42) / 2) * state.zoom * 2.2;
  const scaleX = scaleY * 2;

  for (let theta = 0; theta < 6.28; theta += 0.08) {
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    for (let phi = 0; phi < 6.28; phi += 0.03) {
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const circleX = cosT + 2;
      const circleY = sinT;

      const x = circleX * (cosB * cosP + sinA * sinB * sinP) - circleY * cosA * sinB;
      const y = circleX * (sinB * cosP - sinA * cosB * sinP) + circleY * cosA * cosB;
      const z = k2 + cosA * circleX * sinP + circleY * sinA;
      const ooz = 1 / z;

      const xp = Math.floor(width / 2 + scaleX * ooz * x);
      const yp = Math.floor(height / 2 - scaleY * ooz * y);
      if (xp < 0 || xp >= width || yp < 0 || yp >= height) continue;

      const lum =
        cosP * cosT * sinB -
        cosA * cosT * sinP -
        sinA * sinT +
        cosB * (cosA * sinT - cosT * sinA * sinP);
      if (lum <= 0) continue;

      const idx = xp + yp * width;
      if (ooz > zbuf[idx]) {
        zbuf[idx] = ooz;
        const lumIdx = Math.min(DONUT_CHARS.length - 1, Math.floor(lum * 8));
        chars[idx] = DONUT_CHARS[lumIdx];
        levels[idx] = Math.min(5, Math.floor((lumIdx / (DONUT_CHARS.length - 1)) * 5.99));
      }
    }
  }

  const themeColors = [0.28, 0.45, 0.65, 0.85, 1].map((k) => ansiRgb(state.accent, k));
  themeColors.push(ansiRgb(state.bright, 1));

  const out: string[] = [];
  for (let y = 0; y < height; y++) {
    let line = '';
    let activeColor = '';
    for (let x = 0; x < width; x++) {
      const idx = x + y * width;
      const lvl = levels[idx];
      if (lvl < 0) {
        if (activeColor) {
          line += '\x1b[0m';
          activeColor = '';
        }
        line += ' ';
        continue;
      }
      const color = state.colorMode === 'spectrum' ? spectrumAnsi(lvl) : themeColors[lvl];
      if (color !== activeColor) {
        line += color;
        activeColor = color;
      }
      line += chars[idx];
    }
    if (activeColor) line += '\x1b[0m';
    out.push(`\x1b[${y + 1};1H${line}\x1b[K`);
  }

  const hud = ` DONUT · wasd/arrows spin · space ${state.paused ? 'resume' : 'pause'} · c ${state.colorMode} · +/- zoom · q/esc exit`;
  out.push(`\x1b[${height + 1};1H\x1b[38;2;130;130;130m${hud.slice(0, width)}\x1b[0m\x1b[K`);
  return out.join('');
}
