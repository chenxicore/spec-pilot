import type { Locator } from 'playwright';

/** Native option elements are not individually visible when the select is closed.
 * Check the rendered control and its selected value/label, never hidden options. */
export async function visibleSelectionMatches(control: Locator, expected: { value: string; label: string }) {
  if (await control.count() !== 1 || !await control.isVisible()) return false;
  const selected = await control.evaluate(element => {
    if (!(element instanceof HTMLSelectElement) || element.multiple || element.selectedOptions.length !== 1) return null;
    return { value: element.value, label: element.selectedOptions[0]!.label };
  });
  return selected?.value === expected.value && selected.label.trim() === expected.label.trim();
}
