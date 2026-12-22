import { describe, expect, it } from 'vitest';
import { getAbrVersion, parseAbrFile } from '../abrParser';
import { isSupportedBrushFileName } from '../inkbBrushFormat';

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function u16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v & 0xffff, false);
  return b;
}

function i16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setInt16(0, v, false);
  return b;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, false);
  return b;
}

function i32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, v, false);
  return b;
}

function utf16beWithNul(text: string): { units: number; bytes: Uint8Array } {
  const units = text.length + 1;
  const bytes = new Uint8Array(units * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < text.length; i++) {
    view.setUint16(i * 2, text.charCodeAt(i), false);
  }
  return { units, bytes };
}

function buildLegacyV1Computed(): ArrayBuffer {
  const body = concatBytes([
    u32(0), // misc
    u16(20), // spacing %
    u16(100), // diameter
    u16(50), // roundness %
    i16(-30), // angle
    u16(80), // hardness %
  ]);
  const file = concatBytes([u16(1), u16(1), u16(1), u32(body.length), body]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
}

function buildLegacyV2Sampled(raw: boolean): ArrayBuffer {
  const name = utf16beWithNul('Sample Brush');
  const alpha = new Uint8Array([0, 64, 128, 255]);
  let pixelData: Uint8Array;
  if (raw) {
    pixelData = alpha;
  } else {
    // PackBits: row 0 literal 2 bytes [0, 64]; row 1 literal [128, 255]
    const row0 = new Uint8Array([1, 0, 64]);
    const row1 = new Uint8Array([1, 128, 255]);
    pixelData = concatBytes([u16(row0.length), u16(row1.length), row0, row1]);
  }
  const body = concatBytes([
    u32(0),
    u16(25),
    u32(name.units),
    name.bytes,
    new Uint8Array([1]), // anti-alias
    new Uint8Array(8), // short bounds
    i32(0),
    i32(0),
    i32(2),
    i32(2),
    u16(8),
    new Uint8Array([raw ? 0 : 1]),
    pixelData,
  ]);
  const file = concatBytes([u16(2), u16(1), u16(2), u32(body.length), body]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
}

describe('ABR brush importer', () => {
  it('recognizes .abr as a supported brush extension', () => {
    expect(isSupportedBrushFileName('brushes.abr')).toBe(true);
    expect(isSupportedBrushFileName('BRUSHES.ABR')).toBe(true);
    expect(isSupportedBrushFileName('brush.sut')).toBe(true);
    expect(isSupportedBrushFileName('brush.png')).toBe(false);
  });

  it('detects supported ABR versions and rejects garbage', () => {
    expect(getAbrVersion(buildLegacyV1Computed())).toBe(1);
    expect(getAbrVersion(buildLegacyV2Sampled(true))).toBe(2);
    const junk = new Uint8Array([0, 99, 0, 0]);
    expect(getAbrVersion(junk.buffer)).toBeNull();
  });

  it('parses legacy v1 computed brush', async () => {
    const brushes = await parseAbrFile(buildLegacyV1Computed(), 'test.abr');
    expect(brushes).toHaveLength(1);
    const b = brushes[0];
    expect(b.badge).toBe('ABR');
    expect(b.name).toBe('ABR Brush 1');
    expect(b.size).toBe(100);
    expect(b.spacing).toBeCloseTo(0.2, 5);
    expect(b.thickness).toBeCloseTo(0.5, 5);
    expect(b.angle).toBe(-30);
    expect(b.hardness).toBeCloseTo(0.8, 5);
    expect(b.tipDataUrl).toBeUndefined();
  });

  it('parses legacy v2 sampled brush with raw pixel data', async () => {
    const brushes = await parseAbrFile(buildLegacyV2Sampled(true), 'test.abr');
    expect(brushes).toHaveLength(1);
    const b = brushes[0];
    expect(b.name).toBe('Sample Brush');
    expect(b.tipWidth).toBe(2);
    expect(b.tipHeight).toBe(2);
    expect(b.tipDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
    expect(b.spacing).toBeCloseTo(0.25, 5);
  });

  it('parses legacy v2 sampled brush with PackBits RLE pixel data', async () => {
    const brushes = await parseAbrFile(buildLegacyV2Sampled(false), 'test.abr');
    expect(brushes).toHaveLength(1);
    const b = brushes[0];
    expect(b.tipWidth).toBe(2);
    expect(b.tipHeight).toBe(2);
    expect(b.tipDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('rejects invalid ABR files', async () => {
    await expect(parseAbrFile(new ArrayBuffer(2), 'bad.abr')).rejects.toThrow();
    const junk = new Uint8Array([0, 99, 0, 0]).buffer;
    await expect(parseAbrFile(junk, 'bad.abr')).rejects.toThrow();
  });
});
