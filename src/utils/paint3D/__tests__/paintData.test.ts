import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { BrushSettings } from '../../../types/editor';
import { use3DStore } from '../../../stores/use3DStore';
import { Scene3DHistoryStack, type Scene3DSnapshot } from '../../tool3DRules';
import { scaleBrush, strokeMode, toPicture } from '../brushPicture';
import { evenDepths } from '../modelPainter';
import { createPaintLayer, isPaintEmpty, isSamePaint, TILE, type ModelPaint } from '../paintState';
import { PaintStore } from '../paintStore';
import { eraseStrand, taperAt, type Strand } from '../strands';
import { DEFAULT_STRAND_STYLE } from '../strandStyle';

const paintWith = (tiles: Record<string, string>, strands: string | null = null): ModelPaint => ({
  layoutId: 'l',
  size: 1024,
  layers: [{ ...createPaintLayer('texture', 'Paint'), id: 'a', tiles, strands }],
  activeLayerId: 'a',
});

describe('paint of a model', () => {
  it('keeps pixels only as long as a model or an undo step needs them, and packs them without loss', () => {
    const store = new PaintStore();
    const bytes = Uint8Array.from({ length: TILE * TILE * 4 }, (_, i) => (i * 7) % 251);
    const [kept, dropped] = [store.putTile(bytes), store.putTile(new Uint8Array(TILE * TILE * 4))];
    const again = store.putPacked(store.packed(kept)!);
    expect(store.tile(again)).toEqual(bytes);
    store.keepOnly([paintWith({ '0,0': kept }), null]);
    expect(store.tile(kept)).toEqual(bytes);
    expect(store.tile(dropped)).toBeNull();
    expect(store.bytes).toBe(bytes.length);
    store.dispose();
  });

  it('does not take picking another layer for a change', () => {
    const paint = paintWith({ '0,0': 't1' });
    expect(isSamePaint(paint, { ...paint, activeLayerId: null })).toBe(true);
    expect(isSamePaint(paint, paintWith({ '0,0': 't2' }))).toBe(false);
    expect(isSamePaint(null, { ...paint, layers: [] })).toBe(true);
    expect(isPaintEmpty(paintWith({}))).toBe(true);
    expect(isPaintEmpty(paintWith({}, 's1'))).toBe(false);
  });

  it('is part of the undo steps of the stage', () => {
    const step = (paint?: ModelPaint) =>
      ({
        objects: [{ id: 'm', name: 'm', visible: true, position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1], paint }],
        activeObjectId: 'm',
        camera: { target: [0, 0, 0], azimuth: 0, elevation: 0, roll: 0, fov: 45, size: 1, parallel: false },
        lighting: use3DStore.getState().lighting,
      }) as unknown as Scene3DSnapshot;
    const history = new Scene3DHistoryStack();
    history.reset(step());
    expect(history.push(step(paintWith({ '0,0': 't1' })))).toBe(true);
    expect(history.push(step(paintWith({ '0,0': 't1' })))).toBe(false);
    expect(history.push(step(paintWith({ '0,0': 't2' })))).toBe(true);
    expect(history.paints().map((p) => p.layers[0].tiles['0,0'])).toEqual(['t1', 't2']);
    expect(history.dropOldest()).toBe(true);
    expect(history.undo()?.objects[0].paint?.layers[0].tiles['0,0']).toBe('t1');
    expect(history.canUndo()).toBe(false);
    expect(history.dropOldest()).toBe(false);
  });
});

describe('strokes on a model', () => {
  it('scales everything about a brush that is measured in pixels', () => {
    const settings = { size: 10, dualSize: 4, spray: { particleSize: 3 }, taper: { inLength: 20 } } as unknown as BrushSettings;
    const big = scaleBrush(settings, 2);
    expect([big.size, big.dualSize, big.spray?.particleSize, big.taper?.inLength]).toEqual([20, 8, 6, 40]);
    expect(settings.size).toBe(10);
  });

  it('erases with the eraser and with transparent ink', () => {
    const settings = { size: 10 } as BrushSettings;
    expect(strokeMode('eraser', settings)).toBe('erase');
    expect(strokeMode('brush', { ...settings, isTransparentInk: true })).toBe('erase');
    expect(strokeMode('brush', settings)).toBe('normal');
  });

  it('knows which part of the picture is painted', () => {
    const pixels = new Uint8ClampedArray(8 * 4 * 4);
    pixels.set([200, 100, 50, 255], (1 * 8 + 3) * 4);
    const { texture, area } = toPicture(pixels, 8, 4, { width: 80, height: 40 });
    expect(area).not.toBeNull();
    const [left, top, right, bottom] = area!;
    expect(left).toBeLessThanOrEqual(30);
    expect(right).toBeGreaterThanOrEqual(40);
    expect(top).toBeLessThanOrEqual(10);
    expect(bottom).toBeGreaterThanOrEqual(20);
    texture.dispose();
    expect(toPicture(new Uint8ClampedArray(8 * 4 * 4), 8, 4, { width: 8, height: 4 }).area).toBeNull();
  });

  it('stretches a strand over the surface, never behind it', () => {
    const hits = [5, 5.2, 4.7, null, null, 5.1, 6];
    const depths = evenDepths(hits);
    hits.forEach((hit, i) => hit !== null && expect(depths[i]).toBeLessThanOrEqual(hit + 1e-9));
    expect(evenDepths([null, null])).toEqual([1, 1]);
  });

  it('gets thin at the ends', () => {
    const style = { taperStart: 0.2, taperEnd: 0.5 };
    expect(taperAt(0, style)).toBe(0);
    expect(taperAt(1, style)).toBeCloseTo(0);
    expect(taperAt(0.4, style)).toBe(1);
    expect(taperAt(0, { taperStart: 0, taperEnd: 0 })).toBe(1);
  });

  it('is cut in two by an eraser across it', () => {
    const tie = { triangle: 0, shares: [1, 0, 0] as [number, number, number] };
    const strand: Strand = {
      color: [1, 0, 0],
      radius: 1,
      style: DEFAULT_STRAND_STYLE,
      root: tie,
      points: Array.from({ length: 11 }, () => ({ ...tie, offset: [0, 0, 0], fromRoot: [0, 0, 0], width: 1 })),
      range: [0, 1],
      seed: 1,
    };
    const places = strand.points.map((_, i) => new THREE.Vector3(i, 0, 0));
    const left = eraseStrand(strand, places, (at) => Math.abs(at.x - 5) < 1)!;
    expect(left).toHaveLength(2);
    expect(left[0].range[0]).toBe(0);
    expect(left[0].range[1]).toBeLessThan(0.45);
    expect(left[1].range[0]).toBeGreaterThan(0.55);
    expect(left[1].range[1]).toBe(1);
    expect(eraseStrand(strand, places, () => false)).toBeNull();
    expect(eraseStrand(strand, places, () => true)).toEqual([]);
  });
});
