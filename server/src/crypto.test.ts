import { describe, expect, it } from "vitest";
import { digest, hashKey, newVirtualKey, Vault } from "./crypto.js";

describe("Vault", () => {
  it("round-trips, and the ciphertext reveals nothing", () => {
    const v = new Vault("a-long-enough-secret");
    const sealed = v.seal("sk-proj-REAL-KEY");
    expect(sealed).not.toContain("REAL");
    expect(v.open(sealed)).toBe("sk-proj-REAL-KEY");
    expect(v.seal("x")).not.toBe(v.seal("x")); // fresh IV each time
  });

  it("refuses the wrong secret and tampering", () => {
    const sealed = new Vault("a-long-enough-secret").seal("sk-ant-key");
    expect(() => new Vault("another-long-secret!").open(sealed)).toThrow();
    const parts = sealed.split(".");
    parts[3] = parts[3]!.slice(0, -2) + (parts[3]!.endsWith("A") ? "BB" : "AA");
    expect(() => new Vault("a-long-enough-secret").open(parts.join("."))).toThrow();
    expect(() => new Vault("short")).toThrow(/16/);
  });
});

describe("keys and digests", () => {
  it("virtual keys look like tg_ + 32 url-safe chars and hash stably", () => {
    const k = newVirtualKey();
    expect(k).toMatch(/^tg_[\w-]{32}$/);
    expect(hashKey(k)).toBe(hashKey(k));
    expect(hashKey(k)).not.toBe(hashKey(newVirtualKey()));
  });

  it("digest separates its parts", () => {
    expect(digest("ab", "c")).not.toBe(digest("a", "bc"));
  });
});
