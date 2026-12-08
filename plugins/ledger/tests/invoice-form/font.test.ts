// Inter 4.1 for form 2 (the coordinator's word of 08.12.2026): Regular and SemiBold read by Ledger's TrueType reader and
// subset; the characters an invoice needs are there — Latin, Spanish, Cyrillic, «№», «—», «•», «·», superscript digits;
// a character Inter has not is refused by name before anything is laid out, as with DejaVu Sans.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { interRegular, interSemiBold, requireInter } from "../../src/adapters/bb/billing/inter-fonts.ts";
import { interRegularBase64, interRegularSha256, interSemiBoldBase64, interSemiBoldSha256 } from "../../src/adapters/bb/billing/inter.ts";
import { UnprintableError } from "../../src/adapters/bb/billing/pdf.ts";

test("Inter 4.1 из официального релиза: sha256 файлов как в THIRD_PARTY_NOTICES", () => {
  assert.equal(interRegularSha256, "40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82");
  assert.equal(interSemiBoldSha256, "78a843fade9d4612a5567302fb595b56976eb5fcebf4fea5a5912d638bafcde3");
  assert.equal(createHash("sha256").update(Buffer.from(interRegularBase64, "base64")).digest("hex"), interRegularSha256);
  assert.equal(createHash("sha256").update(Buffer.from(interSemiBoldBase64, "base64")).digest("hex"), interSemiBoldSha256);
});

test("покрытие: латиница, испанский, кириллица, «№», «—», «•», «·», надстрочные; эмодзи — отказ по имени", () => {
  const needed = "ABCXYZabcxyz0123456789 ÁÉÍÓÚÜÑáéíóúüñ¿¡ºª€ АБВЁЯабвёя № — • · ¹²³⁴⁵⁶⁷⁸⁹⁰ «» – % / ( ) , .";
  for (const face of [interRegular(), interSemiBold()]) {
    assert.deepEqual([...needed].filter(char => char !== " " && !face.glyphOf(char.codePointAt(0)!)), []);
    assert.ok(face.subset([face.glyphOf(0x00e1), face.glyphOf(0x2116)]).length > 0);
  }
  requireInter([needed]);
  assert.throws(() => requireInter(["Cliente 🙂"]), (error: unknown) => error instanceof UnprintableError
    && error.message === "В документе есть знаки, которые нельзя напечатать: «🙂» (U+1F642).");
});
