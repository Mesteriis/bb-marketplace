// The plugin's schedules registered through one door: every run is measured under «фон: имя» (`diagnostics.timings`).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Measure } from "../diagnostics/measure.ts";

/**
 * `host` behind `replaced`: everything else is read from it when asked, and the methods it inherits run as its own.
 * The proxy stands over an empty object, not over the host: a frozen host could not be answered for differently.
 */
function inFront<T extends object>(host: T, replaced: Partial<T>): T {
  const read = (key: string | symbol): unknown => {
    if (Object.hasOwn(replaced, key)) return replaced[key as keyof T];
    const value: unknown = Reflect.get(host, key, host);
    // A method the host inherits runs as the host's own (it may read private fields); what the host holds itself —
    // a part of its API, a function of its own — is handed over as it is.
    return typeof value === "function" && !Object.hasOwn(host, key) ? value.bind(host) : value;
  };
  return new Proxy({}, {
    get: (_own, key) => read(key),
    has: (_own, key) => Reflect.has(host, key),
    ownKeys: () => Reflect.ownKeys(host),
    // What a copy by spread takes: the host's own enumerable fields, each read through the door.
    getOwnPropertyDescriptor(_own, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(host, key);
      return descriptor && { value: read(key), enumerable: descriptor.enumerable ?? false, configurable: true, writable: true };
    },
  }) as T;
}

/** What stands around a schedule's job (`changeSignal`). */
export type AroundJob = (name: string, job: () => void | Promise<void>) => Promise<void>;

/**
 * The host's API with the schedules measured, and — once `follow` is given — each job run inside it. Not a copy: what
 * the host keeps on its prototype, behind a getter (`bb.sdk` may appear after the load) or in private fields stays the
 * host's own.
 */
export function timedSchedules(bb: BbPluginApi, measure: Pick<Measure, "run">): BbPluginApi & { follow(around: AroundJob): void } {
  let around: AroundJob = async (_name, job) => { await job(); };
  const schedule: BbPluginApi["background"]["schedule"] = (name, cron, job) =>
    bb.background.schedule(name, cron, () => measure.run(`фон: ${name}`, () => around(name, job)));
  const follow = (next: AroundJob) => { around = next; };
  return inFront(bb as BbPluginApi & { follow(around: AroundJob): void }, { background: inFront(bb.background, { schedule }), follow });
}
