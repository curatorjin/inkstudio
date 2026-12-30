import { describe, expect, it } from 'vitest';
import {
  discColorToHex,
  hexToDiscColor,
  locateOnDisc,
  maxSrgbChroma,
  paintDiscPixels,
  sampleDisc,
} from '../oklchDisc';
import { hexToOklch } from '../themeEngine';

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

describe('OKLCH disc', () => {
  it('has yellow on top, blue at the bottom, green right, and red left', () => {
    const spot = (hex: string) => {
      const { h, s } = hexToDiscColor(hex);
      return locateOnDisc(h, s, 100);
    };
    expect(spot('#ffff00').y).toBeLessThan(-90);
    expect(spot('#0000ff').y).toBeGreaterThan(90);
    expect(spot('#00ff00').x).toBeGreaterThan(50);
    expect(spot('#ff0000').x).toBeLessThan(-90);
  });

  it('keeps the perceived lightness for every hue and saturation', () => {
    for (const l of [0.3, 0.5, 0.7, 0.9]) {
      for (let h = 0; h < 360; h += 15) {
        for (const s of [0, 0.5, 1]) {
          expect(hexToOklch(discColorToHex({ l, s, h }))!.l).toBeCloseTo(l, 2);
        }
      }
    }
  });

  it('gives back the same color, within one step of a channel', () => {
    for (const hex of ['#ff0000', '#00ff00', '#0000ff', '#0000a0', '#0010ff', '#ffff00', '#c83e37', '#3b7ea1', '#808080', '#102030', '#ffffff', '#000000']) {
      const back = channels(discColorToHex(hexToDiscColor(hex)));
      channels(hex).forEach((value, i) => expect(Math.abs(back[i] - value)).toBeLessThanOrEqual(1));
    }
  });

  it('keeps the hue of grays, and the saturation too for black and white', () => {
    const previous = { l: 0.6, s: 0.8, h: 210 };
    expect(hexToDiscColor('#808080', previous)).toMatchObject({ s: 0, h: 210 });
    expect(hexToDiscColor('#000000', previous)).toEqual({ l: 0, s: 0.8, h: 210 });
    expect(hexToDiscColor('#ffffff', previous)).toEqual({ l: 1, s: 0.8, h: 210 });
  });

  it('has no chroma left at black and white', () => {
    expect(maxSrgbChroma(0, 30)).toBe(0);
    expect(maxSrgbChroma(1, 30)).toBe(0);
    expect(maxSrgbChroma(0.63, 29)).toBeGreaterThan(0.2);
  });

  it('picks what the marker shows, stops at the edge, and snaps the hue', () => {
    for (const h of [0, 45, 133, 240, 359]) {
      const at = locateOnDisc(h, 0.7, 90);
      const picked = sampleDisc(at.x, at.y, 90, 0);
      expect(picked.h).toBeCloseTo(h);
      expect(picked.s).toBeCloseTo(0.7);
    }
    expect(sampleDisc(0, -250, 100, 0).s).toBe(1);
    expect(sampleDisc(0, 0, 100, 210)).toEqual({ h: 210, s: 0 });
    const near = locateOnDisc(358, 1, 100);
    expect(sampleDisc(near.x, near.y, 100, 0, true).h).toBe(0);
  });

  it('paints the colors that a click picks', () => {
    const size = 64;
    const data = new Uint8ClampedArray(size * size * 4);
    for (const l of [0.35, 0.65, 0.9]) {
      paintDiscPixels(data, size, l);
      for (const [x, y] of [[32, 4], [32, 60], [6, 30], [58, 30], [20, 40], [32, 32]]) {
        const { h, s } = sampleDisc(x + 0.5 - 32, y + 0.5 - 32, 32, 0);
        channels(discColorToHex({ l, s, h })).forEach((value, i) =>
          expect(Math.abs(data[(y * size + x) * 4 + i] - value)).toBeLessThanOrEqual(3)
        );
      }
    }
  });
});
