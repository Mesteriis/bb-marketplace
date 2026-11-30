import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { bundleModule } from "../../sdk/tests/package.ts";
import { createRepository } from "./repository.ts";

const exec = promisify(execFile);
const example = fileURLToPath(new URL("../", import.meta.url));
const cliSource = fileURLToPath(new URL("../../sdk/src/conformance-cli.ts", import.meta.url));

it("lists and reads the committed tree through commander-ext conformance", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "commander-git-"));
  try {
    const repository = join(scratch, "repository");
    expect(await createRepository(repository)).toBe("ccd3652986c299ddf0cf8ea4a94de374900fefe1");
    const fixture = join(scratch, "fixture.json");
    const expected = {
      kind: "git-ro",
      config: { repository, ref: "ccd3652986c299ddf0cf8ea4a94de374900fefe1" },
      capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" },
      directories: [
        { path: { segments: [] }, entries: [
          { name: { t: "dir" }, kind: "dir", size: "0" },
          { name: { t: "plain.txt" }, kind: "file", size: "6" },
          { name: { t: "space юникод\nline.txt" }, kind: "file", size: "10" },
        ] },
        { path: { segments: [{ t: "dir" }] }, entries: [
          { name: { t: "child.txt" }, kind: "file", size: "6" },
        ] },
      ],
      missing: { segments: [{ t: "missing" }, { t: "file" }] },
      reads: [
        { path: { segments: [{ t: "plain.txt" }] }, offset: "2", length: 3, base64: "Y2Rl" },
        { path: { segments: [{ t: "space юникод\nline.txt" }] }, offset: "8", length: 10, base64: "ODk=" },
        { path: { segments: [{ t: "plain.txt" }] }, offset: "9007199254740993", length: 1, base64: "" },
      ],
    };
    await writeFile(fixture, JSON.stringify(expected));
    const dir = join(scratch, "package");
    await exec(process.execPath, [join(example, "scripts/build.mjs"), dir]);
    const cli = join(scratch, "commander-ext.mjs");
    await bundleModule(cliSource, cli);
    const conformance = () => exec(process.execPath, [cli, "conformance", dir, fixture], { timeout: 35_000 });
    await expect(conformance()).resolves.toEqual({ stdout: "Conformance passed: git-ro\n", stderr: "" });
    await writeFile(fixture, JSON.stringify({ ...expected, config: { repository, ref: "refs/heads/absent" } }));
    await expect(conformance()).rejects.toMatchObject({
      code: 1,
      stderr: "Conformance failed: provider.probe failed\nProvider stderr (last 4096 bytes):\n"
        + "Git could not resolve the configured ref to a commit tree. Check the repository path and ref.\n",
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 45_000);
