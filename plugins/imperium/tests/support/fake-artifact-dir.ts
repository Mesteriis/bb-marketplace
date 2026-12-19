// Фейк ArtifactDirPort (C-PORTS-1 1.2; ревью T175 S-05): каталог во временной папке с режимом 0700 либо режим «недоступен»,
// как у SDK без `experimental_directory`. Не импортируется из src/**.
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapterError, type ArtifactDirPort } from "../../src/core/ports/index.ts";

export interface FakeArtifactDir extends ArtifactDirPort {
  /** Удаляет временный каталог. */
  dispose(): void;
}

export function createFakeArtifactDir(options: { readonly available?: boolean } = {}): FakeArtifactDir {
  const root = mkdtempSync(join(tmpdir(), "imperium-fake-artifacts-"));
  return {
    directory() {
      if (options.available === false) {
        return {
          ok: false,
          error: adapterError("AdapterUnavailable", "Каталог файлов плагина недоступен.", { reason: "artifact_store_unavailable" }),
        };
      }
      const dir = join(root, "files");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      return { ok: true, value: dir };
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
