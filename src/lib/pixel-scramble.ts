/**
 * Stepped terminal block-glyph scramble on hover/focus or on-demand calls for
 * `[data-pixel-scramble]` elements and `[data-scramble-group]` rows.
 */

const BLOCK_GLYPHS = '░▒▓█';

export function scrambleFrame(
  target: string,
  progress: number,
  random: () => number = Math.random
): string {
  if (progress >= 1) return target;
  const clamped = Math.max(0, progress);
  const locked = Math.floor(clamped * target.length);
  let out = '';
  for (let i = 0; i < target.length; i++) {
    const ch = target[i];
    if (i < locked || ch === ' ') {
      out += ch;
    } else {
      out += BLOCK_GLYPHS[Math.floor(random() * BLOCK_GLYPHS.length)];
    }
  }
  return out;
}

export type Scrambler = {
  trigger: (el: Element, delayMs?: number) => void;
  destroy: () => void;
};

export function createScrambler(durationMs = 220, stepMs = 36): Scrambler {
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const activeTimers = new Map<Element, number>();
  const delayedTimers = new Map<Element, number>();

  const stop = (el: Element) => {
    const delayId = delayedTimers.get(el);
    if (delayId !== undefined) {
      window.clearTimeout(delayId);
      delayedTimers.delete(el);
    }
    const rafId = activeTimers.get(el);
    if (rafId !== undefined) {
      window.cancelAnimationFrame(rafId);
      activeTimers.delete(el);
    }
    const htmlEl = el as HTMLElement;
    const original = htmlEl.dataset.scrambleOriginal;
    if (original !== undefined) {
      el.textContent = original;
      delete htmlEl.dataset.scrambleOriginal;
    }
  };

  const startScramble = (el: Element) => {
    const htmlEl = el as HTMLElement;
    const initial = el.textContent ?? '';
    if (!initial) return;
    htmlEl.dataset.scrambleOriginal = initial;

    const start = performance.now();
    let lastStep = -1;

    const tick = (now: number) => {
      const target = htmlEl.dataset.scrambleOriginal ?? initial;
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      const step = Math.floor(elapsed / stepMs);
      if (progress >= 1) {
        el.textContent = target;
        delete htmlEl.dataset.scrambleOriginal;
        activeTimers.delete(el);
        return;
      }
      if (step !== lastStep) {
        lastStep = step;
        el.textContent = scrambleFrame(target, progress);
      }
      activeTimers.set(el, window.requestAnimationFrame(tick));
    };

    activeTimers.set(el, window.requestAnimationFrame(tick));
  };

  const trigger = (el: Element, delayMs = 0) => {
    if (motionQuery.matches) return;
    stop(el);
    if (delayMs > 0) {
      const id = window.setTimeout(() => {
        delayedTimers.delete(el);
        startScramble(el);
      }, delayMs);
      delayedTimers.set(el, id);
      return;
    }
    startScramble(el);
  };

  return {
    trigger,
    destroy: () => {
      for (const el of delayedTimers.keys()) stop(el);
      for (const el of activeTimers.keys()) stop(el);
    },
  };
}

export function mountPixelScramble(durationMs = 220, stepMs = 36): Scrambler {
  const scrambler = createScrambler(durationMs, stepMs);

  const onEnter = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const group = target.closest('[data-scramble-group]');
    if (group) {
      if (
        event instanceof MouseEvent &&
        event.relatedTarget instanceof Node &&
        group.contains(event.relatedTarget)
      ) {
        return;
      }
      for (const child of group.querySelectorAll('[data-pixel-scramble]')) {
        scrambler.trigger(child);
      }
      return;
    }

    const el = target.closest('[data-pixel-scramble]');
    if (!el) return;
    if (
      event instanceof MouseEvent &&
      event.relatedTarget instanceof Node &&
      el.contains(event.relatedTarget)
    ) {
      return;
    }
    scrambler.trigger(el);
  };

  document.addEventListener('mouseover', onEnter, { passive: true });
  document.addEventListener('focusin', onEnter);

  return {
    trigger: scrambler.trigger,
    destroy: () => {
      scrambler.destroy();
      document.removeEventListener('mouseover', onEnter);
      document.removeEventListener('focusin', onEnter);
    },
  };
}
