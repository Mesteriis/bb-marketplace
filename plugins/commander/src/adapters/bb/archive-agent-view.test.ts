import { expect, test, vi } from "vitest";
import type { Endpoint } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import type { ArchiveEntry } from "../../core/wire/archive-protocol.ts";
import { agentArchiveView } from "./archive-agent-view.ts";
import { ArchiveProvider, type ArchiveRpc } from "./archive-provider.ts";

const ENDPOINT: Endpoint = {
  id: "archive:123e4567-e89b-42d3-a456-426614174000", provider: "archive", label: "a.zip", machine: "server",
  hostId: null, readOnly: true, caseSensitive: true,
};
const signal = new AbortController().signal;
const b64 = (s: string) => Buffer.from(s).toString("base64");
const entry = (id: number, name: string, encrypted: boolean): ArchiveEntry => ({
  id, nameB64: b64(name), name, nameLossy: false, kind: "file", size: "5", csize: "5", mtime: 1732665600, mode: 0o644, encrypted,
});

// A mixed archive: a plain entry and an encrypted one. Only what the agent view asks the helper for is recorded.
function mixed() {
  const entries = [entry(0, "plain.txt", false), entry(1, "secret.txt", true)];
  const requests: string[] = [];
  const rpc = {
    request: vi.fn(async (body: { t: string; nameB64?: string }) => {
      requests.push(body.t);
      if (body.t === "list") return { json: { req: 1, t: "ok", cursor: null, entries }, data: [] };
      if (body.t === "stat") {
        const found = entries.find((e) => e.nameB64 === body.nameB64) ?? null;
        return { json: { req: 1, t: "ok", entry: found }, data: [] };
      }
      if (body.t === "read_open") return { json: { req: 1, t: "ok", stream: 1, size: "5" }, data: [] };
      if (body.t === "read") return { json: { req: 1, t: "ok", pos: 5 }, data: [new TextEncoder().encode("plain")] };
      return { json: { req: 1, t: "ok" }, data: [] };
    }) as unknown as ArchiveRpc["request"],
  } as ArchiveRpc;
  const inner = new ArchiveProvider({ endpoint: ENDPOINT, rpc, verifySource: async () => {}, password: async () => new TextEncoder().encode("owner-password") });
  return { view: agentArchiveView(inner), requests };
}

test("an agent lists a mixed archive; the encrypted entry is marked and the plain one is not", async () => {
  const { view } = mixed();
  const page = await view.list(parsePosix("/"), { cursor: null, limit: 10 }, signal);
  expect(page.entries.map((e) => [e.name, e.encrypted])).toEqual([[{ t: "plain.txt" }, undefined], [{ t: "secret.txt" }, true]]);
});

test("stat shows both, reading the plain entry works and reading the encrypted one is password_required with nothing asked of the helper", async () => {
  const { view, requests } = mixed();
  await expect(view.stat(parsePosix("/secret.txt"), signal)).resolves.toMatchObject({ encrypted: true });
  await expect(view.stat(parsePosix("/plain.txt"), signal)).resolves.not.toHaveProperty("encrypted");
  await expect(view.read(parsePosix("/plain.txt"), 0n, 5, null, signal)).resolves.toEqual(new TextEncoder().encode("plain"));
  requests.length = 0;
  await expect(view.read(parsePosix("/secret.txt"), 0n, 5, null, signal)).rejects.toMatchObject({ code: "auth_failed", reason: "password_required" });
  await expect(view.finishRead!(parsePosix("/secret.txt"), null, signal)).rejects.toMatchObject({ code: "auth_failed", reason: "password_required" });
  expect(requests).toEqual(["stat", "stat"]);
});
