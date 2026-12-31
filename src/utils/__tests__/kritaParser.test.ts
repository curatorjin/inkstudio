import { strToU8, zipSync, zlibSync } from 'fflate';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { encodePngRgba, readGih, type RgbaImage } from '../kritaFile';
import { parseKritaFile, parseKritaFiles } from '../kritaParser';
import { parseInkbFile, serializeInkbBrush } from '../inkbBrushFormat';

const u32 = (...values: number[]): Uint8Array => {
  const out = new Uint8Array(values.length * 4);
  values.forEach((v, i) => new DataView(out.buffer).setUint32(i * 4, v));
  return out;
};
const join = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** A gray GIMP brush. */
function gbr(width: number, height: number, name: string, spacing: number, at: (i: number) => number): Uint8Array {
  const title = strToU8(`${name}\0`);
  const data = Uint8Array.from({ length: width * height }, (_, i) => at(i));
  return join(u32(28 + title.length, 2, width, height, 1, 0x47494d50, spacing), title, data);
}

/** A preset: a PNG whose compressed text holds the settings. */
function kpp(paintop: string, settings: Record<string, string>, name = 'Test', resources = ''): Uint8Array {
  const params = Object.entries(settings)
    .map(([key, value]) => `<param name="${key}" type="string"><![CDATA[${value}]]></param>`)
    .join('');
  const xml = `<Preset name="${name}" paintopid="${paintop}">${params}${resources}</Preset>`;
  const body = join(strToU8('zTXtpreset\0\0'), zlibSync(strToU8(xml)));
  const picture = encodePngRgba({ width: 1, height: 1, data: new Uint8Array(4) });
  // After the header chunk; readers skip the checksum.
  return join(picture.subarray(0, 33), u32(body.length - 4), body, u32(0), picture.subarray(33));
}

const AUTO =
  '<Brush type="auto_brush" spacing="0.3" angle="0.5" randomness="0" density="1" BrushVersion="2">' +
  '<MaskGenerator id="soft" type="rect" diameter="40" ratio="0.5" hfade="0.8" vfade="0.4" spikes="3" antialiasEdges="1"/></Brush>';
const TIP = '<Brush type="gbr_brush" filename="dots.gbr" spacing="0.2" scale="2" angle="0" BrushVersion="2"/>';
const PRESSURE = '<!DOCTYPE params><params id="pressure"><curve>0,0;0.5,0.2;1,1;</curve></params>';

const one = async (file: Uint8Array, name = 'a.kpp') => (await parseKritaFile(file, name))[0].brushes[0];

/** Pixels of a PNG as the importer reads them back. */
async function pixels(url: string): Promise<RgbaImage> {
  const { decodePngRgba } = await import('../kritaFile');
  return decodePngRgba(Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0)));
}

