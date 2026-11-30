import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { createRepository } from "../../extensions/git-provider/tests/repository.ts";
import { createEndpoints } from "../../src/adapters/bb/endpoints.ts";
import { extensionProtocolEntry } from "../../src/adapters/bb/extension-provider.ts";
import { createExtensionStore } from "../../src/adapters/bb/extension-store.ts";
import { createProtocolRegistry } from "../../src/adapters/bb/protocol-registry.ts";
import { extensionFixture } from "../../src/adapters/bb/testing/extension-package.ts";
import { ConnectionProfile, targetDigest, writeAccess } from "../../src/core/connection-profile.ts";
import { buildPlan } from "../../src/core/planner.ts";

const example = fileURLToPath(new URL("../../extensions/git-provider/", import.meta.url));
const id = "makosh.git-provider";
const protocol = "git-ro";
const uuid = "00000000-0000-4000-8000-000000000001";
const endpoint = "git-ro:00000000-0000-4000-8000-000000000001";
const at = "2024-01-02T03:04:05.000Z";
const treeRoot = { segments: [] };
const unusual = { segments: [{ t: "space юникод\nline.txt" }] };

test.each(["dir", "archive"] as const)("installs the Git provider from %s and serves a local profile through fd 3", async (kind) => {
  const signal = new AbortController().signal;
  const { root, data, db, host } = extensionFixture();
  const store = createExtensionStore({ db, dataDir: data, host });
  const callVersion = vi.spyOn(store, "callVersion");
  const pkg = join(root, "package");
  execFileSync(process.execPath, [join(example, "scripts/build.mjs"), pkg]);
  let path = pkg;
  if (kind === "archive") {
    path = join(root, "git-provider.tgz");
    execFileSync("tar", ["-czf", path, "-C", pkg, "commander-extension.json", "dist"]);
  }
  const inspected = await store.inspect({ kind, path }, signal);
  expect(inspected).toMatchObject({
    status: "ready", manifest: { id, contributes: { providers: [{ kind: protocol, address: "none" }] } },
  });
  if (inspected.status !== "ready") throw new Error("Package inspection refused");
  expect(await store.install({ token: inspected.token }, signal)).toMatchObject({ id, state: "disabled" });
  await store.enable(id);

  const repository = join(root, "repository");
  expect(await createRepository(repository)).toBe("ccd3652986c299ddf0cf8ea4a94de374900fefe1");
  const draft = {
    protocol, address: "none" as const, name: "Git fixture",
    config: { repository, ref: "ccd3652986c299ddf0cf8ea4a94de374900fefe1" }, extensionId: id,
  };
  const target = await targetDigest(draft);
  let profile = ConnectionProfile.parse({
    ...draft, id: uuid, createdAt: at, secretRef: null, target, probe: null,
  });
  const registry = createProtocolRegistry([], {
    kinds: () => [protocol],
    get(kind) {
      const ext = store.provider(kind);
      const contribution = ext?.manifest.contributes.providers?.find((item) => item.kind === kind);
      if (!ext || !contribution) return undefined;
      return extensionProtocolEntry(ext, contribution, {
        call: (ref, method, params, abort, options) => store.callVersion(ref.id, ref.version, method, params, abort, options),
      });
    },
  });
  expect(registry.kinds).toEqual(["git-ro"]);
  const outcome = await registry.checker.probe({ profile, signal, secret: null, probeKey: null });
  expect(outcome.observed?.extensionCapabilities).toEqual({
    list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes",
  });
  profile = ConnectionProfile.parse({ ...profile, probe: { ...outcome.observed, at, target } });
  const endpoints = createEndpoints({ hosts: { experimental_client: () => ({}) } } as never, undefined, {
    has: (key) => key === endpoint, views: () => [], profile: () => profile, registry,
    async secret() { throw new Error("Unexpected Vault read"); },
  });
  try {
    const provider = endpoints.provider(endpoint);
    expect(provider.endpoint).toMatchObject({ provider: "git-ro", readOnly: true });
    const page = await provider.list(treeRoot, { limit: 10, cursor: null }, signal);
    expect(page.entries.map(({ name }) => name)).toEqual([
      { t: "dir" }, { t: "plain.txt" }, { t: "space юникод\nline.txt" },
    ]);
    expect(page.cursor).toBeNull();
    await expect(provider.stat(unusual, signal)).resolves.toMatchObject({ kind: "file", size: "10" });
    await expect(provider.read(unusual, 3n, 4, null, signal)).resolves.toEqual(Uint8Array.of(51, 52, 53, 54));

    const badDraft = { ...draft, config: { repository, ref: "refs/heads/absent" } };
    const badRef = ConnectionProfile.parse({
      ...profile, ...badDraft, target: await targetDigest(badDraft), probe: null,
    });
    await expect(registry.checker.probe({ profile: badRef, signal, secret: null, probeKey: null }))
      .rejects.toMatchObject({ code: "internal" });
    await vi.waitFor(() => expect(host.journal(id)).toContainEqual({
      version: "0.1.0", source: "stderr",
      text: "Git could not resolve the configured ref to a commit tree. Check the repository path and ref.\n",
    }));

    const matrix = registry.get(protocol)!.capabilities({ probe: null, write: writeAccess(profile) });
    expect(Object.fromEntries(matrix.rows.filter(({ capability }) =>
      ["write", "remove", "rename"].includes(capability)).map(({ capability, cell }) => [capability, cell.state])))
      .toEqual({ write: "no", remove: "no", rename: "no" });
    callVersion.mockClear();
    await expect(buildPlan({
      kind: "copy", sources: [{ endpoint: "host:fixture", path: { segments: [{ t: "plain.txt" }] } }],
      targetDir: { endpoint, path: treeRoot }, newName: null, conflictPolicy: "ask",
      verify: "size", initiator: { kind: "owner" },
    }, {
      provider: (key) => endpoints.provider(key), protectedPathsFor: () => [],
      limits: { maxItems: 10, maxDepth: 10 }, now: () => new Date(at), uuid: randomUUID,
    }, signal)).rejects.toMatchObject({ code: "read_only" });
    expect(callVersion).not.toHaveBeenCalled();

    expect(host.state(id, "0.1.0")).toBe("ready");
    await store.disable(id);
    expect(registry.kinds).toEqual([]);
    expect(host.state(id, "0.1.0")).toBe("stopped");
    await expect(provider.list(treeRoot, { limit: 10, cursor: null }, signal))
      .rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
  } finally {
    await endpoints.close();
  }
}, 30_000);
