import { describe, expect, it, vi } from "vitest";
import { memoizeSelector } from "./selector-memo.utils";

type S = { a: object; b: object };

describe("memoizeSelector", () => {
  it("reuses the value while the read inputs keep their identity", () => {
    const select = vi.fn((state: S) => ({ a: state.a }));
    const memo = memoizeSelector(select, (state: S) => [state.a, state.b]);
    const a = {};
    const b = {};

    const first = memo({ a, b });
    const second = memo({ a, b });

    expect(second).toBe(first);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("recomputes when an input reference changes", () => {
    const select = vi.fn((state: S) => ({ a: state.a }));
    const memo = memoizeSelector(select, (state: S) => [state.a, state.b]);
    const a = {};

    memo({ a, b: {} });
    memo({ a, b: {} });

    expect(select).toHaveBeenCalledTimes(2);
  });

  it("recomputes when the input list length differs", () => {
    const select = vi.fn(() => 1);
    const memo = memoizeSelector(select, (state: { x: number }) =>
      state.x > 0 ? [1] : [],
    );

    memo({ x: 1 });
    memo({ x: 0 });

    expect(select).toHaveBeenCalledTimes(2);
  });
});
