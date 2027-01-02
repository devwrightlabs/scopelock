import { describe, expect, it } from "vitest";
import { ApiError, createActionController } from "../src/lib/actions.ts";

describe("Handled client actions", () => {
  it.each([
    ["asynchronous rejection", async () => { throw new TypeError("Failed to fetch"); }],
    ["synchronous exception", () => { throw new Error("Could not read file."); }],
  ])("records an %s without rejecting", async (_name, operation) => {
    const controller = createActionController();
    await expect(controller.start("save", "Could not save.", operation)).resolves.toBeUndefined();
    expect(controller.getSnapshot()).toEqual([
      { key: "save", label: "Could not save.", detail: null, retrying: false },
    ]);
  });

  it("retains a failed action until a retry succeeds", async () => {
    const controller = createActionController();
    let calls = 0;
    await controller.start("quote", "Could not save the quote.", async () => {
      calls++;
      if (calls < 3) throw new ApiError("Unavailable", 503);
    });
    await controller.retry("quote");
    expect(controller.getSnapshot()).toHaveLength(1);
    await controller.retry("quote");
    expect(controller.getSnapshot()).toEqual([]);
    await controller.retry("quote");
    expect(calls).toBe(3);
  });

  it("keeps independent failures and preserves conflict details", async () => {
    const controller = createActionController();
    await controller.start("sign", "Could not sign.", () => {
      throw new ApiError("The scope changed. Reload before signing.", 409);
    });
    await controller.start("photo", "Could not save the photo.", () => {
      throw new Error("offline");
    });
    await controller.start("other", "Could not save.", () => undefined);
    expect(controller.getSnapshot().map((f) => [f.key, f.detail])).toEqual([
      ["sign", "The scope changed. Reload before signing."],
      ["photo", null],
    ]);
  });

  it("does not send duplicate writes while an action is pending", async () => {
    const controller = createActionController();
    let complete!: () => void;
    let calls = 0;
    const operation = () => {
      calls++;
      return new Promise<void>((resolve) => { complete = resolve; });
    };
    const first = controller.start("save", "Could not save.", operation);
    const second = controller.start("save", "Could not save.", operation);
    expect(calls).toBe(1);
    complete();
    await Promise.all([first, second]);
    expect(controller.getSnapshot()).toEqual([]);
  });

  it("discards failed actions and late failures when leaving the current screen", async () => {
    const controller = createActionController();
    let calls = 0;
    await controller.start("saved", "Could not save.", () => {
      calls++;
      throw new Error("offline");
    });
    let fail!: (error: Error) => void;
    const pending = controller.start("pending", "Could not save.", () => new Promise((_resolve, reject) => {
      fail = reject;
    }));
    controller.reset();
    fail(new Error("late failure"));
    await pending;
    await controller.retry("saved");
    expect(controller.getSnapshot()).toEqual([]);
    expect(calls).toBe(1);
  });
});
