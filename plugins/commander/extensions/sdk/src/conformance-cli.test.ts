import { execFile } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { bundleFixture, bundleModule } from "../tests/package.ts";

let dir: string;
beforeAll(async () => {
  dir = await bundleFixture();
  await bundleModule(fileURLToPath(new URL("./conformance-cli.ts", import.meta.url)), join(dir, "conformance-cli.mjs"));
});
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

const expected = {
  capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" },
  directories: [{ path: { segments: [] }, entries: [
    { name: { t: "one.txt" }, kind: "file", size: "6" },
    { name: { t: "two.txt" }, kind: "file", size: "6" },
  ] }],
  missing: { segments: [{ t: "missing" }] },
  reads: [{ path: { segments: [{ t: "one.txt" }] }, offset: "2", length: 3, base64: "Y2Rl" }],
};

async function run(tree: typeof expected & { config?: Record<string, unknown> }) {
  await writeFile(join(dir, "commander-conformance.json"), JSON.stringify(tree));
  return promisify(execFile)(process.execPath, [
    join(dir, "conformance-cli.mjs"), "conformance", dir,
  ], { timeout: 4000 });
}

it("checks the bundled provider's read-only contract over stdio", async () => {
  await expect(run(expected)).resolves.toMatchObject({ stdout: "Conformance passed: demo\n", stderr: "" });
});

it("reports a byte mismatch with a nonzero exit", async () => {
  await expect(run({ ...expected, reads: [
    { path: { segments: [{ t: "one.txt" }] }, offset: "2", length: 3, base64: "YWJj" },
  ] })).rejects.toMatchObject({ code: 1, stderr: "Conformance failed: read bytes differ\n" });
});


it.each([
  ["probe", "probe capabilities differ"],
  ["list", "listed entries differ"],
  ["stat", "stat entry differs"],
  ["missing", "missing entry has stat"],
  ["cursor", "list cursor did not advance"],
])("reports %s failure with only the last 4096 provider stderr bytes", async (fault, message) => {
  const error = await run({ ...expected, config: { fault } }).catch((reason: unknown) => reason);
  expect(error).toMatchObject({ code: 1 });
  const { stderr } = error as { stderr: string };
  const prefix = "Conformance failed: " + message + "\nProvider stderr (last 4096 bytes):\n";
  expect(stderr.startsWith(prefix)).toBe(true);
  const tail = stderr.slice(prefix.length);
  expect(Buffer.byteLength(tail)).toBe(4096);
  expect(tail).not.toContain("OLD-PREFIX");
  expect(tail.endsWith(" fixture fault " + fault + "\n")).toBe(true);
});
