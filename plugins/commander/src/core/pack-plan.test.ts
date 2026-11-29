import { expect, test } from "vitest";
import { buildPlan, type PlanRequest } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { packEntryNames } from "./pack-names.ts";
import { FakeProvider } from "./testing/fake-provider.ts";

const signal = new AbortController().signal;

async function rig() {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  for (const dir of ["/in", "/in/d", "/in/d/sub", "/other"]) await from.mkdir(parsePosix(dir), signal);
  from.put(parsePosix("/in/a.txt"), new TextEncoder().encode("abc"), "1");
  from.put(parsePosix("/in/d/b.txt"), new TextEncoder().encode("de"), "2");
  from.put(parsePosix("/in/d/sub/c.txt"), new TextEncoder().encode("f"), "3");
  await to.mkdir(parsePosix("/out"), signal);
  let n = 0;
  const deps = {
    provider: (id: string) => (id === "host:from" ? from : to), now: () => new Date("2026-11-28T00:00:00.000Z"),
    uuid: () => "423e4567-e89b-42d3-a456-" + String(++n).padStart(12, "0"),
    limits: { maxItems: 1000, maxDepth: 16 }, protectedPathsFor: () => [],
  };
  return { from, to, deps };
}
const request = (over: Partial<PlanRequest> = {}): PlanRequest => ({
  kind: "pack", initiator: { kind: "owner" },
  sources: [{ endpoint: "host:from", path: parsePosix("/in/a.txt") }, { endpoint: "host:from", path: parsePosix("/in/d") }],
  targetDir: { endpoint: "host:to", path: parsePosix("/out") }, newName: { t: "x.zip" }, conflictPolicy: "ask", verify: "size", ...over,
});

test("a pack plan lists every entry with the archive as its target and the archive's state as expectTarget", async () => {
  const { deps } = await rig();
  const plan = await buildPlan(request(), deps, signal);
  expect(plan.kind).toBe("pack");
  expect(plan.targetDir).toEqual({ endpoint: "host:to", path: parsePosix("/out") });
  expect(plan.items.map((item) => [item.source!.path.segments.map((s) => ("t" in s ? s.t : "?")).join("/"), item.kind, item.fingerprint!.size])).toEqual([
    ["in/a.txt", "file", "3"], ["in/d", "dir", "0"], ["in/d/sub", "dir", "0"], ["in/d/sub/c.txt", "file", "1"], ["in/d/b.txt", "file", "2"],
  ]);
  for (const item of plan.items) {
    expect(item.target).toEqual({ endpoint: "host:to", path: parsePosix("/out/x.zip") });
    expect(item.expectTarget).toBe("absent");
  }
  expect(plan.totalBytes).toBe("6");
  expect(packEntryNames(plan.items)).toEqual(["a.txt", "d", "d/sub", "d/sub/c.txt", "d/b.txt"]);
});

test("an existing archive file is recorded as its fingerprint", async () => {
  const { deps, to } = await rig();
  to.put(parsePosix("/out/x.zip"), new Uint8Array(7), "5");
  const plan = await buildPlan(request(), deps, signal);
  expect(plan.items[0]!.expectTarget).toEqual({ size: "7", mtimeNs: "5" });
});

test("the archive name decides the format and anything else is refused", async () => {
  const { deps } = await rig();
  await expect(buildPlan(request({ newName: { t: "x.tar" } }), deps, signal)).resolves.toMatchObject({ kind: "pack" });
  await expect(buildPlan(request({ newName: { t: "x.rar" } }), deps, signal)).rejects.toMatchObject({ code: "invalid_name" });
  await expect(buildPlan(request({ newName: { t: ".zip" } }), deps, signal)).rejects.toMatchObject({ code: "invalid_name" });
  await expect(buildPlan(request({ newName: null }), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
});

test("an archive inside a packed directory, or two sources with one name, is refused", async () => {
  const { deps, from } = await rig();
  from.put(parsePosix("/other/a.txt"), new Uint8Array(1), "4");
  await expect(buildPlan(request({
    targetDir: { endpoint: "host:from", path: parsePosix("/in/d/sub") },
  }), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
  await expect(buildPlan(request({
    sources: [{ endpoint: "host:from", path: parsePosix("/in/a.txt") }, { endpoint: "host:from", path: parsePosix("/other/a.txt") }],
  }), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
});

test("a pack plan without sources is refused", async () => {
  const { deps } = await rig();
  await expect(buildPlan(request({ sources: [] }), deps, signal)).rejects.toMatchObject({ code: "invalid_path" });
});
