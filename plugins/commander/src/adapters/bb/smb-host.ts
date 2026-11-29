import { join } from "node:path";
import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { psRss } from "./archive-runtime.ts";
import type { SmbHelperProcess } from "./smb-helper.ts";
import type { SmbHost } from "./smb-endpoint.ts";

/** The SMB helper's surroundings on a BB host: the plugin directory (looked up once), the host's process spawn, `ps` for memory. */
export function createSmbHost(bb: BbPluginApi): SmbHost {
  let binPath: Promise<string | null> | null = null;
  return {
    binPath() {
      binPath ??= bb.sdk.plugins.list().then(
        (installed) => {
          const root = installed.plugins.find((entry) => entry.id === bb.pluginId)?.rootDir;
          return root ? join(root, "bin", "commander-smb-helper") : null;
        },
        () => null,
      );
      return binPath;
    },
    spawn: (command, args, options) => experimental_spawnHostProcess(command, args, { env: options.env }) as unknown as SmbHelperProcess,
    readRss: psRss,
  };
}
