import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Endpoint } from "../../../src/core/model.ts";
import { runProviderConformance } from "../../../src/adapters/bb/testing/provider-conformance.ts";
import { STREAM_FIXTURE_SHA256, writeStreamFixture } from "../../../src/adapters/bb/testing/stream-fixture.ts";
import { createRpc, pathOf, ref } from "./rpc.ts";
import { createRpcProvider } from "./rpc-provider.ts";

// S26: the shared provider suite and the 64 MiB round trip against the SECOND BB host of a live stand, through the
// owner RPC of the Commander on that stand (tests/stands/README.md). Runs only with COMMANDER_STAND=host.
//
//   COMMANDER_STAND=host COMMANDER_STAND_URL=http://<stand> COMMANDER_STAND_MAC=host:<id> COMMANDER_STAND_SECOND=host:<id> \
//   COMMANDER_STAND_DIR=/private/tmp/commander-2b-s26.XXXXXXXX COMMANDER_STAND_REMOTE=/home/bbhost/s26 \
//   npx vitest run --project stand

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const url = env("COMMANDER_STAND_URL");
const mac = env("COMMANDER_STAND_MAC");
const second = env("COMMANDER_STAND_SECOND");
const standDir = await realpath(env("COMMANDER_STAND_DIR"));
const remoteBase = env("COMMANDER_STAND_REMOTE");
if (!/^\/private\/tmp\/commander-2b-s26\.[A-Za-z0-9]{8}$/.test(standDir)) throw new Error("COMMANDER_STAND_DIR is not an own S26 directory");
if (!/^\/home\/bbhost\/s26(\/[A-Za-z0-9._-]+)*$/.test(remoteBase)) throw new Error("COMMANDER_STAND_REMOTE must be under /home/bbhost/s26");

const rpc = createRpc({ url, macEndpoint: mac, secondEndpoint: second });
const runId = randomUUID();
const remoteRun = `${remoteBase}/run-${runId}`;
const secondRef = (absolute: string) => ref(second, absolute);
const macRef = (absolute: string) => ref(mac, absolute);

const endpoint: Endpoint = {
  id: second as Endpoint["id"], provider: "local", label: "second host", machine: "second", hostId: second.slice(5), readOnly: false, caseSensitive: true,
};
const caps = ["list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "serverSideCopy", "seek", "checksum"] as const;

beforeAll(async () => {
  await mkdir(join(standDir, "stage"), { recursive: true });
  const base = remoteBase.slice(0, remoteBase.lastIndexOf("/"));
  // The base directory /home/bbhost/s26 itself is made once by the owner of the stand; a run only makes its own subdirectory.
  const made = await rpc.run({ kind: "mkdir", targetDir: secondRef(remoteBase), newName: { t: `run-${runId}` } });
  expect(made.state, JSON.stringify(made.error)).toBe("completed");
  void base;
}, 60_000);

afterAll(async () => {
  await rpc.removeTree(secondRef(remoteRun));
  expect(await rpc.rpc("entry_stat", { ref: secondRef(remoteRun) })).toBeNull();
  for (const name of ["stage", "out", "back", "many"]) await rm(join(standDir, name), { recursive: true, force: true });
}, 900_000);

let caseCounter = 0;
runProviderConformance("second BB host through the owner RPC of a live stand", async () => {
  const root = `${remoteRun}/case-${++caseCounter}`;
  const made = await rpc.run({ kind: "mkdir", targetDir: secondRef(remoteRun), newName: { t: `case-${caseCounter}` } });
  expect(made.state, JSON.stringify(made.error)).toBe("completed");
  const { provider, staged } = createRpcProvider({ endpoint, stageEndpoint: mac, stageDir: standDir, rpc, capabilities: caps });
  return {
    provider, root: pathOf(root), requests: () => rpc.requests(), gate: { hold: () => rpc.hold() },
    close: async () => { expect(staged()).toBe(0); },
  };
}, {
  caps, caseSensitive: true, tls: false,
  unreachable: {
    "declares exactly the expected capabilities":
      "capabilities are not visible through the owner RPC; LocalProvider on the host harness checks them (provider-conformance.test.ts)",
    "openWrite is exclusive: a second open of the same temp name is already_exists":
      "the temp name belongs to the stand's runner, a plan never exposes openWrite",
    "lists page by page: at most 1000 entries a page, a cursor, every entry exactly once":
      "the case makes 1005 directories one by one; a plan costs a round trip each (see the 1005-entry case below, which copies them in one plan)",
    "rename checks expectTarget (absent and a fingerprint) before it renames":
      "a rename plan stats the target itself; an expectTarget cannot be passed through the owner RPC (see the rename cases below)",
    "removing a non-empty directory is refused and removes nothing":
      "a delete plan removes the children first, so the provider's refusal is not reachable (see the delete case below)",
    "after a cancel every further call is refused as cancelled and no request is sent":
      "the request counter would be the RPC client's own, so the case would test the client, not the host",
    "a read cancelled while its request is held in flight sends no further request: the count is exactly the same after it settles":
      "the request counter would be the RPC client's own, so the case would test the client, not the host",
    "a changed target is never overwritten silently: commit with a stale expectTarget is refused and the target stays":
      "an expectTarget cannot be passed through the owner RPC; the plan computes it at plan time",
  },
});

describe("second host: invariants a plan shows from outside", () => {
  it("the endpoint list reports the Linux host as case-sensitive, and two names that differ only in case coexist", async () => {
    const listed = (await rpc.rpc("endpoints_list", {})).endpoints.find((item: any) => item.id === second);
    expect(listed.caseSensitive).toBe(true);
    const dir = `${remoteRun}/case-sens`;
    expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(remoteRun), newName: { t: "case-sens" } })).state).toBe("completed");
    for (const name of ["a.txt", "A.txt"]) {
      const made = await rpc.run({ kind: "mkdir", targetDir: secondRef(dir), newName: { t: name } });
      expect(made.state, JSON.stringify(made.error)).toBe("completed");
    }
    expect(await rpc.names(secondRef(dir))).toEqual(["A.txt", "a.txt"]);
  });

  it("rename onto an existing name is a conflict and nothing is overwritten; onto a free name it renames", async () => {
    const dir = `${remoteRun}/rename`;
    expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(remoteRun), newName: { t: "rename" } })).state).toBe("completed");
    for (const name of ["one", "two"]) {
      expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(dir), newName: { t: name } })).state).toBe("completed");
    }
    const clash = await rpc.run({ kind: "rename", sources: [secondRef(`${dir}/one`)], newName: { t: "two" } });
    expect(clash.state).toBe("awaiting_decision");
    expect(clash.pendingConflict.reason).toBe("exists");
    await rpc.rpc("job_cancel", { jobId: clash.id });
    expect(await rpc.names(secondRef(dir))).toEqual(["one", "two"]);
    expect((await rpc.run({ kind: "rename", sources: [secondRef(`${dir}/one`)], newName: { t: "three" } })).state).toBe("completed");
    expect(await rpc.names(secondRef(dir))).toEqual(["three", "two"]);
  });

  it("1005 entries copied in one plan are listed page by page: at most 1000 a page, a cursor, each exactly once", async () => {
    const many = join(standDir, "many");
    await mkdir(many);
    for (let i = 0; i < 1005; i++) await mkdir(join(many, "d" + String(i).padStart(4, "0")));
    const dir = `${remoteRun}/many-target`;
    expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(remoteRun), newName: { t: "many-target" } })).state).toBe("completed");
    const copied = await rpc.run({ kind: "copy", sources: [macRef(many)], targetDir: secondRef(dir) });
    expect(copied.state, JSON.stringify(copied.error)).toBe("completed");
    const first = await rpc.rpc("dir_list", { ref: secondRef(`${dir}/many`), cursor: null, limit: 1000 });
    expect(first.entries).toHaveLength(1000);
    expect(first.cursor).not.toBeNull();
    const all = await rpc.names(secondRef(`${dir}/many`));
    expect(all).toHaveLength(1005);
    expect(new Set(all).size).toBe(1005);
    expect(all[0]).toBe("d0000");
    expect(all.at(-1)).toBe("d1004");
  }, 600_000);

  it("a tree is removed by levels and nothing is left", async () => {
    const dir = `${remoteRun}/tree`;
    expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(remoteRun), newName: { t: "tree" } })).state).toBe("completed");
    expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(dir), newName: { t: "inner" } })).state).toBe("completed");
    expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(`${dir}/inner`), newName: { t: "deep" } })).state).toBe("completed");
    await rpc.removeTree(secondRef(dir));
    expect(await rpc.rpc("entry_stat", { ref: secondRef(dir) })).toBeNull();
  });
});

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

