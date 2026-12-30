import { beforeEach, describe, expect, it } from 'vitest';
import {
  documentStoreActions,
  selectCompositionGuides,
  useDocumentStore,
} from '../../stores/useDocumentStore';
import type { DocumentTab } from '../../types/editor';
import {
  computeGoldenSpiral,
  goldenSpiralPath,
  PHI,
  SPIRAL_CORNERS,
} from '../compositionGuides';

/** Opens the given artworks without a guide, the first one active. */
const openDocuments = (...ids: string[]) =>
  useDocumentStore.setState({
    documents: ids.map((id) => ({ id }) as DocumentTab),
    activeDocumentId: ids[0] ?? null,
    compositionGuides: {},
  });

describe('golden spiral', () => {
  const dist = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]);

  it('runs through the corners of the squares, each arc smaller by the golden ratio', () => {
    const { points } = computeGoldenSpiral(PHI * 1000, 1000, 'top-right');
    expect(points[0]).toEqual([0, 0]);
    expect(points[1][0]).toBeCloseTo(1000, 6);
    expect(points[1][1]).toBeCloseTo(1000, 6);
    expect(points[2][0]).toBeCloseTo(PHI * 1000, 6);
    expect(points[2][1]).toBeCloseTo(1000 - 1000 / PHI, 6);
    for (const i of [0, 1, 2, 3, 4]) {
      expect(dist(points[i], points[i + 1]) / dist(points[i + 1], points[i + 2])).toBeCloseTo(PHI, 6);
    }
  });

  it('draws the curve as one arc per quarter turn', () => {
    const spiral = computeGoldenSpiral(PHI * 1000, 1000, 'top-right');
    const d = goldenSpiralPath(spiral);
    // First quarter: a circle of radius 1000 from the top left corner, turning counter-clockwise.
    const first = /^M0 0A([\d.]+) ([\d.]+) 0 0 0 ([\d.]+) ([\d.]+)A/.exec(d);
    expect(first?.slice(1).map(Number).map(Math.round)).toEqual([1000, 1000, 1000, 1000]);
    expect(d.split('A')).toHaveLength(spiral.points.length);

    // Mirrored to the other side, the same quarter turns the other way.
    const mirrored = goldenSpiralPath(computeGoldenSpiral(PHI * 1000, 1000, 'top-left'));
    expect(mirrored).toMatch(/^M[\d.]+ 0A[\d.]+ [\d.]+ 0 0 1 /);
    // A portrait canvas swaps the axes, which reverses the turn once more.
    expect(computeGoldenSpiral(1000, 1600, 'top-left').clockwise).toBe(false);

    // Stretched over a square canvas, the circles become ellipses.
    const stretched = goldenSpiralPath(computeGoldenSpiral(1000, 1000, 'top-right'));
    expect(stretched).toMatch(/^M0 0A61[78][\d.]* (1000|999\.9+\d*) 0 0 0 /);
    expect(goldenSpiralPath(computeGoldenSpiral(0, 0, 'top-right'))).toBe('');
  });

  it('stays inside the canvas and converges on the requested corner', () => {
    for (const [w, h] of [
      [1920, 1080],
      [1000, 1000],
      [800, 1400],
    ]) {
      for (const corner of SPIRAL_CORNERS) {
        const { points, squares } = computeGoldenSpiral(w, h, corner);
        expect(squares.length).toBeGreaterThan(8);
        for (const [x, y] of [...points, ...squares.flatMap(([a, b, c, d]) => [[a, b], [c, d]])]) {
          expect(x).toBeGreaterThanOrEqual(-1e-9);
          expect(x).toBeLessThanOrEqual(w + 1e-9);
          expect(y).toBeGreaterThanOrEqual(-1e-9);
          expect(y).toBeLessThanOrEqual(h + 1e-9);
        }
        const last = points[points.length - 1];
        expect(last[0] < w / 2).toBe(corner.endsWith('left'));
        expect(last[1] < h / 2).toBe(corner.startsWith('top'));
      }
    }
  });

  it('mirrors between corners', () => {
    const right = computeGoldenSpiral(1600, 900, 'top-right');
    const left = computeGoldenSpiral(1600, 900, 'top-left');
    const bottom = computeGoldenSpiral(1600, 900, 'bottom-right');
    right.points.forEach(([x, y], i) => {
      expect(left.points[i][0]).toBeCloseTo(1600 - x, 9);
      expect(left.points[i][1]).toBeCloseTo(y, 9);
      expect(bottom.points[i][0]).toBeCloseTo(x, 9);
      expect(bottom.points[i][1]).toBeCloseTo(900 - y, 9);
    });
  });

  it('runs the long side of the golden rectangle along the long side of the canvas', () => {
    // The first square spans the whole short side, so its edge crosses the long one.
    const [x1, y1, x2, y2] = computeGoldenSpiral(1000, 1600, 'bottom-left').squares[0];
    expect(y1).toBeCloseTo(y2, 9);
    expect(Math.abs(x2 - x1)).toBeCloseTo(1000, 9);
    const landscape = computeGoldenSpiral(1600, 1000, 'top-right').squares[0];
    expect(landscape[0]).toBeCloseTo(landscape[2], 9);
  });

  it('keeps an exact golden rectangle sized by one side, against the corner of the spiral', () => {
    const bounds = (
      corner: (typeof SPIRAL_CORNERS)[number],
      fit: 'width' | 'height',
      w: number,
      h: number
    ) => {
      const { points, squares } = computeGoldenSpiral(w, h, corner, fit);
      const xs = squares.flatMap(([x1, , x2]) => [x1, x2]);
      const ys = squares.flatMap(([, y1, , y2]) => [y1, y2]);
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      for (const [x, y] of points) {
        expect(x).toBeGreaterThanOrEqual(box[0] - 1e-9);
        expect(x).toBeLessThanOrEqual(box[2] + 1e-9);
        expect(y).toBeGreaterThanOrEqual(box[1] - 1e-9);
        expect(y).toBeLessThanOrEqual(box[3] + 1e-9);
      }
      return box.map((v) => Math.round(v * 1000) / 1000);
    };
    // Square canvas, by width: 1000 / PHI tall, free space on the far side.
    expect(bounds('top-left', 'width', 1000, 1000)).toEqual([0, 0, 1000, 618.034]);
    expect(bounds('bottom-right', 'width', 1000, 1000)).toEqual([0, 381.966, 1000, 1000]);
    // Square canvas, by height: 1000 * PHI wide, running past the far side.
    expect(bounds('top-left', 'height', 1000, 1000)).toEqual([0, 0, 1618.034, 1000]);
    expect(bounds('top-right', 'height', 1000, 1000)).toEqual([-618.034, 0, 1000, 1000]);
    // Wider than golden.
    expect(bounds('top-right', 'height', 2000, 1000)).toEqual([381.966, 0, 2000, 1000]);
    expect(bounds('bottom-left', 'width', 2000, 1000)).toEqual([0, -236.068, 2000, 1000]);
    // Portrait: the long side stays vertical.
    expect(bounds('bottom-left', 'width', 1000, 2000)).toEqual([0, 381.966, 1000, 2000]);
    expect(bounds('top-left', 'height', 1000, 2000)).toEqual([0, 0, 1236.068, 2000]);

    // The arcs stay circular: both ends of the first one are a radius away from its centre.
    const { points } = computeGoldenSpiral(2000, 1000, 'top-right', 'height');
    for (const i of [0, 1]) expect(dist(points[i], [1381.966, 0])).toBeCloseTo(1000, 3);
  });
});