describe('parseKritaFile', () => {
  beforeAll(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('reads a generated tip with its settings', async () => {
    const brush = await one(
      kpp('paintbrush', {
        brush_definition: AUTO,
        OpacityValue: '0.6',
        FlowValue: '0.5',
        CompositeOp: 'multiply',
        PaintOpAction: '2',
        PressureSize: 'true',
        SizeSensor: PRESSURE,
      })
    );
    expect(brush).toMatchObject({ badge: 'KRITA', size: 40, opacity: 0.6, flow: 0.5, spacing: 0.3, thickness: 0.5 });
    expect(brush.hardness).toBeCloseTo(0.6);
    expect(brush.angle).toBeCloseTo(360 - (0.5 * 180) / Math.PI);
    expect(brush.usePressure).toBe(true);
    expect(brush.krita).toMatchObject({
      compositeOp: 'multiply',
      buildUp: false,
      tip: { auto: true, rect: true, generator: 'soft', hfade: 0.8, vfade: 0.4, spikes: 3 },
    });
    expect(brush.krita?.options.Size).toMatchObject({ checked: true, commonCurve: '0,0;0.5,0.2;1,1;' });
    expect(brush.importWarnings).toBeUndefined();
  });

  it('builds up when the preset does not say how it paints, like Krita', async () => {
    expect((await one(kpp('paintbrush', { brush_definition: AUTO }))).krita?.buildUp).toBe(true);
  });

  it('keeps pressure next to the sensor of a Krita 2 preset', async () => {
    const settings = { brush_definition: AUTO, RotationSensor: '<params id="ascension"/>', CurveRotation: '0,0;1,1;' };
    const old = await one(kpp('paintbrush', { ...settings, CustomRotation: 'true' }));
    expect(old.krita?.options.Rotation.sensors.map((s) => s.id)).toEqual(['pressure', 'ascension']);
    const plain = await one(kpp('paintbrush', settings));
    expect(plain.krita?.options.Rotation.sensors.map((s) => s.id)).toEqual(['ascension']);
  });

  it('turns a GIMP mask into dark paint on white', async () => {
    const brush = await one(gbr(4, 2, 'Dots', 35, (i) => i * 30), 'dots.gbr');
    expect(brush).toMatchObject({ name: 'Dots', size: 4, spacing: 0.35, usePressure: true });
    const image = await pixels(brush.krita!.tip.images[0]);
    expect([image.width, image.height]).toEqual([4, 2]);
    expect([0, 1, 7].map((i) => image.data[i * 4])).toEqual([255, 225, 45]);
  });

  it('reads the pictures and the order of an image pipe', async () => {
    const cell = (n: number) => gbr(3, 3, `c${n}`, 20, () => n);
    const pipe = join(strToU8('Pipe\n3 ncells:3 dim:2 rank0:3 sel0:random rank1:1 sel1:angular\n'), cell(1), cell(2), cell(3));
    const tip = readGih(pipe);
    expect(tip.images).toHaveLength(3);
    expect(tip.pipe).toEqual([{ rank: 3, mode: 'random' }, { rank: 1, mode: 'angular' }]);
    expect((await one(pipe, 'x.gih')).krita?.tip.images).toHaveLength(3);
  });

  it('finds tips in a bundle, inside the preset and in files picked with it', async () => {
    const tip = gbr(8, 8, 'Dots', 25, (i) => i);
    const preset = kpp('paintbrush', { brush_definition: TIP });
    const bundle = zipSync({
      'meta.xml': strToU8('<meta:meta><dc:title>My Set</dc:title></meta:meta>'),
      'paintoppresets/a.kpp': preset,
      'brushes/dots.gbr': tip,
    });
    const [group] = await parseKritaFile(bundle, 'set.bundle');
    expect(group.groupName).toBe('My Set');
    expect(group.brushes[0]).toMatchObject({ size: 16, spacing: 0.2 });
    expect(group.brushes[0].krita?.tip.images).toHaveLength(1);

    const inside = `<resources><resource type="brushes" filename="dots.gbr">${btoa(String.fromCharCode(...tip))}</resource></resources>`;
    const own = await one(kpp('paintbrush', { brush_definition: TIP }, 'Own', inside));
    expect(own.krita?.tip.images).toHaveLength(1);

    const [both] = await parseKritaFiles([{ name: 'dots.gbr', bytes: tip }, { name: 'a.kpp', bytes: preset }]);
    expect(both.brushes).toHaveLength(1);
    expect(both.brushes[0].importWarnings).toBeUndefined();
  });

  it('says what could not be imported', async () => {
    const lost = await one(kpp('paintbrush', { brush_definition: TIP, CompositeOp: 'displace' }));
    expect(lost.importWarnings).toHaveLength(2);
    expect(lost.importWarnings?.[0]).toContain('dots.gbr');
    const [group] = await parseKritaFile(
      zipSync({
        'paintoppresets/hairs.kpp': kpp('hairybrush', {}, 'Hairs'),
        'paintoppresets/broken.kpp': strToU8('nothing'),
        'paintoppresets/fine.kpp': kpp('paintbrush', { brush_definition: AUTO }),
      }),
      'mixed.bundle'
    );
    expect(group.brushes).toHaveLength(1);
    expect(group.skippedCount).toBe(2);
    expect(group.notes.join(' ')).toMatch(/broken\.kpp.*Hairs.*Bristle/);
    await expect(parseKritaFile(strToU8('nothing'), 'broken.kpp')).rejects.toThrow('damaged');
    await expect(parseKritaFile(strToU8('nothing'), 'broken.bundle')).rejects.toThrow('damaged');
  });

  it('survives cut-off files', async () => {
    const files: Array<[string, Uint8Array]> = [
      ['a.gbr', gbr(8, 8, 'Dots', 25, (i) => i)],
      ['a.kpp', kpp('paintbrush', { brush_definition: AUTO })],
      ['a.gih', join(strToU8('P\n1 ncells:1\n'), gbr(4, 4, 'c', 25, (i) => i))],
    ];
    for (const [name, bytes] of files) {
      for (let n = 0; n < bytes.length; n += 7) {
        await parseKritaFile(bytes.subarray(0, n), name).catch((e) => expect(e).toBeInstanceOf(Error));
      }
    }
  });

  it('keeps every Krita setting in an .inkb file', async () => {
    const inside = `<resources><resource type="brushes" filename="dots.gbr">${btoa(
      String.fromCharCode(...gbr(8, 8, 'Dots', 25, (i) => i))
    )}</resource></resources>`;
    const brush = await one(
      kpp(
        'paintbrush',
        {
          brush_definition: TIP,
          PaintOpAction: '2',
          PressureSize: 'true',
          SizeSensor: PRESSURE,
          'MaskingBrush/Enabled': 'true',
          'MaskingBrush/MaskingCompositeOp': 'hard mix softer (photoshop)',
          'MaskingBrush/Preset/brush_definition': AUTO,
        },
        'Both',
        inside
      )
    );
    expect(brush.krita?.masking?.brush.tip.rect).toBe(true);
    const back = parseInkbFile(serializeInkbBrush(brush).slice().buffer as ArrayBuffer, 'Both.inkb');
    expect(JSON.parse(JSON.stringify(back.krita))).toMatchObject(JSON.parse(JSON.stringify(brush.krita)));
    expect(back.krita?.masking?.compositeOp).toBe('hard mix softer (photoshop)');
  });
});
