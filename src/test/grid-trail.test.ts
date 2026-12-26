import { describe, expect, it } from 'vitest';
import {
  cellAlpha,
  cellForPoint,
  clusterColorsForTheme,
  parseHexColor,
  pickCellColor,
} from '../lib/grid-trail';

describe('cellForPoint', () => {
  it('snaps coordinates onto the 12px grid cell index', () => {
    expect(cellForPoint(0, 0, 12)).toEqual({ col: 0, row: 0 });
    expect(cellForPoint(11.9, 23.9, 12)).toEqual({ col: 0, row: 1 });
    expect(cellForPoint(24, 36, 12)).toEqual({ col: 2, row: 3 });
  });
});

describe('parseHexColor', () => {
  it('parses 3-digit and 6-digit hex colors', () => {
    expect(parseHexColor('#00ff41')).toEqual([0, 255, 65]);
    expect(parseHexColor('#fff')).toEqual([255, 255, 255]);
  });

  it('returns null for non-hex values', () => {
    expect(parseHexColor('rgb(0, 0, 0)')).toBeNull();
    expect(parseHexColor('#12345')).toBeNull();
  });
});

describe('clusterColorsForTheme', () => {
  it('returns multi-color palettes for color themes and monochrome for mono', () => {
    const matrix = clusterColorsForTheme('matrix', [0, 255, 65], [79, 159, 99]);
    expect(matrix.length).toBeGreaterThan(2);
    expect(matrix[0]).toEqual([0, 255, 65]);

    const mono = clusterColorsForTheme('mono', [255, 255, 255], [152, 162, 174]);
    for (const [r, g, b] of mono) {
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      expect(spread).toBeLessThanOrEqual(24);
    }
  });

  it('falls back to accent and dim for unknown themes', () => {
    expect(clusterColorsForTheme('custom', [1, 2, 3], [4, 5, 6])).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
  });
});

describe('pickCellColor', () => {
  it('picks from the palette and avoids repeating the previous color when biased', () => {
    const palette: readonly [number, number, number][] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    expect(pickCellColor(palette, palette[0], () => 0.1)).toEqual([0, 1, 0]);
    expect(pickCellColor(palette, palette[1], () => 0.9)).toEqual([0, 0, 1]);
    expect(pickCellColor([palette[0]], palette[0], () => 0.1)).toEqual([1, 0, 0]);
  });
});

describe('cellAlpha', () => {
  it('holds briefly (including minor rAF clock skew) then decays quadratically to zero', () => {
    expect(cellAlpha(105, 100, 1000, 0.9)).toBeCloseTo(0.9, 5);
    expect(cellAlpha(100, 100, 1000, 0.9)).toBeCloseTo(0.9, 5);
    expect(cellAlpha(100, 400, 1000, 0.9)).toBeCloseTo(0.9, 5);
    expect(cellAlpha(100, 750, 1000, 0.9)).toBeCloseTo(0.225, 5);
    expect(cellAlpha(100, 1100, 1000, 0.9)).toBe(0);
  });
});
