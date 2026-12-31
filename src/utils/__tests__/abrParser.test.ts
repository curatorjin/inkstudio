import { unzlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { CspBrush } from '../../types/editor';
import type { GrayImage } from '../abrFile';
import { parseAbrFile } from '../abrParser';
import { parseInkbFile, serializeInkbBrush } from '../inkbBrushFormat';
import { buildNativeBrushConfigPayload } from '../nativeEngineBridge';
import { AbrFixture, control, preset, roundTip, writeAbr, writeOldAbr } from './abrFixture';

const image = (width: number, height: number, at: (x: number, y: number) => number): GrayImage => ({
  width,
  height,
  data: Uint8Array.from({ length: width * height }, (_, i) => at(i % width, Math.floor(i / width))),
});
const ramp = image(6, 4, (x, y) => x * 40 + y);

/** The values of a PNG written by the importer: its last channel, row by row. */
function pixels(dataUrl: string | undefined): GrayImage {
  const png = Uint8Array.from(atob(dataUrl!.split(',')[1]), (c) => c.charCodeAt(0));
  const view = new DataView(png.buffer);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const channels = png[25] === 4 ? 2 : 1;
  const raw = unzlibSync(png.subarray(41, 41 + view.getUint32(33)));
  return image(width, height, (x, y) => raw[y * (width * channels + 1) + (x + 1) * channels]);
}

const read = (fixture: AbrFixture) => parseAbrFile(writeAbr(fixture), 'My Pack.abr');
async function one(brush: AbrFixture['brushes'][number], rest: Partial<AbrFixture> = {}): Promise<CspBrush> {
  return (await read({ ...rest, brushes: [brush] }))[0].brushes[0];
}

describe('parseAbrFile', () => {
  it('reads a round brush with its tool options', async () => {
    const brush = await one(
      preset('$$$/Presets/Brushes/Soft=Soft Round', roundTip(120, { Hrdn: 30, Rndn: 50, Angl: 45, Spcn: 150 }), {
        toolOptions: { _class: 'PbTl', flow: 40, Opct: 80, 'Md  ': 'Mltp', smoothing: true, smoothingValue: 20 },
      })
    );
    expect(brush).toMatchObject({
      name: 'Soft Round',
      badge: 'ABR',
      cspRules: true,
      photoshopRules: true,
      size: 120,
      hardness: 0.3,
      thickness: 0.5,
      // Photoshop turns counterclockwise
      angle: 315,
      spacing: 1.5,
      flow: 0.4,
      opacity: 0.8,
      brushCombineMode: 'multiply',
      stabilization: 10,
      usePressure: false,
      minSizeFactor: 1,
    });
    expect(brush.tipDataUrl).toBeUndefined();
    expect(brush.importWarnings).toBeUndefined();
  });

  it.each([
    { rle: false, settingsFirst: false },
    { rle: true, settingsFirst: true },
  ])('keeps the pixels of a sampled tip (%o)', async (layout) => {
    const tip = { _class: 'sampledBrush', Dmtr: 6, Angl: 0, Rndn: 100, Spcn: 25, Intr: true, sampledData: 'shades' };
    const [group] = await read({
      ...layout,
      tips: { shades: ramp },
      brushes: [preset('Plain', tip), preset('Mirrored', { ...tip, flipX: true })],
    });
    expect(pixels(group.brushes[0].tipDataUrl)).toEqual(ramp);
    expect(pixels(group.brushes[1].tipDataUrl)).toEqual(image(6, 4, (x, y) => (5 - x) * 40 + y));
    expect(group.brushes[0]).toMatchObject({ tipWidth: 6, tipHeight: 4 });
  });

  it('shrinks tips larger than the engine keeps, without changing the brush size', async () => {
    const brush = await one(
      preset('Big', { _class: 'sampledBrush', Dmtr: 2048, Spcn: 10, Intr: true, sampledData: 'big' }),
      { tips: { big: image(2048, 8, (x) => (x % 2 ? 255 : 1)) } }
    );
    expect(brush).toMatchObject({ size: 2048, tipWidth: 1024, tipHeight: 4 });
    expect(new Set(pixels(brush.tipDataUrl).data)).toEqual(new Set([128]));
  });

  it('turns controls and jitter into sensors', async () => {
    const brush = await one(
      preset('Dynamic', roundTip(40, { Spcn: 50 }), {
        useTipDynamics: true,
        flipX: true,
        minimumDiameter: 20,
        minimumRoundness: 25,
        szVr: control(2, 50),
        angleDynamics: control(6, 25),
        roundnessDynamics: control(3),
        useScatter: true,
        bothAxes: true,
        'Cnt ': 12,
        scatterDynamics: control(2, 1000, 30),
        countDynamics: control(0, 60),
        usePaintDynamics: true,
        prVr: control(1, 0, 10, 8),
        opVr: control(2, 40, 50),
      })
    );
    expect(brush.sizeSensor).toEqual({ usePressure: true, pressureMin: 0.2 });
    expect(brush.minSizeFactor).toBe(0.2);
    expect(brush.angleDynamics).toBe('direction');
    expect(brush.thicknessSensor).toEqual({ useTilt: true, tiltMin: 0.25, tiltMax: 1 });
    expect(brush.flipH).toBe('random');
    expect(brush.flipV).toBe('none');
    // 8 dabs, 20 px apart
    expect(brush.densitySensor).toEqual({
      useDistance: true,
      distanceMin: 0.1,
      distanceMaxPx: 160,
      invertDistance: true,
    });
    expect(brush.opacitySensor).toEqual({
      usePressure: true,
      pressureMin: 0.5,
      useRandom: true,
      randomMin: 0.8,
    });
    expect(brush.dynamics).toMatchObject({
      sizeJitter: 0.4,
      angleJitter: 0.5,
      scatter: 5,
      scatterBothAxes: true,
      scatterSensor: { usePressure: true, pressureMin: 0.3 },
      count: 12,
      countJitter: 0.6,
    });
  });

  it('holds the pressure of a brush pose', async () => {
    const brush = await one(
      preset('Pose', roundTip(40), {
        useTipDynamics: true,
        minimumDiameter: 50,
        szVr: control(2),
        useBrushPose: true,
        overridePosePressure: true,
        brushPosePressure: 50,
      })
    );
    expect(brush.sizeSensor?.pressureCurve).toEqual([
      [0, 0.75],
      [1, 0.75],
    ]);
  });

  const textured = (mode: string, extra = {}) =>
    preset('Textured', roundTip(40), {
      useTexture: true,
      TxtC: true,
      Txtr: { _class: 'Ptrn', 'Nm  ': 'Canvas', Idnt: 'Canvas' },
      textureBlendMode: mode,
      textureDepth: 80,
      minimumDepth: 20,
      textureDepthDynamics: control(2),
      textureScale: 150,
      textureBrightness: -120,
      textureContrast: 40,
      InvT: true,
      ...extra,
    });

  it('reads the texture and its depth control', async () => {
    const patterns = { Canvas: ramp };
    const height = await one(textured('linearHeight'), { patterns });
    expect(pixels(height.paperTexture)).toEqual(ramp);
    expect(height).toMatchObject({
      paperTextureMode: 'height-linear',
      paperTextureScale: 1.5,
      paperTextureBrightness: -120,
      paperTextureContrast: 40,
      paperTextureInverted: true,
      paperTextureApplyEachPlot: true,
      grainMappingMode: 'canvas-locked',
      textureDensity: 0.8,
      textureDensitySensor: { usePressure: true, pressureMin: 0.2 },
    });

    // Other modes show less paper the harder one presses.
    const multiply = await one(textured('Mltp'), { patterns });
    const [[, light], [, full]] = multiply.textureDensitySensor!.pressureCurve!;
    expect(multiply.textureDensity! * light).toBeCloseTo(0.2 + 0.6 * 0.8);
    expect(multiply.textureDensity! * full).toBeCloseTo(0.2);

    // Files hold two names for the height mode.
    for (const mode of ['height', 'Hght']) {
      expect(await one(textured(mode), { patterns })).toMatchObject({ paperTextureMode: 'height' });
    }

    const perStroke = await one(textured('blendSubtraction', { TxtC: false }), { patterns });
    expect(perStroke).toMatchObject({ paperTextureMode: 'subtract', paperTextureApplyEachPlot: false });
    expect(perStroke.textureDensitySensor).toBeUndefined();
  });

  it('says what is missing in the file', async () => {
    const brush = await one({
      ...textured('Mltp'),
      Brsh: { _class: 'sampledBrush', Dmtr: 30, sampledData: 'gone' },
    });
    expect(brush.tipDataUrl).toBeUndefined();
    expect(brush.paperTexture).toBeUndefined();
    expect(brush.importWarnings).toHaveLength(2);
  });

  it('reads the second brush', async () => {
    const brush = await one(
      preset('Dual', roundTip(100), {
        dualBrush: {
          _class: 'dualBrush',
          useDualBrush: true,
          Flip: true,
          BlnM: 'CBrn',
          Brsh: roundTip(25, { Spcn: 200, Hrdn: 10 }),
          useScatter: true,
          'Cnt ': 3,
          bothAxes: true,
          scatterDynamics: control(0, 100),
          countDynamics: control(0),
        },
      })
    );
    expect(brush.dualBrush).toBe(true);
    expect(brush.dualBrushConfig).toMatchObject({
      enabled: true,
      compositeMode: 'color-burn-photoshop',
      sizeRatio: 0.25,
      spacing: 2,
      hardness: 0.1,
      flipH: 'random',
      dynamics: { scatter: 0.5, scatterBothAxes: true, count: 3 },
    });
  });

  it('reads color dynamics, noise and wet edges', async () => {
    const brush = await one(
      preset('Color', roundTip(40), {
        useColorDynamics: true,
        clVr: control(2, 30),
        'H   ': 10,
        Strt: 20,
        Brgh: 40,
        purity: -50,
        colorDynamicsPerTip: false,
        Nose: true,
        Wtdg: true,
      })
    );
    expect(brush).toMatchObject({ tipNoise: true, wetEdge: 1 });
    expect(brush.dynamics).toMatchObject({
      colorJitterEnabled: true,
      colorJitterPerStroke: true,
      foregroundBackgroundJitter: 0.3,
      foregroundBackgroundControl: true,
      subColorMixSensor: { usePressure: true, pressureMin: 0 },
      hueJitter: 0.1,
      saturationJitter: 0.2,
      brightnessJitter: 0.4,
      saturationShift: -0.5,
    });
  });

  it('knows the tools a preset can belong to', async () => {
    const tool = (options: Parameters<typeof preset>[2]) =>
      one(preset('Tool', roundTip(40), { toolOptions: options }));
    expect((await tool({ _class: 'ErTl' })).category).toBe('eraser');
    expect((await tool({ _class: 'PcTl' })).antiAlias).toBe(0);
    expect(await tool({ _class: 'SmTl', 'Prs ': 70 })).toMatchObject({
      colorMixing: true,
      mixingMode: 'smear',
      colorStretch: 0.7,
    });
    expect(await tool({ _class: 'MixB', wetness: 80, mix: 50, dryness: 60 })).toMatchObject({
      colorMixing: true,
      mixingMode: 'blend',
      densityOfPaint: 0.6,
    });
  });

  it('draws the bristle, erodible and airbrush tips', async () => {
    const [{ brushes }] = await read({
      brushes: [
        preset('Bristle', { _class: 'dBrush', 'Shp ': 6, Dmtr: 36, Dnst: 0.3, thickness: 0.1 }),
        preset('Square', { _class: 'dTips', dtipsType: 0, 'Shp ': 3, Dmtr: 25 }),
        preset('Spatter', {
          _class: 'dTips',
          dtipsType: 1,
          Dmtr: 70,
          dtipsAirbrushGranularity: 50,
          dtipsAirbrushSplatCount: 80,
          dtipsAirbrushSplatSize: 5,
        }),
      ],
    });
    for (const brush of brushes) {
      expect(pixels(brush.tipDataUrl).data.some((v) => v > 100)).toBe(true);
      expect(brush.importWarnings).toHaveLength(1);
    }
    expect(brushes[0].tipHeight).toBeLessThan(brushes[0].tipWidth! / 2);
  });

  it('keeps the groups of the file', async () => {
    const brushes = ['A', 'B', 'C'].map((name) => preset(name, roundTip(10)));
    const groups = await read({ brushes, groups: [['Inks', 2], ['Paint', 1]] });
    expect(groups.map((g) => [g.groupName, g.brushes.map((b) => b.name)])).toEqual([
      ['Inks', ['A', 'B']],
      ['Paint', ['C']],
    ]);
    expect((await read({ brushes })).map((g) => g.groupName)).toEqual(['My Pack']);
  });

  it('reads files of Photoshop 7 and older', async () => {
    const [{ brushes }] = await parseAbrFile(writeOldAbr(ramp, 'Ramp'));
    expect(brushes).toHaveLength(2);
    expect(brushes[0]).toMatchObject({ size: 40, thickness: 0.5, angle: 340, hardness: 0.75, spacing: 0.3 });
    expect(brushes[1]).toMatchObject({ name: 'Ramp', size: 6, spacing: 0.25 });
    expect(pixels(brushes[1].tipDataUrl)).toEqual(ramp);
  });

  it('keeps everything through .inkb and hands it to the engine', async () => {
    const brush = await one(
      preset('Grain', roundTip(80, { Spcn: 400 }), {
        ...textured('linearHeight'),
        Brsh: roundTip(80, { Spcn: 400 }),
        useScatter: true,
        scatterDynamics: control(2, 450),
        countDynamics: control(2, 60),
        'Cnt ': 12,
        Nose: true,
        Wtdg: true,
      }),
      { patterns: { Canvas: ramp } }
    );
    const saved = parseInkbFile(serializeInkbBrush(brush).slice().buffer as ArrayBuffer);
    for (const b of [brush, saved]) {
      const payload = await buildNativeBrushConfigPayload('brush', { ...b } as never, '#ff0000', '#ffffff');
      expect(payload).toMatchObject({
        photoshopRules: true,
        tipNoise: true,
        spacing: 4,
        paperTextureMode: 'height-linear',
        paperTextureBrightness: -120,
      });
      expect(payload.dynamics).toMatchObject({
        count: 12,
        countJitter: 0.6,
        scatter: 2.25,
        countSensor: expect.anything(),
        scatterSensor: expect.anything(),
      });
    }
  });

  it('rejects other files and survives cut ones', async () => {
    const whole = writeAbr({ brushes: [preset('A', roundTip(10))] });
    for (const bytes of [new Uint8Array(0), Uint8Array.from([80, 75, 3, 4, 0, 0, 0, 0]), whole.subarray(0, 90)]) {
      await expect(parseAbrFile(bytes)).rejects.toThrow('This is not a Photoshop brush file.');
    }
  });
});
