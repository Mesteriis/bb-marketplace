// T1556: поставляемая программа проверки присутствия — готовый файл с контрольной суммой, как прочие native. Здесь она не
// запускается: сверяются только байты.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../presence/", import.meta.url);
const bytes = (name: string) => readFileSync(new URL(name, dir));
const sha256 = (name: string) => createHash("sha256").update(bytes(name)).digest("hex");

describe("программа проверки присутствия", () => {
  it("файл и исходник совпадают с записанными суммами, файл исполняемый, пакет его поставляет", () => {
    const info = JSON.parse(bytes("BUILD-INFO.json").toString()) as { sha256: string; source_digest: string };
    expect(info).toEqual({ sha256: sha256("imperium-presence"), source_digest: sha256("imperium-presence.swift") });
    expect(statSync(new URL("imperium-presence", dir)).mode & 0o111).not.toBe(0);
    expect(bytes("imperium-presence").length).toBeLessThan(300 * 1024);
    expect((JSON.parse(readFileSync(new URL("../package.json", dir), "utf8")) as { files: string[] }).files).toContain("presence");
  });
});
