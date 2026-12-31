import { describe, expect, it } from 'vitest';
import { WintabPen, type NativeTabletSample } from '../nativeTabletInput';

const sample = (phase: NativeTabletSample['phase'], pressure: number, extra: Partial<NativeTabletSample> = {}): NativeTabletSample => ({
  clientX: 0, clientY: 0, pressure, tiltX: 10, tiltY: -5, twist: 0, timestamp: 0, buttons: 1, phase, backend: 1, ...extra,
});

describe('pen that looks like a mouse to the page', () => {
  it('has pressure only while it touches the tablet', () => {
    const pen = new WintabPen();
    expect(pen.isNear).toBe(false);
    pen.take([sample(0, 0)]);
    expect(pen.isNear).toBe(true);
    expect(pen.contact).toBeNull();
    pen.take([sample(1, 0.2), sample(2, 0.6, { buttons: 9 })]);
    expect(pen.contact).toEqual({ pressure: 0.6, tiltX: 10, tiltY: -5, twist: 0, isEraser: true });
    pen.take([sample(3, 0)]);
    expect(pen.contact).toBeNull();
    pen.take([sample(4, 0)]);
    expect(pen.isNear).toBe(false);
  });

  it('leaves Windows Ink alone, which the page gets by itself', () => {
    const pen = new WintabPen();
    pen.take([sample(2, 0.5, { backend: 2 })]);
    expect(pen.isNear).toBe(false);
  });

  it('waits for the first sample of a stroke, but not for long', async () => {
    const pen = new WintabPen();
    pen.take([sample(0, 0)]);
    const first = pen.firstContact();
    pen.take([sample(1, 0.3)]);
    await first;
    expect(pen.contact?.pressure).toBe(0.3);
    pen.take([sample(3, 0)]);
    await pen.firstContact();
    expect(pen.contact).toBeNull();
  });
});
