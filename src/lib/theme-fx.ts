/**
 * Top-right theme switcher and unified `paint` transition coordinator.
 *
 * Works identically whether the theme changes from the header button or from
 * terminal commands (`theme set`, `theme reset`, editing `site.conf`).
 */

import { THEME_NAMES, themeForScheme, type ThemeName } from './terminal/theme';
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

function applyThemeChoice(theme: ThemeName, persist = true) {
  document.documentElement.style.removeProperty('--accent');
  document.documentElement.dataset.theme = theme;
  try {
    if (persist) localStorage.setItem(THEME_STORAGE_KEY, theme);
    else localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
  window.dispatchEvent(new CustomEvent('dotfile:theme-change', { detail: { theme, auto: !persist } }));
}

function hasPinnedTheme(): boolean {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return Boolean(saved && (THEME_NAMES as string[]).includes(saved));
  } catch {
    return false;
  }
}

export function mountThemeControls(grid: GridTrailHandle, scrambler: Scrambler): () => void {
  const picker = document.getElementById('theme-picker');
  const themeBtn = document.getElementById('theme-toggle-btn');
  const themeMenu = document.getElementById('theme-menu');
  const options = [...(themeMenu?.querySelectorAll<HTMLButtonElement>('[data-theme-choice]') ?? [])];
  let transitionSeq = 0;

  const isOpen = () => themeMenu instanceof HTMLElement && !themeMenu.hidden;

  const setOpen = (open: boolean, restoreFocus = true) => {
    if (!(themeMenu instanceof HTMLElement) || !(themeBtn instanceof HTMLButtonElement)) return;
    themeMenu.hidden = !open;
    themeBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      const active = options.find((opt) => opt.classList.contains('is-active')) ?? options[0];
      active?.focus();
    } else if (restoreFocus && document.activeElement && themeMenu.contains(document.activeElement)) {
      themeBtn.focus();
    }
  };

  const syncLabel = () => {
    const currentTheme = document.documentElement.dataset.theme || 'matrix';
    const autoMode = !hasPinnedTheme();
    if (themeBtn instanceof HTMLButtonElement) {
      const nextText = `theme:${currentTheme}`;
      if (!themeBtn.dataset.scrambleOriginal) {
        themeBtn.textContent = nextText;
      } else {
        themeBtn.dataset.scrambleOriginal = nextText;
      }
    }
    for (const opt of options) {
      const choice = opt.dataset.themeChoice;
      const match = choice === 'auto' ? autoMode : !autoMode && choice === currentTheme;
      opt.classList.toggle('is-active', match);
      if (opt.getAttribute('role') === 'menuitemradio') {
        opt.setAttribute('aria-checked', match ? 'true' : 'false');
      }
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
    grid.cancelPaint();
  };

  activeRunner = (incoming, onMidpoint) => {
    const seq = ++transitionSeq;
    if (themeBtn instanceof HTMLButtonElement) {
      themeBtn.dataset.scrambleOriginal = `theme:${incoming}`;
      scrambler.trigger(themeBtn);
    }
    cascadeTextWave(260);
    grid.playPaint(incoming, () => {
      if (seq !== transitionSeq) return;
      onMidpoint();
    });
  };

  const selectChoice = (choice: string) => {
    setOpen(false);
    if (choice === 'auto') {
      const prefersLight = matchMedia('(prefers-color-scheme: light)').matches;
      const resolved = themeForScheme(prefersLight ? 'light' : 'dark');
      transitionTheme(resolved, () => applyThemeChoice(resolved, false));
      return;
    }
    if ((THEME_NAMES as string[]).includes(choice)) {
      const incoming = choice as ThemeName;
      transitionTheme(incoming, () => applyThemeChoice(incoming, true));
    }
  };

  const onThemeBtnClick = () => {
    if (!themeMenu) {
      const current = document.documentElement.dataset.theme ?? 'matrix';
      const incoming = nextTheme(current);
      transitionTheme(incoming, () => applyThemeChoice(incoming, true));
      return;
    }
    setOpen(!isOpen());
  };

  const onMenuClick = (event: Event) => {
    const target = (event.target as Element | null)?.closest?.<HTMLButtonElement>('[data-theme-choice]');
    const choice = target?.dataset.themeChoice;
    if (choice) selectChoice(choice);
  };

  const onDocumentClick = (event: Event) => {
    if (!isOpen() || !(event.target instanceof Node)) return;
    if (!picker?.contains(event.target)) setOpen(false, false);
  };

  const onFocusIn = (event: FocusEvent) => {
    if (!isOpen() || !(event.target instanceof Node)) return;
    if (!picker?.contains(event.target)) setOpen(false, false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isOpen()) return;
    if (event.key === 'Tab') {
      setOpen(false, false);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'j' || event.key === 'k') {
      event.preventDefault();
      const idx = options.indexOf(document.activeElement as HTMLButtonElement);
      const step = event.key === 'ArrowDown' || event.key === 'j' ? 1 : -1;
      const nextIdx = idx === -1 ? 0 : (idx + step + options.length) % options.length;
      options[nextIdx]?.focus();
      return;
    }
    const hotkey = event.key.toLowerCase();
    const matched = options.find((opt) => opt.dataset.hotkey === hotkey);
    const choice = matched?.dataset.themeChoice;
    if (choice) {
      event.preventDefault();
      selectChoice(choice);
    }
  };

  const themeObserver = new MutationObserver(syncLabel);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  syncLabel();
  themeBtn?.addEventListener('click', onThemeBtnClick);
  themeMenu?.addEventListener('click', onMenuClick);
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('dotfile:theme-change', syncLabel);

  return () => {
    activeRunner = null;
    activeCancel = null;
    themeObserver.disconnect();
    themeBtn?.removeEventListener('click', onThemeBtnClick);
    themeMenu?.removeEventListener('click', onMenuClick);
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('dotfile:theme-change', syncLabel);
  };
}
