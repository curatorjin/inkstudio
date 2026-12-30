// @ts-expect-error node built-in available in vitest runtime without @types/node
import { readdirSync, readFileSync } from 'node:fs';
// @ts-expect-error node built-in available in vitest runtime without @types/node
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import * as Icons from '..';
import { setIconPack } from '../iconPack';
import { OLD_ART, PALETTE } from '../oldArt';
import { SOLID_ART } from '../solidArt';

interface Entry {
  name: string;
  isDirectory(): boolean;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry: Entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('icon packs', () => {
  afterEach(() => setIconPack('line'));

  it('has old artwork for every icon', () => {
    expect(Object.keys(Icons).filter((name) => !OLD_ART[name])).toEqual([]);
  });

  it('has solid artwork for every icon', () => {
    expect(Object.keys(Icons).filter((name) => !SOLID_ART[name])).toEqual([]);
    const filled = Object.keys(SOLID_ART).filter((name) => /[a-z]On$/.test(name));
    expect(filled.filter((name) => !SOLID_ART[name.slice(0, -2)])).toEqual([]);
    // Icons of the app itself are drawn in both packs
    expect(Object.keys(OLD_ART).filter((name) => !SOLID_ART[name])).toEqual([]);
  });

  it('has only well formed solid artwork', () => {
    for (const [name, art] of Object.entries(SOLID_ART)) {
      for (const shape of art.split('|')) {
        expect(shape, name).toMatch(/^([ab]|[AB][\d.]+):(M[\d .,a-zA-Z-]+$|@[\d. ]+$|#[\d. ]+$)/);
        expect(shape, name).not.toMatch(/NaN|undefined/);
        const [x, y] = [geometryCount(shape, '@'), geometryCount(shape, '#')];
        if (x) expect(x, name).toBe(3);
        if (y) expect([4, 5], name).toContain(y);
      }
    }
  });

  it('fills solid shapes that are on', () => {
    const off = renderToStaticMarkup(<Icons.Star pack="solid" fill="none" />);
    const on = renderToStaticMarkup(<Icons.Star pack="solid" className="fill-current" />);
    expect(off).toContain('ui-solid-icon');
    expect(off).toContain('stroke="currentColor"');
    expect(on).not.toContain('stroke="currentColor"');
  });

  it('has only well formed artwork', () => {
    for (const [name, art] of Object.entries(OLD_ART)) {
      for (const shape of art.split('|')) {
        expect(shape, name).toMatch(/^[a-zA-Z-]{2}[\d.]*:(M|@[\d. ]+$|#[\d. ]+$)/);
        expect(PALETTE[shape[0]], `${name}: ${shape}`).toBeDefined();
        expect(PALETTE[shape[1]], `${name}: ${shape}`).toBeDefined();
        const [x, y] = [geometryCount(shape, '@'), geometryCount(shape, '#')];
        if (x) expect(x, name).toBe(3);
        if (y) expect([4, 5], name).toContain(y);
      }
    }
  });

  it('is the only way icons get into the interface', () => {
    const direct = sourceFiles('src').filter(
      (path) =>
        !/[\\/]icons[\\/]/.test(path) && /from\s+['"]lucide-react['"]/.test(readFileSync(path, 'utf8'))
    );
    expect(direct).toEqual([]);
  });

  it('follows the active pack and lets a preview pick its own', () => {
    expect(renderToStaticMarkup(<Icons.Eraser className="w-4" />)).toContain('lucide');
    expect(renderToStaticMarkup(<Icons.Eraser pack="old" />)).toContain('data-icon-pack="old"');
    setIconPack('old-gray');
    const old = renderToStaticMarkup(<Icons.Eraser className="w-4" />);
    expect(old).toContain('data-icon-pack="old-gray"');
    expect(old).toContain('w-4');
    expect(renderToStaticMarkup(<Icons.Eraser pack="line" />)).toContain('lucide');
  });

  it('shows whether a star is on', () => {
    const off = renderToStaticMarkup(<Icons.Star pack="old" fill="none" />);
    const on = renderToStaticMarkup(<Icons.Star pack="old" fill="currentColor" />);
    expect(off).toContain('data-off');
    expect(on).not.toContain('data-off');
  });
});

function geometryCount(shape: string, kind: string): number {
  const geometry = shape.slice(shape.indexOf(':') + 1);
  return geometry[0] === kind ? geometry.slice(1).trim().split(/\s+/).length : 0;
}
