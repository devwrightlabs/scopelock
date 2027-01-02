import { expect, it } from "vitest";
import { preserveUnchangedClickHandlers } from "../src/lib/clickHandlers.ts";

it("does not reinstall an unchanged click handler and still replaces or removes it", () => {
  class ElementWithClick {
    handler: (() => void) | null = null;
    writes = 0;
  }
  Object.defineProperty(ElementWithClick.prototype, "onclick", {
    configurable: true,
    enumerable: true,
    get(this: ElementWithClick) { return this.handler; },
    set(this: ElementWithClick, value: (() => void) | null) {
      this.handler = value;
      this.writes++;
    },
  });
  preserveUnchangedClickHandlers([ElementWithClick.prototype]);
  const element = new ElementWithClick() as ElementWithClick & { onclick: (() => void) | null };
  const first = () => {};
  const second = () => {};

  for (let i = 0; i < 10; i++) element.onclick = first;
  expect(element.writes).toBe(1);
  element.onclick = second;
  expect(element.onclick).toBe(second);
  expect(element.writes).toBe(2);
  element.onclick = null;
  expect(element.onclick).toBeNull();
  expect(element.writes).toBe(3);
});
