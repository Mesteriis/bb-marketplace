// P3B-09 (5), проверки (3) и (14): отпечаток репозитория по корневым коммитам (D369). Ожидания — литералы карточки.
import { describe, expect, it } from "vitest";
import { repoIdentity } from "./repo-identity.ts";

const one = "1".repeat(40);
const two = "2".repeat(40);
const a = "a".repeat(40);

describe("отпечаток репозитория", () => {
  it("один корень, sha1", () => {
    expect(repoIdentity("sha1", [one])).toBe("81c77a46869b0d48c3b4b433588549185b2e51a8e8b69bf3288c7ffb208ae3f5");
  });

  it("два корня в любом порядке подачи — один отпечаток", () => {
    const expected = "4e9debc39e689bf1077be224f81922a9012e0faf9daba62542c93fd0ce404f7b";
    expect(repoIdentity("sha1", [a, two])).toBe(expected);
    expect(repoIdentity("sha1", [two, a])).toBe(expected);
  });

  it("регистр идентификатора не меняет отпечаток", () => {
    expect(repoIdentity("sha1", [a.toUpperCase(), two])).toBe("4e9debc39e689bf1077be224f81922a9012e0faf9daba62542c93fd0ce404f7b");
  });

  it("повтор корня не меняет отпечаток", () => {
    expect(repoIdentity("sha1", [one, one])).toBe("81c77a46869b0d48c3b4b433588549185b2e51a8e8b69bf3288c7ffb208ae3f5");
    expect(repoIdentity("sha1", [a, a.toUpperCase(), two])).toBe("4e9debc39e689bf1077be224f81922a9012e0faf9daba62542c93fd0ce404f7b");
  });

  it("формат объектов входит в отпечаток", () => {
    const long = "1".repeat(64);
    expect(repoIdentity("sha256", [long])).toBe("ca5d355e5fa7bb38d64609289ebc19cbda835dd37e330d94936f554f6ecbd13a");
    expect(repoIdentity("sha256", [long])).not.toBe(repoIdentity("sha1", [one]));
  });

  it.each([
    ["нет ни одного корня", "sha1", []],
    ["39 знаков при sha1", "sha1", ["1".repeat(39)]],
    ["64 знака при sha1", "sha1", ["1".repeat(64)]],
    ["40 знаков при sha256", "sha256", [one]],
    ["не шестнадцатеричный знак", "sha1", ["g".repeat(40)]],
    ["перевод строки в хвосте", "sha1", [`${one}\n`]],
    ["один корень годный, второй нет", "sha1", [one, "2"]],
    ["не строка", "sha1", [42 as unknown as string]],
    ["неизвестный формат", "md5" as "sha1", [one]],
  ] as const)("%s — отпечаток не определён", (_name, format, roots) => {
    expect(repoIdentity(format, roots)).toBeUndefined();
  });
});
