import { expect, test } from "vitest";
import type { EndpointId } from "./model.ts";
import { parsePosix, type ResourcePath } from "./path.ts";
import { buildPlan, revalidate, type PlannerDeps, type PlanRequest } from "./planner.ts";
import { FakeProvider } from "./testing/fake-provider.ts";

// S26 repair 1-3: case semantics belong to the directory (its volume), not to the host. They are asked lazily: only a
// directory where two targets differ in case alone (Makefile and makefile) needs a proof that it is case-sensitive.
// Ordinary trees are never probed. A directory that cannot be proven counts as possibly case-insensitive.

const signal = new AbortController().signal;
const id = "host:x" as EndpointId;
const text = (dir: ResourcePath) => dir.segments.map((s) => ("t" in s ? s.t : "?")).join("/");

async function setup(answer: (dir: string) => boolean | null, opts: { tree?: boolean; existingTarget?: boolean } = {}) {
  const provider = new FakeProvider("host:x"); // the endpoint flag says case-sensitive (probed at HOME)
  const probed: string[] = [];
  provider.caseSensitiveAt = async (dir) => { probed.push(text(dir)); return answer(text(dir)); };
  for (const dir of ["/vol1", "/vol1/out", "/vol1/src"]) await provider.mkdir(parsePosix(dir), signal);
  if (opts.tree) {
    // 20 directories: a fixed probe limit would be exceeded, and only d7 holds a case pair.
    for (let i = 0; i < 20; i++) {
      await provider.mkdir(parsePosix(`/vol1/src/d${i}`), signal);
      provider.put(parsePosix(`/vol1/src/d${i}/file.txt`), Uint8Array.of(i), "1000000000");
    }
    provider.put(parsePosix("/vol1/src/d7/Makefile"), Uint8Array.of(1), "1000000000");
    provider.put(parsePosix("/vol1/src/d7/makefile"), Uint8Array.of(2), "1000000000");
  }
  if (opts.existingTarget) {
    await provider.mkdir(parsePosix("/vol1/out/src"), signal);
    await provider.mkdir(parsePosix("/vol1/out/src/d7"), signal);
  }
  const deps: PlannerDeps = {
    provider: () => provider, now: () => new Date("2026-11-29T00:00:00Z"), uuid: () => "00000000-0000-4000-8000-000000000001",
    limits: { maxItems: 1000, maxDepth: 8 }, protectedPathsFor: () => [],
  };
  const copy = (sources: string[], to: string): PlanRequest => ({
    kind: "copy", initiator: { kind: "owner" }, sources: sources.map((s) => ({ endpoint: id, path: parsePosix(s) })),
    targetDir: { endpoint: id, path: parsePosix(to) }, newName: null, conflictPolicy: "ask", verify: "size",
  });
  return { provider, deps, copy, probed };
}
const targetNames = (plan: { items: { target: { path: ResourcePath } | null }[] }) =>
  plan.items.map((item) => text(item.target!.path));

test("an ordinary tree of 21 directories is never probed, whatever the volumes say", async () => {
  const tree = await setup(() => false, { tree: true });
  // d7 holds the case pair, so copy only other directories: no pair, no probe.
  const plan = await buildPlan(tree.copy(Array.from({ length: 20 }, (_, i) => i).filter((i) => i !== 7).map((i) => `/vol1/src/d${i}`), "/vol1/out"), tree.deps, signal);
  expect(plan.items).toHaveLength(38);
  expect(tree.probed).toEqual([]);
});

test("a tree of more than 16 directories with Makefile and makefile in one of them passes on a case-sensitive volume; only the directory that must hold both is asked", async () => {
  const { deps, copy, probed } = await setup(() => true, { tree: true });
  const plan = await buildPlan(copy(["/vol1/src"], "/vol1/out"), deps, signal);
  expect(targetNames(plan)).toContain("vol1/out/src/d7/Makefile");
  expect(targetNames(plan)).toContain("vol1/out/src/d7/makefile");
  // d7 does not exist in the target yet: the nearest existing directory above it is the one whose volume decides.
  expect(probed).toEqual(["vol1/out"]);
});

test("the same pair into an existing nested directory that is case-insensitive (casefold) is refused, and the other directories are not asked", async () => {
  const { deps, copy, probed } = await setup((dir) => dir !== "vol1/out/src/d7", { tree: true, existingTarget: true });
  await expect(buildPlan(copy(["/vol1/src"], "/vol1/out"), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
  expect(probed).toEqual(["vol1/out/src/d7"]);
});

test("a directory that cannot be classified is treated as possibly case-insensitive: the pair is refused, not ignored", async () => {
  const { deps, copy } = await setup(() => null, { tree: true });
  await expect(buildPlan(copy(["/vol1/src"], "/vol1/out"), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
});

test("the check before a run asks again: a target directory that turned out case-insensitive is refused", async () => {
  let answer: boolean | null = true;
  const { deps, copy } = await setup(() => answer, { tree: true });
  const plan = await buildPlan(copy(["/vol1/src/d7"], "/vol1/out"), deps, signal);
  answer = false;
  await expect(revalidate(plan, deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
});

test("a provider without the probe keeps its endpoint flag", async () => {
  const { provider, deps, copy } = await setup(() => false, { tree: true });
  delete (provider as { caseSensitiveAt?: unknown }).caseSensitiveAt;
  const plan = await buildPlan(copy(["/vol1/src/d7"], "/vol1/out"), deps, signal);
  expect(plan.items).toHaveLength(4);
});

test("a case-only rename where the endpoint is case-insensitive (APFS home) is the case-change path: the target is absent, nothing to probe", async () => {
  const provider = new FakeProvider("host:x", false);
  await provider.mkdir(parsePosix("/d"), signal);
  provider.put(parsePosix("/d/a"), Uint8Array.of(1), "1000000000");
  const probed: string[] = [];
  provider.caseSensitiveAt = async (dir) => { probed.push(text(dir)); return false; };
  const deps: PlannerDeps = {
    provider: () => provider, now: () => new Date("2026-11-29T00:00:00Z"), uuid: () => "00000000-0000-4000-8000-000000000001",
    limits: { maxItems: 1000, maxDepth: 8 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "rename", initiator: { kind: "owner" }, sources: [{ endpoint: id, path: parsePosix("/d/a") }], targetDir: null,
    newName: { t: "A" }, conflictPolicy: "ask", verify: "size",
  }, deps, signal);
  expect(plan.items[0].expectTarget).toBe("absent");
  expect(probed).toEqual([]);
});

test("a case-only rename on an endpoint flagged case-sensitive: proven case-sensitive directory renames normally, an unproven one is refused", async () => {
  for (const [answer, outcome] of [[true, "ok"], [false, "refused"], [null, "refused"]] as const) {
    const { provider, deps } = await setup(() => answer);
    provider.put(parsePosix("/vol1/out/a"), Uint8Array.of(1), "1000000000");
    const rename: PlanRequest = {
      kind: "rename", initiator: { kind: "owner" }, sources: [{ endpoint: id, path: parsePosix("/vol1/out/a") }], targetDir: null,
      newName: { t: "A" }, conflictPolicy: "ask", verify: "size",
    };
    if (outcome === "ok") {
      const plan = await buildPlan(rename, deps, signal);
      expect(plan.items[0].expectTarget).toBe("absent");
    } else {
      await expect(buildPlan(rename, deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
    }
  }
});
