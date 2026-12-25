import { expect, it } from "vitest";
import { runInThisContext } from "node:vm";

it("installs the DOM observer for component tests", () => {
  expect(typeof ResizeObserver).toBe("function");
  expect(runInThisContext("typeof ResizeObserver")).toBe("function");
});
