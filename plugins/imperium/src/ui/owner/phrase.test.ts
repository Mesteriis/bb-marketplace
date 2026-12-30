// T1558 (D1204): своя фраза окна даёт тот же ключ, что сервер (`derivePhraseKey`) на node:crypto; ожидания — литералы.
import { describe, expect, it } from "vitest";
import { OWNER_KDF } from "../../core/application/assurance/crypto-port.ts";
import { derivePhraseKey } from "../../core/application/assurance/owner-proof.ts";
import { nodeOwnerCrypto } from "../../../tests/support/node-owner-crypto.ts";
import { publicKey } from "./crypto.ts";
import { newKdf, phraseSeed, strongEnough, tooShort } from "./phrase.ts";

const KDF = { salt: "00112233445566778899aabbccddeeff", ...OWNER_KDF };
const keyOf = async (phrase: string) => publicKey(await phraseSeed(phrase, KDF));

describe("ключ из своей фразы", () => {
  it.each([["кириллица и пробел внутри", "кот семь"], ["регистр сохраняется", "Кот Семь"], ["совместимая форма и края", "  ｋｏｔ7 "]])(
    "%s — тот же открытый ключ, что у проверки сервера", async (_name, phrase) => {
      const server = derivePhraseKey(nodeOwnerCrypto, phrase, KDF);
      expect(server.ok).toBe(true);
      expect(await keyOf(phrase)).toBe(server.ok ? server.key.public_key : "");
    });

  it("края и форма не различаются, регистр различается", async () => {
    expect(await keyOf("  ｋｏｔ7 ")).toBe(await keyOf("kot7"));
    expect(await keyOf("Кот семь")).not.toBe(await keyOf("кот семь"));
  });

  it("перед выводом поток отдаётся браузеру, чтобы окно успело отрисоваться", async () => {
    let ticked = false;
    setTimeout(() => { ticked = true; }, 0);
    await phraseSeed("кот семь", KDF);
    expect(ticked).toBe(true);
  });

  it("короче четырёх знаков после приведения — мало", () => {
    expect([tooShort(" а1 "), tooShort("абв"), tooShort("абвг"), tooShort("😀😀😀")]).toEqual([true, true, false, true]);
  });

  it("новая фраза получает свою соль и полные параметры; ослабленные не принимаются", () => {
    const [first, second] = [newKdf(), newKdf()];
    expect([first.N, first.r, first.p, first.salt.length, first.salt === second.salt]).toEqual([OWNER_KDF.N, OWNER_KDF.r, OWNER_KDF.p, 64, false]);
    expect([strongEnough(first), strongEnough({ ...first, N: first.N / 2 }), strongEnough({ ...first, salt: "00" })]).toEqual([true, false, false]);
  });
});
