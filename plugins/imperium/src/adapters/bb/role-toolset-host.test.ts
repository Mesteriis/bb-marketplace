import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { knownClaude, roleToolsetHandlers } from "./role-toolset-host.ts";

it.each([
  ["2.1.357", false],
  ["2.1.358", true],
  ["2.1.359", true],
  ["2.2.0", true],
  ["3.0.0", true],
  ["2.0.999", false],
  ["1.9.999", false],
  ["latest", false],
])("версия Claude %s годится для набора роли: %s", (version, fits) => {
  expect(knownClaude(version)).toBe(fits);
});

it("прогрев и следующий вызов разделяют один снимок установленного Claude", async () => {
  const home = await mkdtemp(join(tmpdir(), "imperium-warm-test-"));
  vi.stubEnv("HOME", home);
  try {
    const bin = join(home, ".local/bin");
    const calls = join(home, "calls");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "claude"), [
      "#!/bin/sh",
      `printf 'probe\\n' >> '${calls}'`,
      `printf '%s\\n' '{"type":"system","subtype":"init","claude_code_version":"2.1.358","tools":[],"mcp_servers":[]}'`,
    ].join("\n"), { mode: 0o700 });
    const context = { signal: new AbortController().signal };
    expect(await Promise.all([
      roleToolsetHandlers.warmClaudeProbe({}, context), roleToolsetHandlers.warmClaudeProbe({}, context),
    ])).toEqual([{ warmed: true }, { warmed: true }]);
    expect(await roleToolsetHandlers.warmClaudeProbe({}, context)).toEqual({ warmed: true });
    expect(await readFile(calls, "utf8")).toBe("probe\n");
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});

it("отмена прогрева убивает общую пробу Claude", async () => {
  const home = await mkdtemp(join(tmpdir(), "imperium-warm-stop-"));
  vi.stubEnv("HOME", home);
  const stop = new AbortController();
  try {
    const bin = join(home, ".local/bin");
    const trace = join(home, "trace");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "claude"), [
      "#!/bin/sh",
      `printf 'started\\n' > '${trace}'`,
      "/bin/sleep 1",
      `printf 'finished\\n' >> '${trace}'`,
    ].join("\n"), { mode: 0o700 });
    const probing = roleToolsetHandlers.warmClaudeProbe({}, { signal: stop.signal });
    const aborted = expect(probing).rejects.toThrow();
    await vi.waitFor(async () => expect(await readFile(trace, "utf8")).toBe("started\n"));
    stop.abort();
    await aborted;
    await delay(1100);
    expect(await readFile(trace, "utf8")).toBe("started\n");
  } finally {
    stop.abort();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
