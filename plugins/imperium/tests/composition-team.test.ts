// P3B-15: участок настроек состава и пуска регистрирует ровно две операции под их действиями.
import { describe, expect, it } from "vitest";
import type { OperationsContext } from "../src/adapters/bb/imperium-start.ts";
import { teamSection } from "../src/composition/team.ts";

describe("участок team", () => {
  it("две операции: пределы под budget.raise, пуск под grant.expand", () => {
    const registered: unknown[] = [];
    teamSection.operations({ registerOperation: (name, _handler, action) => void registered.push([name, action]) } as OperationsContext);
    expect([teamSection.section, registered]).toEqual(["team", [["team.limits.set", "budget.raise"], ["launch.settings.set", "grant.expand"]]]);
  });
});
