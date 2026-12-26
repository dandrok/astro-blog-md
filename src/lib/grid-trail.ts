/**
 * Interactive grid pixel trail and full-viewport paint transitions drawn on a
 * fixed viewport canvas.
 */

export type GridCell = {
  col: number;
  row: number;
};

export type GridTrailHandle = {
  playPaint: (incomingTheme: string, onMidpoint?: () => void) => void;
  cancelPaint: () => void;
  destroy: () => void;
};

type Rgb = readonly [number, number, number];

type ActiveCell = GridCell & {
  bornAt: number;
  decayMs: number;
  peakAlpha: number;
  rgb: Rgb;
  holdRatio: number;
};

export type GridTrailOptions = {
  cellSize?: number;
  decayMs?: number;
  maxPeakAlpha?: number;
};

const DEFAULT_CELL_SIZE = 12;
const DEFAULT_DECAY_MS = 520;
const DEFAULT_PEAK_ALPHA = 0.92;
const MAX_ACTIVE_CELLS = 160;

/**
 * Per-theme multi-color palettes matching the terminal aesthetic while giving
 * vibrant cell-to-cell contrast like GitHub's grid effect.
 */
const THEME_CLUSTER_HEX: Record<string, readonly string[]> = {
  matrix: ['#00ff41', '#28c840', '#22d3ee', '#38bdf8', '#facc15', '#fb923c', '#ff5f57', '#4f9f63'],
  amber: ['#ffb454', '#facc15', '#fb923c', '#ff5f57', '#4ade80', '#38bdf8', '#c08a36'],
  nord: ['#88c0d0', '#81a1c1', '#5e81ac', '#a3be8c', '#ebcb8b', '#d08770', '#bf616a'],
  light: ['#28c840', '#0b6b1f', '#38bdf8', '#2563eb', '#f59e0b', '#fb923c', '#ef4444', '#4b5563'],
  mono: ['#ffffff', '#d8dee6', '#98a2ae', '#7f8894', '#4b5563'],
};

export function cellForPoint(x: number, y: number, cellSize: number): GridCell {
  const size = cellSize > 0 ? cellSize : DEFAULT_CELL_SIZE;
  return {
    col: Math.floor(x / size),
    row: Math.floor(y / size),
  };
}

export function parseHexColor(value: string): Rgb | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith('#')) return null;
  const hex = trimmed.slice(1);
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return null;
}

export function clusterColorsForTheme(
  themeName: string | undefined,
  fallbackAccent: Rgb,
  fallbackDim: Rgb
): Rgb[] {
  const hexes = themeName ? THEME_CLUSTER_HEX[themeName] : undefined;
  if (!hexes) return [fallbackAccent, fallbackDim];
  const parsed = hexes.map(parseHexColor).filter((rgb): rgb is Rgb => rgb !== null);
  return parsed.length > 0 ? parsed : [fallbackAccent, fallbackDim];
}

/**
 * Picks a random color from `colors`, favoring a different hue from `prev` most
 * of the time while still allowing occasional short same-color pairs.
 */
export function pickCellColor(
  colors: readonly Rgb[],
  prev?: Rgb,
  random: () => number = Math.random
): Rgb {
  if (colors.length <= 1) return colors[0];
  if (prev && random() < 0.82) {
    const others = colors.filter((c) => c !== prev);
    if (others.length > 0) {
      return others[Math.floor(random() * others.length)];
    }
  }
  return colors[Math.floor(random() * colors.length)];
}

export function cellAlpha(
  bornAt: number,
  now: number,
  decayMs: number,
  peakAlpha: number,
  holdRatio = 0.3
): number {
  const age = now - bornAt;
  if (age <= 0) return peakAlpha;
  if (age >= decayMs) return 0;
  const progress = age / decayMs;
  if (progress <= holdRatio) return peakAlpha;
  const fade = 1 - (progress - holdRatio) / (1 - holdRatio);
  return peakAlpha * fade * fade;
}

