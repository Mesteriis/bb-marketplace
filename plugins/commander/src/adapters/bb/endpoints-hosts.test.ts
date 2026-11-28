import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { expect, it, vi } from "vitest";
import { createEndpoints } from "./endpoints.ts";

// S26: the stand showed caseSensitive: false for a Linux host in the endpoint list, because the list used the default
// until the endpoint was prepared. The list must report what the host itself says (its `home` probe).

const host = (id: string, name: string, status: "connected" | "disconnected", phase = "active") => ({ id, name, status, lifecycle: { phase } });

function fakeBb(homes: Record<string, { caseSensitive: boolean } | Error>, machines = [
  host("host_mac", "Mac", "connected"), host("host_linux", "Linux", "connected"), host("host_down", "Down", "disconnected"),
]) {
  const calls: string[] = [];
  const bb = {
    sdk: {
      hosts: { list: async () => machines },
      plugins: { callRpc: async () => { throw new Error("remote hub is not part of this test"); } },
    },
    hosts: {
      experimental_client: () => ({
        call: async (method: string, _input: unknown, options: { hostId: string }) => {
          calls.push(`${method}:${options.hostId}`);
          const home = homes[options.hostId];
          if (!home || home instanceof Error) throw home ?? new Error("no such host");
          return { path: { segments: [{ t: "home" }] }, caseSensitive: home.caseSensitive };
        },
      }),
    },
  } as unknown as BbPluginApi;
  return { bb, calls };
}

it("the endpoint list reports the host's own case sensitivity before any endpoint is prepared, and asks each host once", async () => {
  const { bb, calls } = fakeBb({ host_mac: { caseSensitive: false }, host_linux: { caseSensitive: true } });
  const endpoints = createEndpoints(bb);
  const first = await endpoints.list(new AbortController().signal);
  expect(first.map(({ id, caseSensitive }) => [id, caseSensitive])).toEqual([["host:host_mac", false], ["host:host_linux", true]]);
  // A host that is not connected is not listed and not asked.
  expect(calls.sort()).toEqual(["home:host_linux", "home:host_mac"]);
  await endpoints.list(new AbortController().signal);
  expect(calls).toHaveLength(2);
});

it("a host whose home probe fails is listed as case-insensitive (the safe default) and is asked again next time", async () => {
  const { bb, calls } = fakeBb({ host_mac: { caseSensitive: false }, host_linux: new Error("worker gone") });
  const endpoints = createEndpoints(bb);
  const listed = await endpoints.list(new AbortController().signal);
  expect(listed.find(({ id }) => id === "host:host_linux")?.caseSensitive).toBe(false);
  await endpoints.list(new AbortController().signal);
  expect(calls.filter((call) => call === "home:host_linux")).toHaveLength(2);
  vi.restoreAllMocks();
});

it("only connected hosts in the active phase are listed (ADR 0003 section 7): a disconnected or suspended machine is hidden", async () => {
  const { bb, calls } = fakeBb({ host_mac: { caseSensitive: false } }, [
    host("host_mac", "Mac", "connected"), host("host_off", "Off", "disconnected"),
    host("host_sleep", "Asleep", "connected", "suspended"), host("host_new", "New", "connected", "creating"),
  ]);
  const listed = await createEndpoints(bb).list(new AbortController().signal);
  expect(listed.map(({ id }) => id)).toEqual(["host:host_mac"]);
  expect(calls).toEqual(["home:host_mac"]);
});

it("preparing a network profile endpoint asks no host anything", async () => {
  const { bb, calls } = fakeBb({ host_mac: { caseSensitive: false }, host_linux: { caseSensitive: true } });
  const endpoints = createEndpoints(bb, () => null, { views: () => [], has: () => true });
  await expect(endpoints.prepare(["s3:6f9619ff-8b86-4011-b42d-00c04fc964ff"], new AbortController().signal)).rejects.toBeDefined();
  expect(calls).toEqual([]);
});
