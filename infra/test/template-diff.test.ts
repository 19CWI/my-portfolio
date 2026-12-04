import { describe, expect, it } from 'vitest';
import { formatChange, templateDiff } from '../scripts/template-diff';

const lines = (before: unknown, after: unknown) => templateDiff(before, after).map(formatChange);

describe('templateDiff', () => {
  it('reports added, removed and changed paths', () => {
    expect(lines({ a: 1, b: { c: 2 } }, { b: { c: 3 }, d: 4 })).toEqual(['- /a', '~ /b/c', '+ /d']);
  });

  it('treats arrays as whole values', () => {
    expect(lines({ s: [1, 2] }, { s: [2, 1] })).toEqual(['~ /s']);
  });

  it('escapes keys as JSON Pointer', () => {
    expect(lines({}, { '@aws-cdk/core:x': true, 'a~b': 1 })).toEqual([
      '+ /@aws-cdk~1core:x',
      '+ /a~0b',
    ]);
  });

  it('returns nothing for equal documents', () => {
    expect(templateDiff({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]);
  });
});
