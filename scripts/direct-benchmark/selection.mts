export type BenchmarkCase = { id: string; fixture: 'admin' | 'library'; group: 'A' | 'B' | 'C'; repeat: number };
export function selectCases(selection?: string): BenchmarkCase[] {
  const all: BenchmarkCase[] = [];
  for (const repeat of [1, 2]) for (const fixture of ['admin', 'library'] as const) {
    for (const group of (repeat === 1 ? ['A', 'B', 'C'] : ['C', 'B', 'A']) as BenchmarkCase['group'][]) {
      all.push({ id: `${fixture}-${repeat}-${group}`, fixture, group, repeat });
    }
  }
  if (!selection) return all;
  const ids = selection.split(',').map(value => value.trim());
  if (new Set(ids).size !== ids.length || ids.some(id => !all.some(item => item.id === id))) {
    throw Error('Select unique known benchmark case IDs');
  }
  return ids.map(id => all.find(item => item.id === id)!);
}
