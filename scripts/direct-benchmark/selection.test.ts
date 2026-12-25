// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { selectCases } from './selection.mts';
describe('unfinished benchmark case selection', () => {
  it('retains the original 12-case design and reversed repeat order', () => {
    const cases = selectCases();
    expect(cases).toHaveLength(12);
    expect(cases.filter(c => c.fixture === 'library').map(c => c.group)).toEqual(['A', 'B', 'C', 'C', 'B', 'A']);
  });
  it('runs only explicitly selected cases in requested order', () => {
    expect(selectCases('library-2-C,library-1-A').map(c => c.id)).toEqual(['library-2-C', 'library-1-A']);
  });
  it('rejects duplicate, empty and unknown IDs before starting calls', () => {
    for (const value of ['admin-1-A,admin-1-A', 'library-1-A,', '../artifact']) expect(() => selectCases(value)).toThrow();
  });
});
