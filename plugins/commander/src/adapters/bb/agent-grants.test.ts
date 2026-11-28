import { expect, test } from "vitest";
import { parsePosix } from "../../core/path.ts";
import { covers, createAgentGrants } from "./agent-grants.ts";

const A = "s3:5b568675-f842-4a96-83e0-78ae53d96024";
const B = "s3:6b568675-f842-4a96-83e0-78ae53d96024";
const ref = (endpoint: string, path = "/x") => ({ endpoint, path: parsePosix(path) });
const root = parsePosix("/");

function make() {
  const data = new Map<string, unknown>();
  const kv = { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => { data.set(key, value); } };
  return { grants: createAgentGrants(kv as never), data };
}

test("revokeEndpoint removes the explicit rows of that endpoint only", async () => {
  const { grants } = make();
  await grants.set({ threadId: "t1", endpoint: A, scope: root, permissions: ["read"] });
  await grants.set({ threadId: "t1", endpoint: B, scope: root, permissions: ["read"] });
  await grants.revokeEndpoint(A);
  expect(await grants.list()).toEqual([{ threadId: "t1", endpoint: B, scope: root, permissions: ["read"] }]);
});

test("a wildcard grant stays listed for the owner but stops covering the revoked endpoint", async () => {
  const { grants } = make();
  const row = { threadId: "t1", endpoint: "*" as const, scope: root, permissions: ["read" as const] };
  await grants.set(row);
  expect(covers(await grants.forThread("t1"), ref(A), "read")).toBe(true);
  await grants.revokeEndpoint(A);
  expect(await grants.list()).toEqual([row]);
  const rows = await grants.forThread("t1");
  expect(covers(rows, ref(A), "read")).toBe(false);
  expect(covers(rows, ref(B), "read")).toBe(true);
});

test("a thread-wide wildcard row is excluded too, for every thread", async () => {
  const { grants } = make();
  await grants.set({ threadId: "*", endpoint: "*", scope: root, permissions: ["read"] });
  await grants.revokeEndpoint(A);
  expect(covers(await grants.forThread("t9"), ref(A), "read")).toBe(false);
  expect(covers(await grants.forThread("t9"), ref(B), "read")).toBe(true);
});

test("the owner setting the same wildcard row again lifts the exclusion for that thread and scope only", async () => {
  const { grants } = make();
  await grants.set({ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] });
  await grants.set({ threadId: "t2", endpoint: "*", scope: root, permissions: ["read"] });
  await grants.revokeEndpoint(A);
  await grants.set({ threadId: "t1", endpoint: "*", scope: root, permissions: ["read", "write"] });
  expect(covers(await grants.forThread("t1"), ref(A), "read")).toBe(true);
  expect(covers(await grants.forThread("t2"), ref(A), "read")).toBe(false);
});

test("an explicit grant given again after the revoke covers the endpoint although the wildcard stays excluded", async () => {
  const { grants } = make();
  await grants.set({ threadId: "t1", endpoint: "*", scope: parsePosix("/other"), permissions: ["read"] });
  await grants.revokeEndpoint(A);
  await grants.set({ threadId: "t1", endpoint: A, scope: parsePosix("/x"), permissions: ["read"] });
  const rows = await grants.forThread("t1");
  expect(covers(rows, ref(A, "/x/y"), "read")).toBe(true);
  expect(covers(rows, ref(A, "/other/y"), "read")).toBe(false);
});

test("forgetEndpoint removes the explicit rows and the exclusions of a deleted profile", async () => {
  const { grants, data } = make();
  await grants.set({ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] });
  await grants.set({ threadId: "t1", endpoint: A, scope: root, permissions: ["read"] });
  await grants.revokeEndpoint(A);
  await grants.forgetEndpoint(A);
  expect(await grants.list()).toEqual([{ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] }]);
  expect(data.get("agent-grant-exclusions")).toEqual([]);
});
