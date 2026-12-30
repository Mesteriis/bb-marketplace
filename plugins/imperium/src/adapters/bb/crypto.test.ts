// P3C-06 (T301): серверная часть CryptoPort. Векторы — RFC 8032, §7.1; подпись самой панели проверяет
// `tests/composition-adapter-bb.test.ts` через собранный корень.
import { describe, expect, it } from "vitest";
import { createServerCrypto } from "./crypto.ts";

/** RFC 8032, TEST 2: сообщение — один байт 0x72. */
const KEY = "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c";
const SIGNATURE = "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00";

const crypto = createServerCrypto();

describe("проверка подписи", () => {
  it("известные ключ, сообщение и подпись — true; изменённый байт сообщения — false", () => {
    expect(crypto.verify(KEY, "r", SIGNATURE)).toBe(true);
    expect(crypto.verify(KEY, "s", SIGNATURE)).toBe(false);
  });

  it("изменённый байт подписи и чужой ключ — false", () => {
    expect(crypto.verify(KEY, "r", `93${SIGNATURE.slice(2)}`)).toBe(false);
    expect(crypto.verify("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "r", SIGNATURE)).toBe(false);
  });

  it.each([
    ["пустой ключ", "", SIGNATURE],
    ["короткий ключ", KEY.slice(2), SIGNATURE],
    ["ключ с хвостом не из шестнадцатеричных знаков", `${KEY}zz`, SIGNATURE],
    ["короткая подпись", KEY, SIGNATURE.slice(2)],
    ["подпись с хвостом не из шестнадцатеричных знаков", KEY, `${SIGNATURE}zz`],
    ["не строка вместо подписи", KEY, undefined as unknown as string],
  ])("негодное значение (%s) — false, а не исключение", (_label, key, signature) => {
    expect(crypto.verify(key, "r", signature)).toBe(false);
  });
});

describe("сравнение и случайные байты", () => {
  it.each([["ab12", "ab12", true], ["ab12", "ab13", false], ["ab12", "ab1200", false], ["ab12", "", false], ["", "", true]])(
    "equal(%j, %j) = %s",
    (a, b, expected) => expect(crypto.equal(a, b)).toBe(expected),
  );

  it("randomHex отдаёт столько байт, сколько спрошено, и каждый раз другие", () => {
    const [first, second] = [crypto.randomHex(16), crypto.randomHex(16)];
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(first).not.toBe(second);
    expect(crypto.randomHex(3)).toMatch(/^[0-9a-f]{6}$/);
  });

  it("у серверной части нет операций с фразой владельца: только проверка, сравнение и случайные байты", () => {
    expect(Object.keys(crypto).sort()).toEqual(["equal", "randomHex", "verify"]);
  });
});
