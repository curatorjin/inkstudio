import { describe, expect, it } from 'vitest';
import { describeImportNotes, localizeOpenError } from '../importNotes';

describe('describeImportNotes', () => {
  it('names the layers of a loss', () => {
    expect(
      describeImportNotes([
        { code: 'blend-mode', detail: 'Freeze', layers: ['Sky', 'Sea'], count: 5 },
        { code: 'reference-images', layers: [], count: 0 },
        { code: 'from-a-newer-engine', layers: [], count: 1 },
      ])
    ).toEqual([
      '• Ink Studio has no “Freeze” blending mode, the closest one is used: “Sky”, “Sea” and 3 more',
      '• Reference images were left out',
    ]);
    expect(describeImportNotes(undefined)).toEqual([]);
  });

  it('keeps the reason of the engine', () => {
    expect(localizeOpenError('The file is empty.')).toBe('The file is empty.');
    expect(localizeOpenError(null)).toBe('Unsupported or corrupted file.');
  });
});
