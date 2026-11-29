import { expect, test } from "vitest";
import type { EndpointId } from "./model.ts";
import { parsePosix, type ResourcePath } from "./path.ts";
import { buildPlan, revalidate, type PlannerDeps, type PlanRequest } from "./planner.ts";
import { FakeProvider } from "./testing/fake-provider.ts";

// S26 repair 1: the case semantics are a property of the volume of the directory an operation works in, not of the host
// (HOME's volume says nothing about /mnt/usb). The provider may answer for a directory; null means "could not tell".

const signal = new AbortController().signal;
const id = "host:x" as EndpointId;

async function setup(answer: (dir: ResourcePath) => boolean | null) {
  const provider = new FakeProvider("host:x"); // the endpoint flag says case-sensitive (probed at HOME)
  const probed: string[] = [];
  provider.caseSensitiveAt = async (dir) => {
    probed.push(dir.segments.map((s) => ("t" in s ? s.t : "?")).join("/"));
    return answer(dir);
  };
  for (const dir of ["/vol1", "/vol1/out", "/vol2", "/vol2/out", "/vol1/src"]) await provider.mkdir(parsePosix(dir), signal);
  provider.put(parsePosix("/vol1/src/a.txt"), Uint8Array.of(1), "1000000000");
  provider.put(parsePosix("/vol1/src/A.txt"), Uint8Array.of(2), "1000000000");
  const deps: PlannerDeps = {
    provider: () => provider, now: () => new Date("2026-11-29T00:00:00Z"), uuid: () => "00000000-0000-4000-8000-000000000001",
    limits: { maxItems: 1000, maxDepth: 8 }, protectedPathsFor: () => [],
  };
  const copy = (to: string): PlanRequest => ({
    kind: "copy", initiator: { kind: "owner" },
    sources: [{ endpoint: id, path: parsePosix("/vol1/src/a.txt") }, { endpoint: id, path: parsePosix("/vol1/src/A.txt") }],
    targetDir: { endpoint: id, path: parsePosix(to) }, newName: null, conflictPolicy: "ask", verify: "size",
  });
  return { provider, deps, copy, probed };
}
const volumes = (dir: ResourcePath) => dir.segments[0] && "t" in dir.segments[0] && dir.segments[0].t === "vol2" ? false : true;

test("a and A copied into a directory on a case-sensitive volume are two targets", async () => {
  const { deps, copy } = await setup(volumes);
  const plan = await buildPlan(copy("/vol1/out"), deps, signal);
  expect(plan.items.map((item) => item.target!.path.segments.at(-1))).toEqual([{ t: "a.txt" }, { t: "A.txt" }]);
});

test("the same copy into a directory on a case-insensitive volume of the same host is refused as one colliding target", async () => {
  const { deps, copy, probed } = await setup(volumes);
  await expect(buildPlan(copy("/vol2/out"), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
  expect(probed).toContain("vol2/out");
});

test("a volume that cannot be classified is treated as possibly case-insensitive: the collision is refused, not ignored", async () => {
  const { deps, copy } = await setup(() => null);
  await expect(buildPlan(copy("/vol1/out"), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
});

test("the plan check before a run asks again: a target directory that turned out case-insensitive is refused", async () => {
  let answer: boolean | null = true;
  const { deps, copy } = await setup(() => answer);
  const plan = await buildPlan(copy("/vol1/out"), deps, signal);
  answer = false;
  await expect(revalidate(plan, deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
});

test("a provider without the probe keeps its endpoint flag", async () => {
  const { provider, deps, copy } = await setup(volumes);
  delete (provider as { caseSensitiveAt?: unknown }).caseSensitiveAt;
  const plan = await buildPlan(copy("/vol2/out"), deps, signal);
  expect(plan.items).toHaveLength(2);
});
