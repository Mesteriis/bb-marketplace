// P7-14: участок проверки регистрирует две операции под их действиями; версия SDK в записи — та, с которой собран плагин.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OperationsContext } from "../src/adapters/bb/imperium-start.ts";
import { BUILD_SDK_VERSION, checksSection } from "../src/composition/checks.ts";

describe("участок checks", () => {
  it("две операции: критерии под criteria.modify, проверка под check.run", () => {
    const registered: unknown[] = [];
    const context = { registerOperation: (name: string, _handler: unknown, action: string) => void registered.push([name, action]), permissions: { forExecute: () => ({ allowed: false, code: "x" }) } };
    checksSection.operations!(context as unknown as OperationsContext);
    expect([checksSection.section, registered]).toEqual(["checks", [["criteria.modify", "criteria.modify"], ["check.run", "check.run"]]]);
  });

  it("(D925) версия SDK сборки равна закреплённой в package.json", () => {
    const pinned = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { devDependencies: Record<string, string> }).devDependencies["@get-bb/plugin-sdk"];
    expect([BUILD_SDK_VERSION, pinned]).toEqual(["0.6.255", "0.6.255"]);
  });
});