describe("second host: 64 MiB there and back", () => {
  it("the file made by the generator reaches the second host and comes back with the same SHA-256, and no temp is left on either side", async () => {
    const out = join(standDir, "out");
    const back = join(standDir, "back");
    await mkdir(out);
    await mkdir(back);
    await writeStreamFixture(join(out, "big.bin"), 64);
    const literal = "7c232225f429c63e32465fd1473e7a6c48e8d0e6006b0a5dce6250ba9f33802a";
    expect(STREAM_FIXTURE_SHA256[64]).toBe(literal);
    expect((await stat(join(out, "big.bin"))).size).toBe(64 * 1024 * 1024);
    expect(await sha256Of(join(out, "big.bin"))).toBe(literal);

    const remoteDir = `${remoteRun}/big`;
    expect((await rpc.run({ kind: "mkdir", targetDir: secondRef(remoteRun), newName: { t: "big" } })).state).toBe("completed");
    const started = Date.now();
    const there = await rpc.run({ kind: "copy", sources: [macRef(join(out, "big.bin"))], targetDir: secondRef(remoteDir), verify: "sha256" });
    const thereMs = Date.now() - started;
    expect(there.state, JSON.stringify(there.error)).toBe("completed");
    expect(await rpc.checksum(secondRef(`${remoteDir}/big.bin`))).toBe(literal);
    expect(await rpc.names(secondRef(remoteDir))).toEqual(["big.bin"]);

    const backStarted = Date.now();
    const home = await rpc.run({ kind: "copy", sources: [secondRef(`${remoteDir}/big.bin`)], targetDir: macRef(back), verify: "sha256" });
    const backMs = Date.now() - backStarted;
    expect(home.state, JSON.stringify(home.error)).toBe("completed");
    expect(await sha256Of(join(back, "big.bin"))).toBe(literal);
    expect(await readdir(back)).toEqual(["big.bin"]);
    expect(await readdir(out)).toEqual(["big.bin"]);
    console.log(JSON.stringify({ check: "64 MiB round trip", sha256: literal, macToSecondMs: thereMs, secondToMacMs: backMs }));
  }, 900_000);
});
