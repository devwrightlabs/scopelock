/** React reassigns its click handler whenever an element updates.
 * Chrome creates another listener for each assignment, even when the handler is unchanged. */
export function preserveUnchangedClickHandlers(
  prototypes: object[] = [
    HTMLElement.prototype,
    Element.prototype,
    ...("SVGElement" in globalThis ? [SVGElement.prototype] : []),
    Document.prototype,
    Window.prototype,
  ],
): void {
  for (const prototype of prototypes) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "onclick");
    if (!descriptor?.get || !descriptor.set || !descriptor.configurable) continue;
    const { get, set } = descriptor;
    Object.defineProperty(prototype, "onclick", {
      ...descriptor,
      set(this: object, handler: unknown) {
        if (handler !== null && get.call(this) === handler) return;
        set.call(this, handler);
      },
    });
  }
}
