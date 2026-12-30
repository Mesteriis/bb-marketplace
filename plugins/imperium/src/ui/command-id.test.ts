// D897, D908: когда `command_id` израсходован и когда повтор идёт с тем же.
import { describe, expect, it } from "vitest";
import type { Result, ResultStatus } from "../core/application/result.ts";
import { commandIdSpent, newCommandId } from "./command-id.ts";

const answer = (status: ResultStatus, retryable?: boolean): Pick<Result, "status" | "error"> => ({
  status,
  ...(retryable === undefined ? {} : { error: { code: "x", i18n_key: "error.x", params: {}, retryable } }),
});

describe("израсходован ли command_id", () => {
  it.each([
    ["ok", undefined, true],
    ["accepted_pending", undefined, true],
    ["rejected", false, true],
    ["rejected", true, false],
    ["conflict", true, false],
    ["conflict", false, true],
    ["unknown", true, false],
    ["unknown", false, false],
    ["rejected", undefined, false],
  ] as const)("%s, retryable %s → %s", (status, retryable, spent) => {
    expect(commandIdSpent(answer(status, retryable))).toBe(spent);
  });
});

it("D914: command_id_reused id не тратит — прежняя команда под ним могла исполниться", () => {
  const reused = { status: "rejected", error: { code: "command_id_reused", i18n_key: "error.command_id_reused", params: {}, retryable: false } } as const;
  expect(commandIdSpent(reused)).toBe(false);
});

describe("новый command_id", () => {
  it("UUIDv7, каждый раз другой", () => {
    const [first, second] = [newCommandId(), newCommandId()];
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
  });
});
