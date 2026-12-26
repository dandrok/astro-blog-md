import { describe, expect, it, vi } from 'vitest';
import { nextTheme, transitionTheme } from '../lib/theme-fx';
import { THEME_NAMES } from '../lib/terminal/theme';

describe('nextTheme', () => {
  it('cycles through all terminal themes and wraps around', () => {
    expect(nextTheme('matrix')).toBe('amber');
    expect(nextTheme(THEME_NAMES[THEME_NAMES.length - 1])).toBe(THEME_NAMES[0]);
    expect(nextTheme('unknown')).toBe(THEME_NAMES[0]);
  });
});

describe('transitionTheme', () => {
  it('invokes the midpoint callback immediately when no runner is mounted', () => {
    const onMidpoint = vi.fn();
    transitionTheme('nord', onMidpoint);
    expect(onMidpoint).toHaveBeenCalledTimes(1);
  });
});
