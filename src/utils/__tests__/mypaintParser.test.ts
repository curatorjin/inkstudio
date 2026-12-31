import { describe, expect, it } from 'vitest';
import type { CspBrush } from '../../types/editor';
import { parseInkbFile, serializeInkbBrush } from '../inkbBrushFormat';
import { parseMyPaintFiles } from '../mypaintParser';
import { buildNativeBrushConfigPayload } from '../nativeEngineBridge';

const read = (text: string, name = 'soft_pencil.myb') =>
  parseMyPaintFiles([{ name, bytes: new TextEncoder().encode(text) }])[0];

const pencil = JSON.stringify({
  version: 3,
  comment: 'MyPaint brush file',
  settings: {
    radius_logarithmic: { base_value: Math.log(10), inputs: { pressure: [[0, -1], [1, 0]] } },
    opaque: { base_value: 0.5, inputs: { speed1: [[0, 0], [4, 0]] } },
    hardness: { base_value: 0.3, inputs: {} },
    color_h: { base_value: 0.6, inputs: {} },
    broken: { base_value: 'x' },
  },
});

describe('parseMyPaintFiles', () => {
  it('reads a brush and keeps its settings through saving and on the way to the engine', async () => {
    const [brush] = read(pencil).brushes;
    expect(brush).toMatchObject({ name: 'soft pencil', opacity: 0.5, hardness: 0.3, usePressure: true });
    expect(brush.size).toBeCloseTo(20);
    expect(brush.mypaint?.settings.radius_logarithmic.inputs.pressure).toEqual([[0, -1], [1, 0]]);
    expect(brush.mypaint?.settings.opaque.inputs).toEqual({});
    expect(brush.mypaint?.settings.broken).toBeUndefined();

    const saved = parseInkbFile(serializeInkbBrush(brush as CspBrush).slice().buffer as ArrayBuffer);
    expect(saved.mypaint).toEqual(brush.mypaint);
    const payload = await buildNativeBrushConfigPayload('brush', brush as never, '#000000', '#ffffff');
    expect(payload.mypaint).toEqual(brush.mypaint);
  });

  it('reads both older versions', () => {
    const second = read('# MyPaint brush file\nversion 2\nradius_logarithmic 1.0 | pressure (0.0 -0.5), (1.0 0.5)\nparent_brush_name x\ncolor_hue 45 | random (0.0 -45), (1.0 45)\n');
    const settings = second.brushes[0].mypaint!.settings;
    expect(settings.radius_logarithmic).toEqual({ base: 1, inputs: { pressure: [[0, -0.5], [1, 0.5]] } });
    expect(settings.change_color_h.base).toBeCloseTo(8);
    expect(settings.change_color_h.inputs.random[1][1]).toBeCloseTo(8);

    const first = read('radius_logarithmic 1.5 | pressure 0.5 0.2 1.0 0.6 0.0 0.0\n').brushes[0].mypaint!.settings;
    expect(first.radius_logarithmic.inputs.pressure).toEqual([[0, 0], [0.5, 0.2], [1, 0.6]]);
  });

  it('names what is not a brush and keeps the rest', () => {
    const [group] = parseMyPaintFiles(
      [pencil, '{"version": 3', '{"version":9,"settings":{"radius_logarithmic":{"base_value":1}}}', ''].map((text, i) => ({
        name: `b${i}.myb`,
        bytes: new TextEncoder().encode(text),
      }))
    );
    expect(group.brushes).toHaveLength(1);
    expect(group.skippedCount).toBe(3);
    expect(group.notes[0]).toContain('"b1"');
  });
});
