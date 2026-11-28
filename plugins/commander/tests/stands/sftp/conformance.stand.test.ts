// Runs the shared provider suite against a real sshd through the Remote Hub of a LIVE BB instance (S25 open item).
// Not part of `npm run check`: it exists only in the vitest project `stand` (COMMANDER_STAND=sftp) and it needs a
// BB instance with Remote Hub installed, an sshd stand, a profile with write access and an EMPTY directory for it.
// It connects to the network only when started by hand, after the owner's go-ahead. See tests/stands/README.md.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { CommanderError } from "../../../src/core/errors.ts";
import type { Endpoint } from "../../../src/core/model.ts";
import { join as joinPath, parsePosix, type ResourcePath } from "../../../src/core/path.ts";
import type { FileProvider } from "../../../src/core/provider.ts";
import {
  SFTP_REFUSALS, SftpRefusal, type RemoteHubPort, type SftpInput, type SftpMethodName, type SftpOutput, type SftpRefusalCode,
} from "../../../src/core/wire/remote-hub-sftp.ts";
import { sftpFastMethods } from "../../../src/adapters/bb/sftp-fast-wire.ts";
import { createSftpProvider } from "../../../src/adapters/bb/sftp-provider.ts";
import { runProviderConformance } from "../../../src/adapters/bb/testing/provider-conformance.ts";

const run = promisify(execFile);
const profileId = process.env.COMMANDER_STAND_PROFILE_ID ?? "";
const baseRoot = process.env.COMMANDER_STAND_ROOT ?? "";
// The command that reaches the stand's BB, split on spaces: for example `bb`, or `env <selector>=<value> bb`.
const bb = (process.env.COMMANDER_STAND_BB ?? "bb").split(" ").filter(Boolean);

function refusalOf(text: string): SftpRefusalCode | null {
  for (const code of Object.keys(SFTP_REFUSALS)) if (text.includes(`${code}: `)) return code as SftpRefusalCode;
  return null;
}

/** RemoteHubPort over `bb plugin rpc call makosh-remote-hub <method>`: the public RPC, as the live runs of 2a used it. */
function cliPort(): RemoteHubPort {
  return {
    async call<M extends SftpMethodName>(method: M, input: SftpInput<M>, signal: AbortSignal): Promise<SftpOutput<M>> {
      const directory = await mkdtemp(join(tmpdir(), "commander-stand-rpc-"));
      try {
        const file = join(directory, "input.json");
        await writeFile(file, JSON.stringify(input));
        const [command, ...prefix] = bb;
        const { stdout } = await run(command!, [...prefix, "plugin", "rpc", "call", "makosh-remote-hub", method, "--input-file", file, "--json"],
          { signal, maxBuffer: 64 * 1024 * 1024 });
        return sftpFastMethods[method].output.parse(JSON.parse(stdout)) as SftpOutput<M>;
      } catch (error) {
        const text = error instanceof Error ? `${error.message}\n${String((error as { stderr?: unknown }).stderr ?? "")}` : "";
        const refused = refusalOf(text);
        if (refused !== null) throw new SftpRefusal(refused);
        throw new CommanderError("connection_failed", "Remote Hub request failed", true);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}

const endpoint: Endpoint = {
  id: `sftp:${profileId || "00000000-0000-4000-8000-000000000000"}` as Endpoint["id"], provider: "sftp", label: "stand",
  machine: "127.0.0.1", hostId: null, readOnly: false, caseSensitive: true,
};

async function removeTree(provider: FileProvider, path: ResourcePath): Promise<void> {
  const signal = new AbortController().signal;
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<FileProvider["list"]>> = await provider.list(path, { cursor, limit: 1000 }, signal);
    for (const entry of page.entries) {
      const child = joinPath(path, entry.name);
      if (entry.kind === "dir") await removeTree(provider, child);
      await provider.remove(child, { kind: entry.kind === "dir" ? "dir" : "file" }, signal);
    }
    cursor = page.cursor;
  } while (cursor !== null);
}

if (profileId === "" || baseRoot === "") {
  describe("SftpProvider on a Docker sshd through a live Remote Hub", () => {
    it("needs COMMANDER_STAND_PROFILE_ID and COMMANDER_STAND_ROOT (an empty directory on the server)", () => {
      expect.fail("Set COMMANDER_STAND_PROFILE_ID, COMMANDER_STAND_ROOT and, if the stand's BB needs a selector, COMMANDER_STAND_BB");
    });
  });
} else {
  let counter = 0;
  runProviderConformance("SftpProvider (Docker sshd through the live Remote Hub)", async () => {
    const provider = createSftpProvider({ port: cliPort(), profileId, endpoint });
    const signal = new AbortController().signal;
    const root = joinPath(parsePosix(baseRoot), { t: `conformance-${Date.now()}-${++counter}` });
    await provider.mkdir(root, signal);
    return {
      provider, root,
      close: async () => {
        try { await removeTree(provider, root); await provider.remove(root, { kind: "dir" }, signal); } finally { await provider.close(); }
      },
    };
  }, {
    caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "seek"], caseSensitive: true, tls: false,
  });
}
