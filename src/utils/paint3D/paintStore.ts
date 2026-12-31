import { deflateSync, inflateSync } from 'fflate';
import { TILE, type ModelPaint } from './paintState';
import type { Strand } from './strands';

interface Tile {
  bytes: Uint8Array;
  packed: boolean;
  /** Length once unpacked */
  length: number;
}

/**
 * Pixels and strands of all painted models, by id. Nothing in it changes after it was put in, so undo steps,
 * copies of models, and saved ones share what they have in common.
 */
export class PaintStore {
  private readonly tiles = new Map<string, Tile>();
  private readonly strands = new Map<string, readonly Strand[]>();
  private loose: string[] = [];
  private packing: ReturnType<typeof setTimeout> | null = null;
  private nextId = 0;
  private used = 0;

  /** Memory taken by pixels */
  get bytes(): number {
    return this.used;
  }

  putTile(bytes: Uint8Array): string {
    const id = `t${this.nextId++}`;
    this.tiles.set(id, { bytes, packed: false, length: bytes.length });
    this.used += bytes.length;
    this.loose.push(id);
    this.packing ??= setTimeout(() => this.packSome(), 1500);
    return id;
  }

  tile(id: string): Uint8Array | null {
    const tile = this.tiles.get(id);
    if (!tile) return null;
    return tile.packed ? inflateSync(tile.bytes, { out: new Uint8Array(tile.length) }) : tile.bytes;
  }

  /** A tile the way it is kept in files */
  packed(id: string): Uint8Array | null {
    const tile = this.tiles.get(id);
    if (!tile) return null;
    return tile.packed ? tile.bytes : deflateSync(tile.bytes, { level: 1 });
  }

  putPacked(bytes: Uint8Array): string {
    const id = `t${this.nextId++}`;
    this.tiles.set(id, { bytes, packed: true, length: TILE * TILE * 4 });
    this.used += bytes.length;
    return id;
  }

  putStrands(list: readonly Strand[]): string | null {
    if (!list.length) return null;
    const id = `s${this.nextId++}`;
    this.strands.set(id, list);
    return id;
  }

  strandSet(id: string | null): readonly Strand[] {
    return (id && this.strands.get(id)) || [];
  }

  /** Packs a few tiles at a time, so it is never felt while drawing. */
  private packSome(): void {
    const started = performance.now();
    while (this.loose.length && performance.now() - started < 6) {
      const tile = this.tiles.get(this.loose.shift()!);
      if (!tile || tile.packed) continue;
      const packed = deflateSync(tile.bytes, { level: 1 });
      this.used += packed.length - tile.bytes.length;
      tile.bytes = packed;
      tile.packed = true;
    }
    this.packing = this.loose.length ? setTimeout(() => this.packSome(), 60) : null;
  }

  /** Forgets everything none of the given models needs. */
  keepOnly(paints: Iterable<ModelPaint | null | undefined>): void {
    const needed = new Set<string>();
    for (const paint of paints) {
      for (const layer of paint?.layers ?? []) {
        if (layer.strands) needed.add(layer.strands);
        for (const id of Object.values(layer.tiles)) needed.add(id);
      }
    }
    for (const [id, tile] of this.tiles) {
      if (needed.has(id)) continue;
      this.used -= tile.bytes.length;
      this.tiles.delete(id);
    }
    for (const id of this.strands.keys()) if (!needed.has(id)) this.strands.delete(id);
  }

  dispose(): void {
    if (this.packing) clearTimeout(this.packing);
    this.packing = null;
    this.loose = [];
    this.tiles.clear();
    this.strands.clear();
    this.used = 0;
  }
}
