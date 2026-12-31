import { describe, expect, it } from 'vitest';
import { fitInkMaskToTip, invertInkMask, rgbaToInkMask } from '../brushTipLibrary';

/** Opaque black picture with a white rectangle in the middle, like a light shape on black. */
function lightShapeOnBlack(w: number, h: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = x > w * 0.3 && x < w * 0.7 && y > h * 0.3 && y < h * 0.7;
      px.set(inside ? [255, 255, 255, 255] : [0, 0, 0, 255], (y * w + x) * 4);
    }
  }
  return px;
}

describe('inverting a brush tip', () => {
  it.each([
    [500, 493],
    [300, 120],
    [64, 64],
  ])('leaves only the shape of a %ix%i picture, without a frame', (w, h) => {
    const size = 256;
    const tip = fitInkMaskToTip(rgbaToInkMask(lightShapeOnBlack(w, h), w, h), size)!;
    const inverted = invertInkMask(rgbaToInkMask(tip, size, size));

    expect(inverted.values[(size / 2) * size + size / 2]).toBeGreaterThan(0.99);
    // Everything well outside the shape is empty: the margin, its border and the old background
    let stray = 0;
    const box = Math.max(w, h) * 1.08;
    const halfW = (size * w * 0.2) / box + 4;
    const halfH = (size * h * 0.2) / box + 4;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (Math.abs(x - size / 2) <= halfW && Math.abs(y - size / 2) <= halfH) continue;
        stray = Math.max(stray, inverted.values[y * size + x]);
      }
    }
    expect(stray).toBeLessThan(0.02);
  });

  it('gives an empty mask for an empty tip', () => {
    const inverted = invertInkMask({ width: 4, height: 4, values: new Float32Array(16) });
    expect(Math.max(...inverted.values)).toBe(0);
  });
});
