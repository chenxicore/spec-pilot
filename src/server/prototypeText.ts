import type { PrototypeInteraction } from "../domain/project/types";

/** Shared browser-side helpers. Keep this source self-contained: it runs both
 * in opaque prototype frames and in Playwright without transpiler closures. */
export const PROTOTYPE_TEXT_HELPERS = String.raw`
  const normalizePrototypeText = (text) => text.replace(/\s+/gu, " ").trim();
  const prototypeTextExcluded = (node) => {
    if (node.matches('script, style, template, noscript, [hidden], [inert], [aria-hidden="true"]')) return true;
    const style = getComputedStyle(node);
    return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0";
  };
  const renderedPrototypeText = (target) => {
    for (let node = target; node instanceof Element; node = node.parentElement) {
      if (prototypeTextExcluded(node)) return "";
    }
    const read = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
      if (!(node instanceof Element) || prototypeTextExcluded(node)) return "";
      if (node.tagName === "BR") return "\n";
      const content = Array.from(node.childNodes, read).join("");
      const display = getComputedStyle(node).display;
      // Block lines and table cells separate visible words; ordinary inline
      // fragments retain their exact adjacency (for example a split SKU).
      return /^(?:block|flow-root|flex|grid|list-item|table(?:-.+)?)$/.test(display)
        ? "\n" + content + "\n" : content;
    };
    return normalizePrototypeText(read(target));
  };
  // An explicit hidden assertion inspects retained DOM state, rather than
  // claiming visible business evidence. Keep its existing content predicate;
  // all ordinary result assertions must use rendered, non-excluded text.
  const prototypeTextMatches = (target, expected, hidden = false) =>
    (hidden ? normalizePrototypeText(target.textContent || "") : renderedPrototypeText(target))
      .includes(normalizePrototypeText(expected));
`;

export type PrototypeExpectedSnapshot = { visible: boolean; textMatches: boolean; value?: string; attribute?: string | null };

// Playwright invokes a function argument, whereas a string is only evaluated as
// an expression. Build this closure-free function from the same browser helpers
// as the injected runner; user text travels only as a serialized argument.
export const readPrototypeExpected = new Function("target", "expected", `
  ${PROTOTYPE_TEXT_HELPERS}
  let visible = target.getClientRects().length > 0;
  for (let node = target; visible && node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (node.hidden || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") visible = false;
  }
  return { visible, textMatches: expected.text === undefined || prototypeTextMatches(target, expected.text, expected.hidden === true), value: target.value, attribute: expected.attribute ? target.getAttribute(expected.attribute.name) : undefined };
`) as (target: Element, expected: PrototypeInteraction["expected"]) => PrototypeExpectedSnapshot;
