import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
// @ts-expect-error — программа для машины, без типов
import { findChrome } from "../../../assets/imperium-live-browser.mjs";

let home = "";
afterEach(() => rm(home, { recursive: true, force: true }));

it("без установленного Chrome берёт новейший браузер из кэша, неисполняемое пропускает", async () => {
  home = await mkdtemp(join(tmpdir(), "imperium-find-"));
  const cache = join(home, process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  const old = join(cache, "chromium_headless_shell-998/chrome-headless-shell-mac-arm64/chrome-headless-shell");
  const fresh = join(cache, "chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell");
  const broken = join(cache, "chromium-1300/chrome-mac-arm64/chrome");
  for (const [path, mode] of [[old, 0o755], [fresh, 0o755], [broken, 0o644]] as const) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "");
    await chmod(path, mode);
  }
  const found = await findChrome(home, undefined);
  // На машине с обычным Chrome он в приоритете.
  expect(found.startsWith(home) ? found : "системный").toBe(found.startsWith(home) ? fresh : "системный");
  expect(await findChrome(home, null)).toBeNull();
  expect(await findChrome(home, old)).toBe(old);
});
