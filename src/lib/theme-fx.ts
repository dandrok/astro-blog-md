/**
 * Top-right theme switcher and unified `paint` transition coordinator.
 *
 * Works identically whether the theme changes from the header button or from
 * terminal commands (`theme set`, `theme reset`, editing `site.conf`).
 */

import { THEME_NAMES, type ThemeName } from './terminal/theme';
import type { GridTrailHandle } from './grid-trail';
import type { Scrambler } from './pixel-scramble';

export const THEME_STORAGE_KEY = 'dotfile.theme.v1';

const CASCADE_SELECTOR = [
  '.brand',
  '.titlebar .name',
  '.titlebar .door',
  '.titlebar .stat',
  '.suggest button',
  '.writing-head h2',
  '.writing-head .count',
  '.row .date',
  '.row .title',
  '.more:not([hidden])',
  '.article-head h1',
  '.prose h2',
  '.prose h3',
  '.site-footer a',
].join(', ');

type TransitionRunner = (incoming: ThemeName, onMidpoint: () => void) => void;
let activeRunner: TransitionRunner | null = null;
let activeCancel: (() => void) | null = null;

export function nextTheme(current: string | undefined): ThemeName {
  const index = THEME_NAMES.indexOf((current ?? '') as ThemeName);
  return THEME_NAMES[(index + 1) % THEME_NAMES.length];
}

/**
 * Strips all existing `theme` assignments matching `parseConfig`'s whitespace
 * rules and appends one authoritative `theme=<value>` line.
 */
export function upsertThemeConfig(configText: string, theme: ThemeName): string {
  const kept = configText.split('\n').filter((line) => {
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith('#')) return true;
    const eq = trimmed.indexOf('=');
    return eq < 0 || trimmed.slice(0, eq).trim() !== 'theme';
  });
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') {
    kept.pop();
  }
  return kept.length > 0 ? `${kept.join('\n')}\ntheme=${theme}\n` : `theme=${theme}\n`;
}

/**
 * Cancels any pending paint transition and its midpoint callback.
 */
export function cancelThemeTransition(): void {
  activeCancel?.();
}

/**
 * Runs the active top-to-bottom grid paint + text decode transition and invokes
 * `onMidpoint` as the wave covers the viewport. Falls back to `onMidpoint()`
 * immediately if controls are not mounted.
 */
export function transitionTheme(incoming: ThemeName, onMidpoint: () => void): void {
  if (activeRunner) {
    activeRunner(incoming, onMidpoint);
  } else {
    onMidpoint();
  }
}

function applyThemeChoice(theme: ThemeName) {
  document.documentElement.style.removeProperty('--accent');
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage failures
  }
  window.dispatchEvent(new CustomEvent('dotfile:theme-change', { detail: { theme } }));
}

export function mountThemeControls(grid: GridTrailHandle, scrambler: Scrambler): () => void {
  const themeBtn = document.getElementById('theme-toggle-btn');
  let transitionSeq = 0;
  let pendingTheme: ThemeName | null = null;

  const syncLabel = () => {
    pendingTheme = null;
    if (!(themeBtn instanceof HTMLButtonElement)) return;
    const currentTheme = document.documentElement.dataset.theme || 'matrix';
    if (!themeBtn.dataset.scrambleOriginal) {
      themeBtn.textContent = `theme:${currentTheme}`;
    } else {
      themeBtn.dataset.scrambleOriginal = `theme:${currentTheme}`;
    }
  };

  const cascadeTextWave = (spreadMs: number) => {
    const viewHeight = Math.max(window.innerHeight, 1);
    for (const el of document.querySelectorAll(CASCADE_SELECTOR)) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= viewHeight) continue;
      const frac = Math.max(0, Math.min(1, rect.top / viewHeight));
      scrambler.trigger(el, Math.round(frac * spreadMs));
    }
  };

  activeCancel = () => {
    transitionSeq++;
    pendingTheme = null;
    grid.cancelPaint();
  };

  activeRunner = (incoming, onMidpoint) => {
    const seq = ++transitionSeq;
    pendingTheme = incoming;
    if (themeBtn instanceof HTMLButtonElement) {
      themeBtn.dataset.scrambleOriginal = `theme:${incoming}`;
      scrambler.trigger(themeBtn);
    }
    cascadeTextWave(260);
    grid.playPaint(incoming, () => {
      if (seq !== transitionSeq) return;
      pendingTheme = null;
      onMidpoint();
    });
  };

  const onThemeClick = () => {
    const current = pendingTheme ?? document.documentElement.dataset.theme ?? 'matrix';
    const incoming = nextTheme(current);
    transitionTheme(incoming, () => applyThemeChoice(incoming));
  };

  const themeObserver = new MutationObserver(syncLabel);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  syncLabel();
  themeBtn?.addEventListener('click', onThemeClick);

  return () => {
    activeRunner = null;
    activeCancel = null;
    themeObserver.disconnect();
    themeBtn?.removeEventListener('click', onThemeClick);
  };
}
