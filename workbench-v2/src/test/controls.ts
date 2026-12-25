import { fireEvent, within } from "@testing-library/react";

export function changeControl(element: Element, init: { target: { value?: string | number; files?: File[] } }) {
  if (!element.closest(".workbench-select") || init.target.value === undefined) {
    fireEvent.change(element, init);
    return;
  }
  const select = element.closest(".workbench-select")!;
  if (element.getAttribute("aria-expanded") !== "true") fireEvent.mouseDown(element);
  const optionId = element.getAttribute("aria-controls");
  const popup = optionId ? document.getElementById(optionId) : null;
  if (!popup) throw new Error("Select did not open");
  const value = String(init.target.value);
  const option = within(popup).getAllByRole("option").find(item =>
    item.querySelector<HTMLElement>("[data-option-value]")?.dataset.optionValue === value);
  if (!option) throw new Error(`Select option missing: ${value}, ${select.textContent}`);
  fireEvent.click(option);
}

export function controlValue(element: Element) {
  return element.closest<HTMLElement>(".workbench-select")?.dataset.controlValue ??
    (element instanceof HTMLInputElement && element.type === "number" ? element.valueAsNumber : (element as HTMLInputElement).value);
}
