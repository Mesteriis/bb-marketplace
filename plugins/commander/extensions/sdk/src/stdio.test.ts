import { spawn } from "node:child_process";
import { Writable } from "node:stream";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { bundleFixture } from "../tests/package.ts";

let dir: string;
beforeAll(async () => { dir = await bundleFixture(); });
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

function launch(withProtocol: boolean, input?: Buffer) {
  const child = spawn(process.execPath, [join(dir, "fixture.mjs"), "--live-test-timer"], {
    stdio: withProtocol ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let stderr = "";
    const chunks: Buffer[] = [];
    child.stdout?.resume();
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.stdio[3]?.on("data", (chunk: Buffer) => { chunks.push(chunk); });
    child.stdin?.on("error", () => {});
    const timeout = setTimeout(() => child.kill("SIGKILL"), 2000);
    child.once("error", reject);
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal, stderr, frames: Buffer.concat(chunks).subarray(5).toString() });
    });
    if (input) (child.stdin as Writable).write(input);
  });
}

it("exits with a diagnostic when fd 3 is unavailable", async () => {
  await expect(launch(false)).resolves.toEqual({
    code: 1, signal: null, stderr: "Extension protocol requires writable fd 3\n", frames: "",
  });
});

it("exits immediately on malformed stdin while the implementation has a live timer", async () => {
  await expect(launch(true, Buffer.from([0, 0, 0, 0]))).resolves.toEqual({
    code: 1, signal: null, stderr: "Extension stdio protocol failed: Empty frame\n", frames: "",
  });
});

it("flushes its hello before exiting on an incompatible host API", async () => {
  const hello = Buffer.from('{"type":"hello","api":"2","kinds":[]}');
  await expect(launch(true, Buffer.concat([Buffer.from([38, 0, 0, 0, 1]), hello]))).resolves.toEqual({
    code: 1, signal: null, stderr: "Extension stdio protocol failed: Incompatible host API\n",
    frames: '{"type":"hello","api":"1","kinds":["viewer","provider"]}',
  });
});
