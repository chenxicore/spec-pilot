import "../src/test/setup";
import { runInThisContext } from "node:vm";
import { act } from "@testing-library/react";
import { Modal } from "antd";
import { afterEach, beforeEach } from "vitest";

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function installResizeObserver() {
  globalThis.ResizeObserver ??= TestResizeObserver;
  const nodeGlobal = runInThisContext("globalThis") as typeof globalThis;
  nodeGlobal.ResizeObserver ??= TestResizeObserver;
}

installResizeObserver();
beforeEach(installResizeObserver);

// jsdom does not implement pseudo-element geometry used for modal scroll locking.
const computedStyle = window.getComputedStyle.bind(window);
window.getComputedStyle = element => {
  const style = computedStyle(element);
  // jsdom may leave these computed lengths empty. TextArea autoSize expects
  // resolved browser lengths when measuring the hidden textarea.
  if (element.tagName === "TEXTAREA") {
    for (const property of ["padding-top", "padding-bottom", "border-top-width", "border-bottom-width"]) {
      if (!style.getPropertyValue(property)) style.setProperty(property, "0px");
    }
  }
  return style;
};
window.matchMedia ??= media => ({
  media, matches: false, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  dispatchEvent: () => true
});
Element.prototype.scrollIntoView ??= () => {};

// Static Ant Design prompts are separate React roots. Dispose them after each test.
afterEach(async () => { await act(async () => { Modal.destroyAll(); }); });
