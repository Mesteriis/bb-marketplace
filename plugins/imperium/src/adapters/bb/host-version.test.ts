import { describe, expect, it } from "vitest";
import { createHostVersion, hostVersion } from "./host-version.ts";

describe("hostVersion: источник версии хост-SDK (T229 R-05, T349)", () => {
  it("(3) источник отдал 0.6.255 → строка версии; синхронный и асинхронный источник равноправны", async () => {
    expect(await createHostVersion(() => "0.6.255")()).toBe("0.6.255");
    expect(await createHostVersion(async () => "0.6.255")()).toBe("0.6.255");
  });
  it("источника нет (по умолчанию) → null", async () => {
    expect(await hostVersion()).toBeNull();
    expect(await createHostVersion()()).toBeNull();
  });
  it("null, undefined, пустая и пробельная строка → null", async () => {
    for (const v of [null, undefined, "", "   "]) expect(await createHostVersion(() => v)()).toBeNull();
  });
  it("источник бросает или отклоняется → null, исключение не выходит, текст не утекает", async () => {
    expect(await createHostVersion(() => { throw new Error("S3CR3T"); })()).toBeNull();
    expect(await createHostVersion(async () => { throw new Error("S3CR3T"); })()).toBeNull();
    expect(await createHostVersion(() => Promise.reject(Object.create(null)))()).toBeNull();
  });
  it("значение не версии (текст, число, объект) → null: в sdk_version не попадает произвольный текст хоста", async () => {
    for (const v of ["S3CR3T host text", "0.6", "v0.6.255", "0.6.255 extra", 5, {}, ["0.6.255"]]) {
      expect(await createHostVersion(() => v as never)(), String(v)).toBeNull();
    }
  });
  it("граница: версия с пред-релизом и сборкой принята, длина 64 принята, 65 — нет", async () => {
    expect(await createHostVersion(() => "0.6.255-rc.1+build.5")()).toBe("0.6.255-rc.1+build.5");
    const at64 = `1.2.3-${"a".repeat(58)}`;
    expect(at64.length).toBe(64);
    expect(await createHostVersion(() => at64)()).toBe(at64);
    expect(await createHostVersion(() => `${at64}a`)()).toBeNull();
  });
  it("окружающие пробелы отрезаются", async () => {
    expect(await createHostVersion(() => " 0.6.255\n")()).toBe("0.6.255");
  });
});
