import { describe, expect, it } from "vitest";
import { rate } from "./Prices";

describe("rate", () => {
  it("drops cents on whole dollars and keeps them otherwise", () => {
    expect(rate(3)).toBe("$3");
    expect(rate(4.5)).toBe("$4.50");
    expect(rate(0.1)).toBe("$0.10");
    expect(rate(0.075)).toBe("$0.075");
    expect(rate(22.5)).toBe("$22.50");
  });

  it("shows a dash for a rate the provider doesn't publish", () => {
    expect(rate(undefined)).toBe("–");
  });
});
