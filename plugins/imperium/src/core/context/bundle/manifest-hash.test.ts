import { describe, expect, it } from "vitest";
import { computeManifestHash } from "./manifest-hash.ts";
import type { BundleItem } from "./build.ts";

// Требование: хэш манифеста (C-ART-1) зависит от всех полей пункта и не зависит от порядка входа;
// порядок в каноническом виде — по возрастанию id.
const item = (over: Partial<BundleItem> = {}): BundleItem =>
  ({
    id: "b1",
    kind: "brief",
    category: "rules",
    scope: "shared",
    author: "owner",
    access: "project",
    sourceUri: "brief://b1",
    version: "v1",
    sizeBytes: 10,
    included: "inline",
    ...over,
  }) as BundleItem;

describe("computeManifestHash: эталон и порядок", () => {
  it("один пункт совпадает с эталоном shasum по канонической строке", () => {
    // Эталон: sha256 строки [["b1","brief","rules","shared","owner","project","brief://b1","v1",null,null,null,null,null,10,"inline"]]
    expect(computeManifestHash([item()])).toBe("c0c161dc3dd059634e4b4e0c8d56194803181a28565075956f503c5955b0cb13");
  });

  it("два пункта совпадают с эталоном по возрастанию id; обратный порядок строк дал бы другой хэш", () => {
    const a = item({ id: "a" });
    const b = item({ id: "b", kind: "doc", included: "by_ref" });
    // Эталон: sha256 строки с a перед b.
    expect(computeManifestHash([a, b])).toBe("158d1b74464d88000600f5323fd035ea3cd15e696128c06b5201f4b30d0dde3c");
    expect(computeManifestHash([a, b])).not.toBe("f6e7f445438b62456003c70c68cd552efe735644fedd08cb722c7d25e4f44505");
  });

  it("пустой манифест хэшируется как каноническая строка '[]'", () => {
    expect(computeManifestHash([])).toBe("4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945");
  });

  it("порядок входов не меняет хэш", () => {
    const a = item({ id: "a" });
    const b = item({ id: "b", kind: "doc", included: "by_ref" });
    expect(computeManifestHash([a, b])).toBe(computeManifestHash([b, a]));
  });
});

describe("каждое поле пункта входит в хэш", () => {
  const base = item();
  const variants: Array<[string, Partial<BundleItem>]> = [
    ["id", { id: "b2" }],
    ["kind", { kind: "doc" }],
    ["category", { category: "task" }],
    ["scope", { scope: "p-alpha" }],
    ["author", { author: "agent" }],
    ["access", { access: "owner" }],
    ["sourceUri", { sourceUri: "brief://b1-other" }],
    ["version", { version: "v2" }],
    ["commit", { commit: "a1b2c3d4e5f60718293a4b5c6d7e8f9011223344" }],
    ["hash", { hash: "a".repeat(64) }],
    ["revision", { revision: 2 }],
    ["knowledgeStatus", { knowledgeStatus: "verified" }],
    ["summarizes", { summarizes: "d1" }],
    ["sizeBytes", { sizeBytes: 11 }],
    ["included", { included: "by_ref" }],
  ];

  it.each(variants)("смена поля %s меняет хэш", (_field, over) => {
    expect(computeManifestHash([item(over)])).not.toBe(computeManifestHash([base]));
  });

  it("version и commit с одним значением различимы: значение в другом поле меняет хэш", () => {
    expect(computeManifestHash([item({ version: "x1", commit: undefined })])).not.toBe(
      computeManifestHash([item({ version: undefined, commit: "x1" })]),
    );
  });

  it("hash без version и отсутствие hash различимы", () => {
    expect(computeManifestHash([item({ version: undefined, hash: "a".repeat(64) })])).not.toBe(
      computeManifestHash([item({ version: undefined, hash: undefined })]),
    );
  });
});