describe('composition guide settings', () => {
  beforeEach(() => openDocuments('a', 'b'));
  const active = () => selectCompositionGuides(useDocumentStore.getState());

  it('starts every tab with the rule of thirds, hidden', () => {
    expect(active()).toEqual({
      visible: false,
      type: 'thirds',
      spiral: { corner: 'top-right', fit: 'stretch' },
    });
    expect(documentStoreActions.toggleCompositionGuides().visible).toBe(true);
    expect(documentStoreActions.toggleCompositionGuides().visible).toBe(false);
  });

  it('keeps a guide per tab', () => {
    documentStoreActions.updateCompositionGuides({ visible: true, type: 'golden' });
    expect(active()).toMatchObject({ visible: true, type: 'golden' });
    useDocumentStore.setState({ activeDocumentId: 'b' });
    expect(active()).toMatchObject({ visible: false, type: 'thirds' });
    useDocumentStore.setState({ activeDocumentId: 'a' });
    expect(active()).toMatchObject({ visible: true, type: 'golden' });
  });

  it('keeps the spiral options while another guide is drawn', () => {
    documentStoreActions.updateCompositionGuides({ type: 'spiral', spiral: { corner: 'top-left' } });
    expect(documentStoreActions.updateCompositionGuides({ type: 'thirds' })).toMatchObject({
      type: 'thirds',
      spiral: { corner: 'top-left', fit: 'stretch' },
    });
  });

  it('ignores changes without an open artwork', () => {
    useDocumentStore.setState({ documents: [], activeDocumentId: null });
    expect(documentStoreActions.toggleCompositionGuides().visible).toBe(false);
    expect(useDocumentStore.getState().compositionGuides).toEqual({});
  });
});
