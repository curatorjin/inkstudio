import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultColorSets, createInitialColorSetsState, saveColorSetsState } from '../useColorSetsStore';

const ID = 'set-manga-grays';
const storage = new Map<string, string>();

describe('manga grays', () => {
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });
  const store = (version: number, sets: unknown[]) => {
    saveColorSetsState(createInitialColorSetsState());
    const [key, raw] = [...storage][0];
    storage.set(key, JSON.stringify({ ...JSON.parse(raw), version, sets }));
  };
  const own = { id: 'mine', name: 'Mine', swatches: [{ id: 'a', hex: '#123456' }] };

  it('holds black, white and the gray of every ink density', () => {
    const { swatches } = createDefaultColorSets().find((s) => s.id === ID)!;
    expect(swatches.slice(0, 2).map((s) => s.hex)).toEqual(['#000000', '#ffffff']);
    const grays = swatches.slice(2);
    expect(grays.map((s) => parseInt(s.name!.slice(5), 10))).toEqual([90, 80, 70, 60, 50, 40, 30, 20, 15, 10, 5]);
    for (const { hex, name } of grays) {
      const ink = parseInt(name!.slice(5), 10);
      const level = Number.parseInt(hex.slice(1, 3), 16);
      expect(hex).toBe(`#${hex.slice(1, 3).repeat(3)}`);
      expect(Math.abs(level - 255 * (1 - ink / 100))).toBeLessThan(0.51);
    }
  });

  it('comes to saved sets once and does not return after it was deleted', () => {
    store(1, [own]);
    const upgraded = createInitialColorSetsState();
    expect(upgraded.sets.map((s) => s.id)).toEqual(['mine', ID]);
    saveColorSetsState({ ...upgraded, sets: upgraded.sets.filter((s) => s.id !== ID) });
    expect(createInitialColorSetsState().sets.map((s) => s.id)).toEqual(['mine']);
  });

  it('leaves a full list of sets alone', () => {
    store(1, Array.from({ length: 64 }, (_, i) => ({ ...own, id: `s${i}` })));
    expect(createInitialColorSetsState().sets.some((s) => s.id === ID)).toBe(false);
  });
});
