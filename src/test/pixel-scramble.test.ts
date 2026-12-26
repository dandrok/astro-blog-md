import { describe, expect, it } from 'vitest';
import { scrambleFrame } from '../lib/pixel-scramble';

describe('scrambleFrame', () => {
  it('replaces unlocked characters with block glyphs and preserves length', () => {
    const out = scrambleFrame('~/.file', 0, () => 0.5);
    expect(out).toHaveLength(7);
    expect(out).toBe('▓▓▓▓▓▓▓');
  });

  it('locks characters left-to-right as progress advances and returns exact text at 1', () => {
    const mid = scrambleFrame('~/.file', 0.5, () => 0);
    expect(mid.startsWith('~/.')).toBe(true);
    expect(mid.slice(3)).toBe('░░░░');
    expect(scrambleFrame('~/.file', 1)).toBe('~/.file');
  });
});
