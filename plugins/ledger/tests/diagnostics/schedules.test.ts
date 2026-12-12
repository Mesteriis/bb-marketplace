// The door the schedules are registered through stands in front of the host's API without copying it: what the host
// keeps on its prototype, behind getters or in private fields is read from the host itself, at the moment it is asked.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { timedSchedules } from "../../src/adapters/bb/background/schedules.ts";

class Background {
  #jobs = new Map<string, () => void | Promise<void>>();
  services: string[] = [];
  schedule(name: string, _cron: string, job: () => void | Promise<void>) { this.#jobs.set(name, job); }
  service(name: string) { this.services.push(name); }
  run(name: string) { return this.#jobs.get(name)!(); }
}

class Host {
  #bound = false;
  readonly background = new Background();
  readonly log = { lines: [] as string[], warn(message: string) { this.lines.push(message); } };
  /** Not there until the host is bound, as `bb.sdk` may be. */
  get sdk() { return this.#bound ? { threads: "ready" } : undefined; }
  bind() { this.#bound = true; }
  pluginId() { return this.#bound ? "bound" : "loading"; }
}

test("a schedule registered through the door runs measured under «фон: имя» and answers as the job did", async () => {
  const host = new Host();
  const measured: string[] = [];
  const bb = timedSchedules(host as unknown as BbPluginApi, { run: async (name, call) => { measured.push(name); return call(); } });
  let ran = 0;
  bb.background.schedule("zenmoney-sync", "0 * * * *", () => { ran++; });
  await host.background.run("zenmoney-sync");
  assert.equal(ran, 1);
  assert.deepEqual(measured, ["фон: zenmoney-sync"]);
});

test("the rest of the host is the host itself: prototype methods, private fields and what appears after the load", () => {
  const host = new Host();
  const bb = timedSchedules(host as unknown as BbPluginApi, { run: async (_name, call) => call() }) as unknown as Host;
  assert.equal(bb.sdk, undefined);
  assert.equal(bb.pluginId(), "loading");
  host.bind();
  assert.deepEqual(bb.sdk, { threads: "ready" });
  assert.equal(bb.pluginId(), "bound");
  bb.log.warn("строка");
  assert.deepEqual(host.log.lines, ["строка"]);
  bb.background.service("watcher");
  assert.deepEqual(host.background.services, ["watcher"]);
});

test("a host that is frozen, and its copy by spread (as the owner's RPC door makes one), still pass through the door", async () => {
  const jobs = new Map<string, () => void | Promise<void>>();
  const host = Object.freeze({
    background: Object.freeze({ schedule(name: string, _cron: string, job: () => void | Promise<void>) { jobs.set(name, job); }, service() { return "service"; } }),
    log: Object.freeze({ warn() { return "warned"; } }),
  });
  const measured: string[] = [];
  const bb = timedSchedules(host as unknown as BbPluginApi, { run: async (name, call) => { measured.push(name); return call(); } });
  assert.deepEqual(Object.keys(bb).sort(), ["background", "log"]);
  assert.equal("background" in bb, true);
  assert.equal((bb.log as unknown as { warn(): string }).warn(), "warned");
  // The copy the owner's door makes: its schedules are measured as well.
  const copy = { ...bb, rpc: {} };
  copy.background.schedule("ecb-rates", "20 * * * *", () => undefined);
  await jobs.get("ecb-rates")!();
  assert.deepEqual(measured, ["фон: ecb-rates"]);
  assert.equal((copy.background as unknown as { service(): string }).service(), "service");
});
