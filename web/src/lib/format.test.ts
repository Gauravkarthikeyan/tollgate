import { describe, expect, it } from "vitest";
import { count, percent, ttl, usd } from "./format";

describe("usd", () => {
  it("shows cents normally and more digits only when asked for tiny amounts", () => {
    expect(usd(0)).toBe("$0.00");
    expect(usd(1234.5)).toBe("$1,234.50");
    expect(usd(0.004)).toBe("<$0.01");
    expect(usd(0.004, { precise: true })).toBe("$0.0040");
    expect(usd(0.0000223, { precise: true })).toBe("$0.000022");
    expect(usd(-2)).toBe("-$2.00");
    expect(usd(null)).toBe("unpriced");
  });
});

describe("count, percent, ttl", () => {
  it("formats", () => {
    expect([count(999), count(12_345), count(250_000), count(3_400_000)]).toEqual(["999", "12,345", "250K", "3.40M"]);
    expect([percent(1, 3), percent(1, 1000), percent(0, 5), percent(1, 0)]).toEqual(["33%", "<1%", "0%", "0%"]);
    expect([ttl(0), ttl(300), ttl(7200), ttl(172_800)]).toEqual(["off", "5 min", "2 h", "2 d"]);
  });
});
