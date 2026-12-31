// @ts-expect-error node built-in available in vitest runtime without @types/node
import fs from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { parseModel3D } from '../../loadModel3D';
import { areUvsPaintable, eachTexel, packBoxes, triangleArea, unwrapMesh, type PaintLayout } from '../unwrap';

const inputOf = (g: THREE.BufferGeometry) => ({ position: g.attributes.position.array, index: g.index?.array ?? null });

/** Shares of texels claimed twice and of surface that got no texels to speak of */
function check(g: THREE.BufferGeometry, { uv, index, splitFrom }: PaintLayout, size = 2048) {
  const position = g.attributes.position.array;
  const count = position.length / 3;
  const from = (v: number) => (v < count ? v : splitFrom[v - count]);
  const seen = new Uint8Array(size * size);
  let covered = 0;
  let twice = 0;
  let area = 0;
  let thin = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
    const real = triangleArea(position, from(a), from(b), from(c));
    const flat = Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1]) - (uv[b * 2 + 1] - uv[a * 2 + 1]) * (uv[c * 2] - uv[a * 2])) / 2;
    area += real;
    if (flat * size * size < real * 1e-6) thin += real;
    eachTexel(uv[a * 2] * size, uv[a * 2 + 1] * size, uv[b * 2] * size, uv[b * 2 + 1] * size, uv[c * 2] * size, uv[c * 2 + 1] * size, size, size, (x, y) => {
      if (seen[y * size + x]++) twice++;
      else covered++;
    });
  }
  return { fill: covered / (size * size), twice: twice / covered, thin: thin / area };
}

function expectGood(g: THREE.BufferGeometry, minFill: number) {
  const layout = unwrapMesh(inputOf(g));
  const { fill, twice, thin } = check(g, layout);
  expect(twice).toBeLessThan(0.002);
  expect(thin).toBeLessThan(0.002);
  expect(fill).toBeGreaterThan(minFill);
  expect(Math.min(...layout.uv.slice(0, 5000))).toBeGreaterThanOrEqual(0);
  expect(layout.uv.every((v) => v >= 0 && v <= 1)).toBe(true);
  return layout;
}

describe('automatic UVs', () => {
  it('lays out simple shapes without overlaps', () => {
    expectGood(new THREE.BoxGeometry(1, 1, 1), 0.3);
    expectGood(new THREE.SphereGeometry(1, 36, 24), 0.3);
    expectGood(new THREE.TorusKnotGeometry(1, 0.3, 160, 20), 0.3);
    expectGood(new THREE.ConeGeometry(1, 1.5, 4, 1).toNonIndexed(), 0.2);
  });

  it.each(['mannequin.glb', 'head.glb', 'hand-left.glb'])('lays out %s and keeps its vertex numbers', async (file) => {
    const data = fs.readFileSync(`public/models/${file}`);
    const root = await parseModel3D(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), 'glb');
    let g: THREE.BufferGeometry | undefined;
    root.traverse((o) => ((o as THREE.Mesh).isMesh ? (g = (o as THREE.Mesh).geometry) : null));
    const layout = expectGood(g!, 0.35);
    const count = g!.attributes.position.count;
    // Same triangles over the same vertices, copies resolved
    const back = Array.from(layout.index, (v) => (v < count ? v : layout.splitFrom[v - count]));
    expect(back).toEqual(Array.from(g!.index!.array));
    expect(layout.splitFrom.length).toBeLessThan(count * 0.6);
  });

  it('gives the same layout every time', () => {
    const g = new THREE.TorusKnotGeometry(1, 0.3, 80, 12);
    expect(unwrapMesh(inputOf(g))).toEqual(unwrapMesh(inputOf(g)));
  });

  it('survives triangles without area', () => {
    const layout = unwrapMesh({ position: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0], index: [0, 1, 2, 1, 3, 1] });
    expect(layout.uv.every(Number.isFinite)).toBe(true);
  });

  it('tells UVs one can paint on from shared, missing, and tiled ones', () => {
    const plane = new THREE.PlaneGeometry(1, 1, 4, 4);
    expect(areUvsPaintable(inputOf(plane), plane.attributes.uv.array)).toBe(true);
    // Every side of the cube has the whole texture
    const cube = new THREE.BoxGeometry(1, 1, 1);
    expect(areUvsPaintable(inputOf(cube), cube.attributes.uv.array)).toBe(false);
    expect(areUvsPaintable(inputOf(plane), undefined)).toBe(false);
    expect(areUvsPaintable(inputOf(plane), Array.from(plane.attributes.uv.array, (v) => v * 3))).toBe(false);
    expect(areUvsPaintable(inputOf(plane), new Float32Array(plane.attributes.uv.array.length))).toBe(false);
  });

  it('packs boxes apart', () => {
    const boxes = Array.from({ length: 60 }, (_, i) => ({ w: 5 + ((i * 7) % 23), h: 5 + ((i * 11) % 31) }));
    const at = packBoxes(boxes, 256)!;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = 0; j < i; j++) {
        const apart =
          at[i][0] + boxes[i].w <= at[j][0] || at[j][0] + boxes[j].w <= at[i][0] ||
          at[i][1] + boxes[i].h <= at[j][1] || at[j][1] + boxes[j].h <= at[i][1];
        expect(apart).toBe(true);
      }
    }
    expect(packBoxes(boxes, 32)).toBeNull();
  });
});
