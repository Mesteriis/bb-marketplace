import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bundleFixture } from "../tests/package.ts";

it("pins Rolldown directly for SDK development", async () => {
  const metadata = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  expect(metadata.devDependencies).toMatchObject({ rolldown: "1.3.4" });
});

it("ships the Zod copyright and full MIT terms next to the bundle", async () => {
  const dir = await bundleFixture();
  try {
    const notice = await readFile(join(dir, "THIRD_PARTY_NOTICES"), "utf8");
    expect(notice).toContain("Copyright (c) 2025 Colin McDonnell");
    expect(notice).toContain("The above copyright notice and this permission notice shall be included");
    expect(notice).toContain("SOFTWARE.");
    const root = await readFile(new URL("../../../../../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");
    expect(root).toContain("## Commander Extension SDK (TypeScript)");
    expect(root).toContain("Copyright (c) 2025 Colin McDonnell");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
