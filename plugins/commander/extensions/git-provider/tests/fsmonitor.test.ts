import { execFileSync } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Repository } from "../src/git.ts";
import { gitProvider } from "../src/provider.ts";
import { createRepository } from "./repository.ts";

it("disables the repository's fsmonitor for list, stat and read", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "commander-git-fsmonitor-"));
  try {
    const repository = join(scratch, "repository");
    await createRepository(repository);
    const hook = join(scratch, "fsmonitor");
    const marker = join(scratch, "ran-fsmonitor");
    const quotedMarker = "'" + marker.replaceAll("'", "'\\''") + "'";
    await writeFile(hook, "#!/bin/sh\n: > " + quotedMarker + "\n", { mode: 0o700 });
    execFileSync("git", ["-C", repository, "config", "--local", "core.fsmonitor", hook], {
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    });

    const signal = new AbortController().signal;
    const provider = {
      kind: "git-ro", address: "none" as const, profileHandle: "fsmonitor-test",
      config: { repository, ref: "HEAD" },
      async secret(): Promise<Uint8Array> { throw new Error("Unexpected Vault read"); },
      async confirmTls(): Promise<void> { throw new Error("Unexpected TLS attestation"); },
    };
    const root = { segments: [] };
    const file = { segments: [{ t: "plain.txt" }] };
    await expect(gitProvider.list({ provider, path: root, cursor: null, limit: 10 }, signal))
      .resolves.toMatchObject({
        cursor: null, entries: expect.arrayContaining([expect.objectContaining({ name: { t: "plain.txt" } })]),
      });
    await expect(gitProvider.stat({ provider, path: file }, signal))
      .resolves.toMatchObject({ entry: { kind: "file", size: "6" } });
    await expect(gitProvider.read({ provider, path: file, offset: "2", length: 3, expect: null }, signal))
      .resolves.toEqual(Uint8Array.of(99, 100, 101));
    await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });

    // Git versions need not consult fsmonitor on these requests. Check the actual
    // effective value even when the marker would also stay absent without the override.
    const git = new Repository(repository, signal);
    const effective = await git.run("config", "--get", "core.fsmonitor");
    expect(effective.toString("utf8")).toBe("false\n");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);
