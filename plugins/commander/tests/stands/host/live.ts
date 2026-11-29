// S26 live steps that need the parent thread in the middle (the second host is stopped and started from outside):
//
//   node tests/stands/host/live.ts base                 make /home/bbhost/s26 once
//   node tests/stands/host/live.ts offline-start        64 MiB Mac -> second host, stop reporting once it is half done
//   node tests/stands/host/live.ts offline-status       what the job says now
//   node tests/stands/host/live.ts offline-finish       after the host is back: retry, check one copy and no temp, clean up
//
// Environment: COMMANDER_STAND_URL, COMMANDER_STAND_MAC, COMMANDER_STAND_SECOND, COMMANDER_STAND_DIR (own /private/tmp/commander-2b-s26.*),
// COMMANDER_STAND_REMOTE (/home/bbhost/s26). State between steps: <stand dir>/offline.json.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRpc, ref } from "./rpc.ts";
import { writeStreamFixture } from "../../../src/adapters/bb/testing/stream-fixture.ts";

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const mac = env("COMMANDER_STAND_MAC");
const second = env("COMMANDER_STAND_SECOND");
const standDir = env("COMMANDER_STAND_DIR");
const remoteBase = env("COMMANDER_STAND_REMOTE");
if (!/^\/private\/tmp\/commander-2b-s26\.[A-Za-z0-9]{8}$/.test(standDir)) throw new Error("not an own S26 directory");
if (!/^\/home\/bbhost\/s26$/.test(remoteBase)) throw new Error("remote base must be /home/bbhost/s26");
const rpc = createRpc({ url: env("COMMANDER_STAND_URL"), macEndpoint: mac, secondEndpoint: second });
const say = (value: Record<string, unknown>) => console.log(JSON.stringify(value));
const stateFile = join(standDir, "offline.json");
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const summary = (job: any) => ({
  state: job.state, items: job.items?.map((item: any) => ({ outcome: item.outcome, error: item.error })),
  error: job.error ? { code: job.error.code, reason: job.error.reason } : null, bytesDone: job.progress?.bytesDone,
});

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

const command = process.argv[2];
if (command === "base") {
  const made = await rpc.run({ kind: "mkdir", targetDir: ref(second, "/home/bbhost"), newName: { t: "s26" } });
  say({ step: "base", state: made.state, error: made.error ?? null });
} else if (command === "offline-start") {
  const out = join(standDir, "out-offline");
  await mkdir(out);
  // Big enough that the copy is still running when the parent stops the host (about 7 MiB/s on the stand).
  const mib = Number(process.env.OFFLINE_MIB ?? 1024);
  await writeStreamFixture(join(out, "off.bin"), mib);
  const sourceSha = await sha256Of(join(out, "off.bin"));
  const remoteDir = `${remoteBase}/off-${randomUUID()}`;
  const made = await rpc.run({ kind: "mkdir", targetDir: ref(second, remoteBase), newName: { t: remoteDir.split("/").at(-1)! } });
  if (made.state !== "completed") throw new Error("mkdir " + JSON.stringify(made));
  const plan = await rpc.plan({ kind: "copy", sources: [ref(mac, join(out, "off.bin"))], targetDir: ref(second, remoteDir), verify: "sha256" });
  const job = await rpc.rpc("plan_run", { planId: plan.id, digest: plan.digest });
  await writeFile(stateFile, JSON.stringify({ jobId: job.id, remoteDir, sourceSha, mib }));
  for (let i = 0; i < 2000; i++) {
    const now = await rpc.rpc("job_get", { jobId: job.id });
    if (now.state !== "running" && now.state !== "pending") { say({ step: "offline-start", tooLate: summary(now) }); process.exit(2); }
    if (BigInt(now.progress.bytesDone) >= 8n * 1024n * 1024n) { say({ step: "offline-start", ready: summary(now) }); break; }
    await wait(50);
  }
} else if (command === "offline-status") {
  const { jobId } = JSON.parse(await readFile(stateFile, "utf8"));
  for (let i = 0; i < 400; i++) {
    const job = await rpc.rpc("job_get", { jobId });
    if (!["running", "pending", "cancel_requested"].includes(job.state) || i === 399) { say({ step: "offline-status", ...summary(job) }); break; }
    await wait(500);
  }
} else if (command === "offline-finish") {
  const { jobId, remoteDir, sourceSha } = JSON.parse(await readFile(stateFile, "utf8"));
  const before = await rpc.rpc("job_get", { jobId });
  say({ step: "before-retry", ...summary(before), remote: await rpc.names(ref(second, remoteDir)).catch((error) => String(error)) });
  const retry = await rpc.rpc("job_retry", { jobId });
  say({ step: "retry-plan", hasPlan: retry.plan !== null, excluded: retry.excluded });
  let after = before;
  if (retry.plan) {
    after = await rpc.terminal((await rpc.rpc("plan_run", { planId: retry.plan.id, digest: retry.plan.digest })).id);
    say({ step: "retry-run", ...summary(after) });
  }
  const names = await rpc.names(ref(second, remoteDir));
  const sha = await rpc.checksum(ref(second, `${remoteDir}/off.bin`)).catch((error) => String(error));
  say({ step: "result", remoteNames: names, sha256: sha, equalsSource: sha === sourceSha });
  say({ step: "source-intact", equalsSource: (await sha256Of(join(standDir, "out-offline", "off.bin"))) === sourceSha, macNames: await readdir(join(standDir, "out-offline")) });
  const cleaned = await rpc.run({ kind: "delete", sources: [ref(second, remoteDir)] });
  say({ step: "cleanup", state: cleaned.state, gone: (await rpc.rpc("entry_stat", { ref: ref(second, remoteDir) })) === null });
  await rm(join(standDir, "out-offline"), { recursive: true, force: true });
} else {
  throw new Error("unknown command");
}
