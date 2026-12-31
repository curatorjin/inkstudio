import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { BrushSizePalette } from '../../components/BrushSizePalette';
import { ScrubSlider } from '../../components/ui';
import { useDocumentStore } from '../../stores/useDocumentStore';
import { useUiStore } from '../../stores/useUiStore';
import { TOOL_SLIDERS } from '../toolParams';
import { stepBrushSizePreset } from '../brushPresetManager';
import { QuickShapeSession, buildQuickShapePreview } from '../quickShapeEngine';
import { createLengthFormat, dragBrushSize, getLengthFormat, stepToolSize } from '../lengthUnit';

const setUnit = (lengthUnit: 'px' | 'mm', dpi: number) => {
  useUiStore.setState((s) => ({ appSettings: { ...s.appSettings, lengthUnit } }));
  useDocumentStore.setState((s) => ({ dimensions: { ...s.dimensions, dpi } }));
};

describe('length unit', () => {
  afterEach(() => setUnit('px', 300));

  it('converts with the resolution of the canvas and back', () => {
    const at600 = createLengthFormat('mm', 600);
    expect(at600.format(12)).toBe('0.51mm');
    expect(at600.format(6071)).toBe('257mm');
    expect(createLengthFormat('mm', 300).format(12)).toBe('1.02mm');
    expect(at600.toPx(25.4)).toBeCloseTo(600);
    for (const px of at600.brushSizes) expect(at600.toPx(at600.toUnit(px))).toBeCloseTo(px, 6);
    // Without a resolution the usual 300 dpi count
    for (const dpi of [undefined, 0]) expect(createLengthFormat('mm', dpi).format(300)).toBe('25.4mm');
    expect(createLengthFormat('px', 600).format(12)).toBe('12px');
  });

  it('offers only sizes a brush can have', () => {
    for (const dpi of [72, 300, 600, 1200]) {
      const sizes = createLengthFormat('mm', dpi).brushSizes;
      expect(sizes.length).toBeGreaterThan(10);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(0.5);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(2000);
    }
  });

  it('shows brush sizes in the chosen unit', () => {
    const palette = () =>
      renderToStaticMarkup(
        <BrushSizePalette currentSize={12} onSelectSize={() => {}} activeBrushName="Pen" tool="brush" />
      );
    const slider = (props = {}) =>
      renderToStaticMarkup(
        <ScrubSlider label="Size" {...TOOL_SLIDERS.brushSize} value={12} onChange={() => {}} {...props} />
      );
    setUnit('px', 600);
    expect(palette()).toContain('12px');
    expect(slider()).not.toContain('mm');
    setUnit('mm', 600);
    expect(palette()).toContain('0.51mm');
    expect(palette()).toContain('title="0.5mm"');
    expect(slider()).toContain('0.51mm');
    // Sliders that are no length on the canvas keep their unit
    expect(slider({ isLength: false })).not.toContain('mm');
  });

  it('steps every tool through the sizes of the chosen unit and stays in its range', () => {
    expect(stepToolSize(12, 1, 1, 100)).toBe(15);
    expect(stepToolSize(100, 1, 1, 100)).toBe(100);
    setUnit('mm', 600);
    const { toUnit, toPx } = getLengthFormat();
    expect(toUnit(stepToolSize(toPx(0.5), 1, 1, 100))).toBe(0.6);
    expect(stepToolSize(99, 1, 1, 100)).toBe(100);
    // Large sizes for canvases with a low resolution
    expect(Math.max(...createLengthFormat('mm', 72).brushSizes)).toBeGreaterThan(1900);
  });

  it('keeps the size when a drag on the canvas only changes the hardness', () => {
    expect(dragBrushSize(11.81, 0)).toBe(11.81);
    expect(dragBrushSize(12, 10)).toBe(14);
    expect(dragBrushSize(4, 10)).toBe(5.7);
    expect(dragBrushSize(900, 500)).toBe(1000);
    setUnit('mm', 300);
    expect(dragBrushSize(12, 10)).toBeCloseTo(14.242, 3);
  });

  it('measures quick shapes in the chosen unit', () => {
    const readout = () => {
      const line = { kind: 'line', start: { x: 0, y: 0 }, end: { x: 300, y: 0 } };
      return buildQuickShapePreview({ currentShape: line } as QuickShapeSession).readout;
    };
    expect(readout()).toBe('300px · 0°');
    setUnit('mm', 300);
    expect(readout()).toBe('25.4mm · 0°');
  });

  it('steps through the sizes of the chosen unit', () => {
    setUnit('mm', 600);
    const { brushSizes, toUnit, toPx } = getLengthFormat();
    expect(toUnit(stepBrushSizePreset(toPx(0.5), 1, brushSizes))).toBe(0.6);
    expect(toUnit(stepBrushSizePreset(toPx(0.5), -1, brushSizes))).toBe(0.4);
    expect(stepBrushSizePreset(12, 1)).toBe(15);
    // Outside the list a step never goes the other way
    expect(stepBrushSizePreset(1000, 1, [2, 900])).toBe(1000);
    expect(stepBrushSizePreset(1, -1, [2, 900])).toBe(1);
  });
});
