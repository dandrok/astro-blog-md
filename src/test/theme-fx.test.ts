import { describe, expect, it, vi } from 'vitest';
import { cancelThemeTransition, nextTheme, transitionTheme, upsertThemeConfig } from '../lib/theme-fx';
import { THEME_NAMES } from '../lib/terminal/theme';

describe('nextTheme', () => {
  it('cycles through all terminal themes and wraps around', () => {
    expect(nextTheme('matrix')).toBe('amber');
    expect(nextTheme(THEME_NAMES[THEME_NAMES.length - 1])).toBe(THEME_NAMES[0]);
    expect(nextTheme('unknown')).toBe(THEME_NAMES[0]);
  });
});

describe('upsertThemeConfig', () => {
  it('removes all whitespace-variant theme assignments and appends one authoritative line', () => {
    const raw = '# config\n  theme = matrix\nfont=mono\ntheme=amber\n';
    expect(upsertThemeConfig(raw, 'nord')).toBe('# config\nfont=mono\ntheme=nord\n');
  });

  it('preserves trailing spaces in retained prompt assignments while dropping trailing blank lines', () => {
    const raw = 'theme=matrix\nprompt={user}@host:{path}$ \n\n';
    expect(upsertThemeConfig(raw, 'amber')).toBe('prompt={user}@host:{path}$ \ntheme=amber\n');
  });

  it('handles empty config text', () => {
    expect(upsertThemeConfig('', 'light')).toBe('theme=light\n');
  });
});

describe('transitionTheme', () => {
  it('invokes the midpoint callback immediately when no runner is mounted', () => {
    const onMidpoint = vi.fn();
    cancelThemeTransition();
    transitionTheme('nord', onMidpoint);
    expect(onMidpoint).toHaveBeenCalledTimes(1);
  });
});