function readToken(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function readCellSize(fallback: number): number {
  const raw = readToken('--grid-size', `${fallback}px`);
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 4 ? parsed : fallback;
}

export function mountGridTrail(
  canvas: HTMLCanvasElement,
  options: GridTrailOptions = {}
): GridTrailHandle {
  const context = canvas.getContext('2d');
  if (!context) {
    return {
      playPaint: (_t, onMidpoint) => onMidpoint?.(),
      cancelPaint: () => {},
      destroy: () => {},
    };
  }
  const ctx: CanvasRenderingContext2D = context;

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = motionQuery.matches;

  const baseDecayMs = options.decayMs ?? DEFAULT_DECAY_MS;
  const maxPeakAlpha = options.maxPeakAlpha ?? DEFAULT_PEAK_ALPHA;

  let cellSize = options.cellSize ?? readCellSize(DEFAULT_CELL_SIZE);
  let paletteColors: Rgb[] = clusterColorsForTheme(
    document.documentElement.dataset.theme ?? 'matrix',
    [0, 255, 65],
    [79, 159, 99]
  );
  let width = 0;
  let height = 0;
  let rafId = 0;
  let midpointTimer = 0;
  let pendingMidpoint: (() => void) | null = null;
  let lastCell: GridCell | null = null;
  let lastColor: Rgb | undefined;

  const active = new Map<string, ActiveCell>();
  let burstCells: ActiveCell[] = [];
  const backdrop = canvas.parentElement;

  const syncPalette = () => {
    cellSize = options.cellSize ?? readCellSize(DEFAULT_CELL_SIZE);
    const accent = parseHexColor(readToken('--accent', '#00ff41')) ?? [0, 255, 65];
    const dim = parseHexColor(readToken('--dim', '#4f9f63')) ?? [79, 159, 99];
    const theme = document.documentElement.dataset.theme || 'matrix';
    paletteColors = clusterColorsForTheme(theme, accent, dim);
  };

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.offsetWidth;
    height = canvas.offsetHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const setBurstOverlay = (elevated: boolean) => {
    if (!backdrop) return;
    backdrop.classList.toggle('is-bursting', elevated);
  };

  const clearTrail = () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (midpointTimer !== 0) {
      window.clearTimeout(midpointTimer);
      midpointTimer = 0;
    }
    pendingMidpoint = null;
    active.clear();
    burstCells = [];
    setBurstOverlay(false);
    lastCell = null;
    ctx.clearRect(0, 0, width, height);
  };

  const activate = (cell: GridCell, bornAt: number) => {
    if (cell.col < 0 || cell.row < 0 || cell.col * cellSize >= width || cell.row * cellSize >= height) {
      return;
    }
    const key = `${cell.col}:${cell.row}`;
    const existing = active.get(key);
    if (existing && bornAt - existing.bornAt < 60) {
      return;
    }
    if (!existing && active.size >= MAX_ACTIVE_CELLS) {
      const oldestKey = active.keys().next().value;
      if (oldestKey !== undefined) active.delete(oldestKey);
    }
    const rgb = pickCellColor(paletteColors, lastColor);
    lastColor = rgb;
    active.set(key, {
      col: cell.col,
      row: cell.row,
      bornAt,
      decayMs: baseDecayMs,
      peakAlpha: maxPeakAlpha,
      rgb,
      holdRatio: 0.3,
    });
  };

  const drawFrame = (now: number) => {
    rafId = 0;
    ctx.clearRect(0, 0, width, height);

    const drawSize = Math.max(cellSize - 1, 1);

    for (const [key, cell] of active) {
      const alpha = cellAlpha(cell.bornAt, now, cell.decayMs, cell.peakAlpha, cell.holdRatio);
      if (alpha <= 0.01) {
        active.delete(key);
        continue;
      }
      const [r, g, b] = cell.rgb;
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
      ctx.fillRect(cell.col * cellSize + 1, cell.row * cellSize + 1, drawSize, drawSize);
    }

    if (burstCells.length > 0) {
      const remaining: ActiveCell[] = [];
      for (const cell of burstCells) {
        if (now < cell.bornAt) {
          remaining.push(cell);
          continue;
        }
        const alpha = cellAlpha(cell.bornAt, now, cell.decayMs, cell.peakAlpha, cell.holdRatio);
        if (alpha <= 0.01) continue;
        remaining.push(cell);
        const [r, g, b] = cell.rgb;
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.fillRect(cell.col * cellSize + 1, cell.row * cellSize + 1, drawSize, drawSize);
      }
      burstCells = remaining;
      if (burstCells.length === 0) {
        setBurstOverlay(false);
      }
    }

    if ((active.size > 0 || burstCells.length > 0) && !document.hidden) {
      rafId = window.requestAnimationFrame(drawFrame);
    }
  };

  const scheduleDraw = () => {
    if (!reducedMotion && rafId === 0 && !document.hidden) {
      rafId = window.requestAnimationFrame(drawFrame);
    }
  };

  const playPaint: GridTrailHandle['playPaint'] = (incomingTheme, onMidpoint) => {
    if (reducedMotion || document.hidden) {
      onMidpoint?.();
      return;
    }

    const burstColors = clusterColorsForTheme(
      incomingTheme,
      paletteColors[0] ?? [0, 255, 65],
      paletteColors[1] ?? [79, 159, 99]
    );
    const now = performance.now();
    const cells: ActiveCell[] = [];
    const cols = Math.ceil(width / cellSize);
    const rows = Math.ceil(height / cellSize);
    const spanRows = Math.max(1, rows - 1);

    for (let row = 0; row < rows; row++) {
      const rowFrac = row / spanRows;
      for (let col = 0; col < cols; col++) {
        if (Math.random() > 0.62) continue;
        cells.push({
          col,
          row,
          bornAt: now + rowFrac * 240 + Math.random() * 55,
          decayMs: 240 + Math.random() * 90,
          peakAlpha: 0.88,
          rgb: burstColors[Math.floor(Math.random() * burstColors.length)],
          holdRatio: 0.35,
        });
      }
    }

    burstCells = cells;
    if (burstCells.length > 0) {
      setBurstOverlay(true);
      scheduleDraw();
    }

    if (midpointTimer !== 0) window.clearTimeout(midpointTimer);
    pendingMidpoint = onMidpoint ?? null;
    midpointTimer = window.setTimeout(() => {
      midpointTimer = 0;
      const cb = pendingMidpoint;
      pendingMidpoint = null;
      cb?.();
    }, 170);
  };

  const cancelPaint = () => {
    if (midpointTimer !== 0) {
      window.clearTimeout(midpointTimer);
      midpointTimer = 0;
    }
    pendingMidpoint = null;
    burstCells = [];
    setBurstOverlay(false);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (reducedMotion || event.pointerType === 'touch') return;
    const current = cellForPoint(event.clientX, event.clientY, cellSize);
    if (lastCell && current.col === lastCell.col && current.row === lastCell.row) {
      return;
    }
    lastCell = current;
    activate(current, performance.now());
    scheduleDraw();
  };

  const onPointerLeave = () => {
    lastCell = null;
  };

  const onVisibilityChange = () => {
    if (document.hidden && rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    } else if (!reducedMotion && !document.hidden && (active.size > 0 || burstCells.length > 0)) {
      scheduleDraw();
    }
  };

  const onMotionChange = (event: MediaQueryListEvent) => {
    reducedMotion = event.matches;
    if (reducedMotion) {
      const pending = pendingMidpoint;
      clearTrail();
      pending?.();
    } else {
      resize();
      syncPalette();
    }
  };

  const themeObserver = new MutationObserver(() => {
    syncPalette();
  });

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;

  resize();
  syncPalette();

  window.addEventListener('resize', resize, { passive: true });
  resizeObserver?.observe(canvas);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerleave', onPointerLeave, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  motionQuery.addEventListener('change', onMotionChange);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  return {
    playPaint,
    cancelPaint,
    destroy: () => {
      clearTrail();
      window.removeEventListener('resize', resize);
      resizeObserver?.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      motionQuery.removeEventListener('change', onMotionChange);
      themeObserver.disconnect();
    },
  };
}
