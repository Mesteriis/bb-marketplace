import { createHash } from "node:crypto";
import { EXTENSION_MODIFIED_FILE_LIMIT, type ExtensionModified } from "../../core/wire/rpc.ts";
import type { ExtensionFileDigest } from "./extension-install.ts";

export type ExtensionFileRow = {
  path: string;
  sha256: string;
  kind: "file" | "symlink";
  executable: 0 | 1;
  stamp: string | null;
};

export function stagingDigest(hashes: ReadonlyMap<string, ExtensionFileDigest>) {
  const files = [...hashes.keys()].sort().map((path) => {
    const { kind, executable, sha256 } = hashes.get(path)!;
    return [path, kind, executable, sha256];
  });
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

export function describeFileChanges(saved: readonly ExtensionFileRow[], hashes: ReadonlyMap<string, ExtensionFileDigest>): ExtensionModified {
  const baseline = new Map(saved.map((file) => [file.path, file]));
  const paths = [...new Set([...baseline.keys(), ...hashes.keys()])].sort();
  const files: ExtensionModified["files"] = [];
  let remaining = 0;
  for (const path of paths) {
    const expected = baseline.get(path);
    const actual = hashes.get(path);
    if (expected && actual && expected.sha256 === actual.sha256
      && expected.kind === actual.kind && !!expected.executable === actual.executable) continue;
    if (files.length === EXTENSION_MODIFIED_FILE_LIMIT) {
      remaining++;
      continue;
    }
    files.push({
      path, kind: !expected ? "added" : !actual ? "removed" : "changed",
      ...(expected && { expected: expected.sha256 }),
      ...(actual && { actual: actual.sha256 }),
    });
  }
  return { files, remaining };
}
