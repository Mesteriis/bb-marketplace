import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createCheckCommandHandlers } from "../src/adapters/bb/check-commands-host.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "imperium 'checker'-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const handlers = createCheckCommandHandlers();
const source = "console.log(JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, process.env.IMPERIUM_CHECK_DATA_DIR, process.argv.slice(2)]));";
const sha256 = createHash("sha256").update(source).digest("hex");
const context = () => ({ experimental_paths: { dataDir: dir }, signal: new AbortController().signal });

it("выдаёт на машине назначения обёртку с её Node и не полагается на PATH проекта", async () => {
  const [first, second] = await Promise.all([
    handlers.installChecker({ text: source, sha256 }, context()),
    handlers.installChecker({ text: source, sha256 }, context()),
  ]);
  expect(first?.command).toContain(sha256);
  expect(second).toEqual(first);
  const stdout = execFileSync("/bin/sh", ["-c", first!.command! + " 'a b' 'x'"], { env: { PATH: "/машина-без-node" } });
  expect(JSON.parse(stdout.toString())).toEqual(["1", dir, ["a b", "x"]]);
  const files = readdirSync(join(dir, "check-tools"));
  expect(files).toHaveLength(2);
  expect(files.map(name => statSync(join(dir, "check-tools", name)).mode & 0o777).sort()).toEqual([0o600, 0o700]);
  expect(files.map(name => readFileSync(join(dir, "check-tools", name), "utf8"))).toContain(source);
});

it("отказывает при неверном отпечатке и не создаёт файлы", async () => {
  expect(await handlers.installChecker({ text: source, sha256: "0".repeat(64) }, context())).toEqual({ command: null });
  expect(readdirSync(dir)).toEqual([]);
});
