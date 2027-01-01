import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkWorld } from "../../../tests/support/check-host.ts";
import type { CommandRun } from "../../core/ports/file-check.ts";
import { createCardCheckBaseline } from "./check-card-baseline.ts";

const old = "api.test.ts > reads response";
const base = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const head = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const run: CommandRun = { command: "npm test", exitCode: 1, durationMs: 200, timedOut: false, tail: "",
  digest: { tool: "vitest", unit: "tests", passed: 0, failed: 1, skipped: 0, warnings: null,
    failures: [], more: [], hidden: 0, lines: 20, comparisonVersion: 2, testFailures: [old], comparisonRepeated: true } };
let w: ReturnType<typeof checkWorld>;
beforeEach(() => { w = checkWorld(); });
afterEach(() => w.close());

function input(hostId: string, result: (hostId: string) => Promise<CommandRun | null>) {
  const copy = { hostId, environmentId: "env", path: "/copy" };
  return {
    storage: w.k.uow, now: () => 1, taskId: "t1", campaignId: "c1", host: { baseline: result, base: async () => base },
    copy, head, runs: new Map([["criterion", run]]), stopped: () => false,
    async *sources() { yield copy; },
  };
}

it("сравнивает только падения, которые повторились на исходной вершине", async () => {
  const measure = vi.fn().mockResolvedValueOnce(run).mockResolvedValueOnce({ ...run, exitCode: 0 }).mockResolvedValue(run);
  const check = createCardCheckBaseline();
  const work = input("h1", measure);
  expect(await check(work)).toEqual([]);
  expect(await check(work)).toMatchObject([{ old: ["api.test.ts > reads response"], fresh: [] }]);
  expect(await check(work)).toMatchObject([{ old: ["api.test.ts > reads response"], fresh: [] }]);
  expect(measure).toHaveBeenCalledTimes(4);
});

it("отдельно называет новый тест первого запуска и прежний тест повтора", async () => {
  const check = createCardCheckBaseline();
  const work = input("h1", async () => run);
  const digest = { ...run.digest!, testFailures: ["api.test.ts > retries after 503", old] };
  const reviewed = await check({ ...work, runs: new Map([["criterion", { ...run, digest }]]) });
  expect(reviewed).toMatchObject([{ old: ["api.test.ts > reads response"], fresh: ["api.test.ts > retries after 503"] }]);
});

it("отказ копии не записывается в кэш", async () => {
  const measure = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(run);
  const check = createCardCheckBaseline();
  const work = input("h1", measure);
  expect(await check(work)).toEqual([]);
  expect(await check(work)).toMatchObject([{ old: ["api.test.ts > reads response"] }]);
  expect(measure).toHaveBeenCalledTimes(3);
});

it("результат и одновременный запуск принадлежат конкретной машине", async () => {
  const measure = vi.fn(async (host: string) => host === "h1" ? run : { ...run, exitCode: 0 });
  const check = createCardCheckBaseline();
  const results = await Promise.all([check(input("h1", measure)), check(input("h2", measure))]);
  expect(results).toMatchObject([[{ old: ["api.test.ts > reads response"] }], []]);
  expect(measure.mock.calls.map(([host]) => host).sort()).toEqual(["h1", "h1", "h2"]);
});
