import { describe, expect, it } from "vitest";
import { niceMax } from "./SpendChart";

describe("niceMax", () => {
  it("rounds up to 1, 2, 2.5 or 5 × a power of ten", () => {
    expect([niceMax(0), niceMax(0.8), niceMax(1.3), niceMax(2.2), niceMax(3.9), niceMax(7), niceMax(42), niceMax(0.031)]).toEqual([
      1, 1, 2, 2.5, 5, 10, 50, 0.05,
    ]);
  });
});
