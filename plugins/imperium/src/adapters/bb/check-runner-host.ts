import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const quote = (word: string): string => "'" + word.replaceAll("'", "'\\''") + "'";

async function put(path: string, text: string, mode: number): Promise<void> {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, text, { mode, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/** Программу кладёт worker машины проекта, поэтому execPath относится к этой машине. */
export async function installChecker({ text, sha256 }: { text: string; sha256: string },
  { signal, experimental_paths: { dataDir } }: { signal: AbortSignal; experimental_paths: { dataDir: string } },
): Promise<{ command: string | null }> {
  if (signal.aborted || createHash("sha256").update(text).digest("hex") !== sha256) return { command: null };
  const dir = join(dataDir, "check-tools");
  const script = join(dir, `imperium-check-${sha256}.mjs`);
  const executable = join(dir, `imperium-check-${sha256}`);
  const wrapper = `#!/bin/sh\nIMPERIUM_CHECK_DATA_DIR=${quote(dataDir)} ELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} ${quote(script)} "$@"\n`;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await put(script, text, 0o600);
    if (signal.aborted) return { command: null };
    await put(executable, wrapper, 0o700);
    return { command: quote(executable) };
  } catch {
    return { command: null };
  }
}
