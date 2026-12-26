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

type SavedTextNode = {
  node: Text;
  text: string;
};

function collectTextNodes(el: Element): SavedTextNode[] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: SavedTextNode[] = [];
  let current = walker.nextNode();
  while (current) {
    const text = current.nodeValue ?? '';
    if (text.length > 0) {
      nodes.push({ node: current as Text, text });
    }
    current = walker.nextNode();
  }
  return nodes;
}

export function createScrambler(durationMs = 220, stepMs = 36): Scrambler {
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const activeTimers = new Map<Element, number>();
  const delayedTimers = new Map<Element, number>();
  const savedNodes = new WeakMap<Element, SavedTextNode[]>();

  const restoreNodes = (el: Element) => {
    const htmlEl = el as HTMLElement;
    const nodes = savedNodes.get(el);
    if (nodes) {
      const override = htmlEl.dataset.scrambleOriginal;
      if (override !== undefined && nodes.length === 1 && el.childElementCount === 0) {
        nodes[0].node.nodeValue = override;
      } else {
        for (const entry of nodes) {
          entry.node.nodeValue = entry.text;
        }
      }
      savedNodes.delete(el);
      delete htmlEl.dataset.scrambleOriginal;
      return;
    }

    const original = htmlEl.dataset.scrambleOriginal;
    if (original !== undefined) {
      if (el.childElementCount === 0) {
        el.textContent = original;
      }
      delete htmlEl.dataset.scrambleOriginal;
    }
  };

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
    restoreNodes(el);
  };

  const startScramble = (el: Element) => {
    const htmlEl = el as HTMLElement;
    const nodes = collectTextNodes(el);
    if (nodes.length === 0) return;

    const pendingOverride = htmlEl.dataset.scrambleOriginal;
    if (pendingOverride !== undefined && nodes.length === 1 && el.childElementCount === 0) {
      nodes[0].text = pendingOverride;
    } else if (el.childElementCount === 0 && nodes.length === 1) {
      htmlEl.dataset.scrambleOriginal = nodes[0].text;
    }
    savedNodes.set(el, nodes);

    const start = performance.now();
    let lastStep = -1;

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      const step = Math.floor(elapsed / stepMs);
      if (progress >= 1) {
        restoreNodes(el);
        activeTimers.delete(el);
        return;
      }
      if (step !== lastStep) {
        lastStep = step;
        const override = htmlEl.dataset.scrambleOriginal;
        if (override !== undefined && nodes.length === 1 && el.childElementCount === 0) {
          nodes[0].text = override;
        }
        for (const entry of nodes) {
          entry.node.nodeValue = scrambleFrame(entry.text, progress);
        }
      }
      activeTimers.set(el, window.requestAnimationFrame(tick));
    };

    activeTimers.set(el, window.requestAnimationFrame(tick));
  };

  const trigger = (el: Element, delayMs = 0) => {
    stop(el);
    if (motionQuery.matches) return;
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
