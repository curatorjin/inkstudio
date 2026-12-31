import { describe, expect, it } from 'vitest';
import { parseAbrFile } from '../abrParser';
import { control, roundTip, writeTpl } from './abrFixture';

const gray = { width: 4, height: 4, data: new Uint8Array(16).fill(200) };

describe('Photoshop tool presets (.tpl)', () => {
  it('reads the brushes with the options of their tools and names the rest', async () => {
    const file = writeTpl(
      [
        ['$$$/Presets/Tools/Ink=Ink', {
          _class: 'PbTl', Opct: 60, flow: 30, 'Md  ': 'Mltp', Brsh: roundTip(40), szVr: control(2),
        }],
        ['Chalk', {
          _class: 'eraserTool',
          Brsh: { _class: 'sampledBrush', Dmtr: 20, Spcn: 25, sampledData: 'tip-1' },
          useTexture: true,
          Txtr: { _class: 'Ptrn', 'Nm  ': 'Canvas', Idnt: 'paper-1' },
        }],
        ['Crop 4 x 6', { _class: 'cropTool', Wdth: 4 }],
        ['Healing Brush', { _class: 'magicStampTool', Brsh: roundTip(21) }],
      ],
      { 'tip-1': gray },
      { 'paper-1': gray }
    );
    const [group] = await parseAbrFile(file, 'My Tools.tpl');
    expect(group.groupName).toBe('My Tools');
    expect(group.brushes.map((b) => b.name)).toEqual(['Ink', 'Chalk']);
    expect(group.brushes[0]).toMatchObject({ size: 40, opacity: 0.6, flow: 0.3, brushCombineMode: 'multiply', usePressure: true });
    expect(group.brushes[1]).toMatchObject({ category: 'eraser' });
    expect(group.brushes[1].tipDataUrl).toMatch(/^data:image\/png/);
    expect(group.brushes[1].paperTexture).toMatch(/^data:image\/png/);
    expect(group.brushes[1].importWarnings).toBeUndefined();
    expect(group.skippedCount).toBe(2);
    expect(group.notes?.[0]).toContain('Crop 4 x 6, Healing Brush');
  });

  it('explains a .tpl of another program', async () => {
    const html = new TextEncoder().encode('<html>{{ template }}</html>');
    await expect(parseAbrFile(html, 'page.tpl')).rejects.toThrow('does not hold Photoshop tool presets');
  });
});
