// S22: the window must not keep chunks alive beyond itself (a reaction hung on a long-lived promise per step did).
import v8 from "node:v8";
import vm from "node:vm";
import { expect, test } from "vitest";
import type { Fingerprint } from "./model.ts";
import { parsePosix } from "./path.ts";
import { readWindowed } from "./read-window.ts";

v8.setFlagsFromString("--expose-gc");
const collect = vm.runInNewContext("gc") as () => void;
const mib = 1024 * 1024;

test("64 chunks of 1 MiB with window 4: at most five buffers alive at any write, none after the copy", async () => {
  const refs: WeakRef<Uint8Array>[] = [];
  const provider = {
    read: async (_path: unknown, _offset: bigint, length: number) => {
      const bytes = new Uint8Array(length);
      refs.push(new WeakRef(bytes));
      return bytes;
    },
  };
  const expected: Fingerprint = { size: String(64 * mib), mtimeNs: "1" };
  const alive: number[] = [];
  await readWindowed(
    { provider: provider as never, path: parsePosix("/a") }, expected, mib, 4, new AbortController().signal,
    (action) => action(),
    async () => {
      // Let the chunks of earlier writes go, then count what is still held.
      for (let i = 0; i < 3; i++) { collect(); await new Promise((resolve) => setTimeout(resolve, 0)); }
      alive.push(refs.filter((ref) => ref.deref() !== undefined).length);
    },
  );
  expect(refs).toHaveLength(64);
  expect(Math.max(...alive)).toBeLessThanOrEqual(5);
  for (let i = 0; i < 3; i++) { collect(); await new Promise((resolve) => setTimeout(resolve, 0)); }
  expect(refs.filter((ref) => ref.deref() !== undefined)).toHaveLength(0);
}, 30_000);
