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

export function nextTheme(current: string | undefined): ThemeName {
  const index = THEME_NAMES.indexOf((current ?? '') as ThemeName);
  return THEME_NAMES[(index + 1) % THEME_NAMES.length];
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

  const syncLabel = () => {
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

  activeRunner = (incoming, onMidpoint) => {
    if (themeBtn instanceof HTMLButtonElement) {
      themeBtn.dataset.scrambleOriginal = `theme:${incoming}`;
      scrambler.trigger(themeBtn);
    }
    cascadeTextWave(260);
    grid.playPaint(incoming, onMidpoint);
  };

  const onThemeClick = () => {
    const current = document.documentElement.dataset.theme || 'matrix';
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
    themeObserver.disconnect();
    themeBtn?.removeEventListener('click', onThemeClick);
  };
}
