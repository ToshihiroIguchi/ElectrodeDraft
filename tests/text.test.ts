import { describe, expect, it } from 'vitest';
import { keep, parts } from '../src/core/text';
import { makeInsert, transformAll } from '../src/core/doc';
import { scaling } from '../src/core/geom';
import { omittedNotes } from '../src/io/build';

const kept = (s: string): string[] => parts(s).filter((p) => p.kept).map((p) => p.text);

describe('text that must not be translated', () => {
  it('separates names from the words around them', () => {
    expect(parts(`Layer "${keep('PATTERN')}" still contains objects.`)).toEqual([
      { text: 'Layer "', kept: false },
      { text: 'PATTERN', kept: true },
      { text: '" still contains objects.', kept: false },
    ]);
    expect(parts('Nothing to undo.')).toEqual([{ text: 'Nothing to undo.', kept: false }]);
    expect(parts('')).toEqual([]);
    expect(kept(['A', '電極 1'].map(keep).join(', '))).toEqual(['A', '電極 1']);
  });
  it('marks names in messages from the model and the importers', () => {
    expect(kept(omittedNotes(['BASE'], 0, false).join(' '))).toEqual(['BASE']);
    let text = '';
    try {
      transformAll([makeInsert('UNIT', { x: 0, y: 0 }, { rot: 0.5 })], scaling(2, 1, { x: 0, y: 0 }));
    } catch (e) {
      text = (e as Error).message;
    }
    expect(kept(text)).toEqual(['UNIT']);
  });
});
