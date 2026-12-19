// P3B-03: порт криптографии — параметры KDF из ADR-0011 §2.3 п.1 записаны литералом.
import { describe, expect, it } from "vitest";
import { OWNER_KDF } from "./crypto-port.ts";

describe("OWNER_KDF", () => {
  it("scrypt(N=2^17, r=8, p=1)", () => {
    expect(OWNER_KDF).toEqual({ N: 131072, r: 8, p: 1 });
  });
});
