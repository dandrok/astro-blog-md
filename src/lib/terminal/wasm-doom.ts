/**
 * Lifecycle-safe WebAssembly DOOM runner wrapping `doom.wasm` (from `wasm-doom`).
 *
 * Unlike `wasm-doom`'s built-in wrapper, this module exposes `stop()` via an
 * AbortController, prevents `Space`/arrow page scrolling, prevents key-repeat
 * event queue flooding, supports optional WASD bindings, and handles clean exit
 * if the player chooses Quit inside Doom's menu.
 */

export const DOOM_WIDTH = 640;
export const DOOM_HEIGHT = 400;

const DOOM_KEYS = {
  backspace: 127,
  enter: 13,
  escape: 27,
  space: 32,
  left: 172,
  up: 173,
  right: 174,
  down: 175,
  ctrl: 157,
  shift: 182,
  alt: 184,
} as const;

type WasmDoomExports = {
  main: () => void;
  doom_loop_step: () => void;
  add_browser_event: (type: 0 | 1, keyCode: number) => void;
};

/** Map a DOM KeyboardEvent to a Doom keycode, or null if unhandled. */
export function mapDoomKey(
  event: Pick<KeyboardEvent, 'key'>,
  opts: { wasd?: boolean } = {},
): number | null {
  const lower = event.key.toLowerCase();
  if (opts.wasd) {
    if (lower === 'w') return DOOM_KEYS.up;
    if (lower === 's') return DOOM_KEYS.down;
    if (lower === 'a') return DOOM_KEYS.left;
    if (lower === 'd') return DOOM_KEYS.right;
    if (lower === 'e') return DOOM_KEYS.space;
    if (lower === 'f' || lower === 'j') return DOOM_KEYS.ctrl;
  }

  switch (event.key) {
    case 'Backspace':
      return DOOM_KEYS.backspace;
    case 'Tab':
      return 9;
    case 'Enter':
      return DOOM_KEYS.enter;
    case 'Shift':
      return DOOM_KEYS.shift;
    case 'Control':
      return DOOM_KEYS.ctrl;
    case 'Alt':
      return DOOM_KEYS.alt;
    case 'Escape':
      return DOOM_KEYS.escape;
    case ' ':
      return DOOM_KEYS.space;
    case 'ArrowLeft':
      return DOOM_KEYS.left;
    case 'ArrowUp':
      return DOOM_KEYS.up;
    case 'ArrowRight':
      return DOOM_KEYS.right;
    case 'ArrowDown':
      return DOOM_KEYS.down;
    default: {
      const fnMatch = /^F(\d{1,2})$/.exec(event.key);
      if (fnMatch) {
        const n = Number(fnMatch[1]);
        if (n >= 1 && n <= 12) return 186 + n;
      }
      if (lower.length === 1) {
        const code = lower.charCodeAt(0);
        if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57) || ',.-=/;[]\\'.includes(lower)) {
          return code;
        }
      }
      return null;
    }
  }
}

export type WasmDoomHandle = {
  stop: () => void;
  setWasd: (enabled: boolean) => void;
};

export async function startWasmDoom(opts: {
  canvas: HTMLCanvasElement;
  wasmUrl?: string;
  wasd?: boolean;
  signal?: AbortSignal;
  onStatus?: (status: string) => void;
  onExit: () => void;
}): Promise<WasmDoomHandle> {
  const ctx = opts.canvas.getContext('2d');
  if (!ctx) throw new Error('2d canvas context unavailable');

  opts.canvas.width = DOOM_WIDTH;
  opts.canvas.height = DOOM_HEIGHT;

  const controller = new AbortController();
  const { signal } = controller;
  let wasdEnabled = opts.wasd ?? true;
  let rafId = 0;
  let stopped = false;
  let exports: WasmDoomExports | null = null;
  const heldKeys = new Set<number>();

  const releaseAll = () => {
    if (!exports) {
      heldKeys.clear();
      return;
    }
    for (const code of heldKeys) {
      try {
        exports.add_browser_event(1, code);
      } catch {
        // ignore if WASM already exited
      }
    }
    heldKeys.clear();
  };

  const stop = (notifyExit = true) => {
    if (stopped) return;
    stopped = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    releaseAll();
    controller.abort();
    if (notifyExit) opts.onExit();
  };

  opts.signal?.addEventListener('abort', () => stop(true), { once: true, signal });
  if (opts.signal?.aborted) {
    stop(true);
    return { stop: () => stop(true), setWasd: () => {} };
  }

  const handle: WasmDoomHandle = {
    stop: () => stop(true),
    setWasd: (enabled: boolean) => {
      releaseAll();
      wasdEnabled = enabled;
    },
  };

  const onKey = (event: KeyboardEvent) => {
    if (stopped) return;
    if (event.metaKey) return;
    if (event.key === 'Tab') {
      if (event.type === 'keydown') releaseAll();
      return;
    }
    const doomCode = mapDoomKey(event, { wasd: wasdEnabled });
    if (
      event.target instanceof Element &&
      event.target.closest('.doom-bar') &&
      (event.key === 'Enter' || event.key === ' ') &&
      (event.type === 'keydown' || doomCode === null || !heldKeys.has(doomCode))
    ) {
      return;
    }
    if (event.type === 'keydown' && event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      event.stopPropagation();
      stop();
      return;
    }
    if (doomCode === null) return;

    event.preventDefault();
    event.stopPropagation();
    if (!exports) return;

    if (event.type === 'keydown') {
      if (event.repeat || heldKeys.has(doomCode)) return;
      heldKeys.add(doomCode);
      exports.add_browser_event(0, doomCode);
    } else if (heldKeys.delete(doomCode)) {
      exports.add_browser_event(1, doomCode);
    }
  };

  window.addEventListener('keydown', onKey, { capture: true, signal });
  window.addEventListener('keyup', onKey, { capture: true, signal });
  window.addEventListener('blur', releaseAll, { signal });

  try {
    opts.onStatus?.('fetching doom.wasm…');
    const response = await fetch(opts.wasmUrl ?? '/doom/doom.wasm', { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    if (stopped) return handle;

    opts.onStatus?.('starting engine…');
    const memory = new WebAssembly.Memory({ initial: 108 });
    const frameImage = ctx.createImageData(DOOM_WIDTH, DOOM_HEIGHT);
    const noop = () => {};

    const { instance } = await WebAssembly.instantiate(bytes, {
      js: {
        js_console_log: noop,
        js_stdout: noop,
        js_stderr: noop,
        js_draw_screen: (ptr: number) => {
          const pixels = new Uint8ClampedArray(memory.buffer, ptr, DOOM_WIDTH * DOOM_HEIGHT * 4);
          frameImage.data.set(pixels);
          ctx.putImageData(frameImage, 0, 0);
        },
        js_milliseconds_since_start: () => performance.now(),
      },
      env: { memory },
    });

    if (stopped) return handle;
    exports = instance.exports as unknown as WasmDoomExports;
    exports.main();
    opts.onStatus?.('running · 640×400');

    const tick = () => {
      if (stopped || !exports) return;
      try {
        exports.doom_loop_step();
      } catch {
        // I_Quit in WASM triggers a trap; exit cleanly back to the terminal.
        stop();
        return;
      }
      if (!stopped) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return handle;
  } catch (error) {
    if (!stopped) {
      stop(false);
      throw error;
    }
    return handle;
  }
}
