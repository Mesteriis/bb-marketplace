import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("сохраняет результаты, вызовы и эффекты раннера из abd688ff при выключенном запрете", () => {
  const script = fileURLToPath(new URL("./p3a-04i-probe.mjs", import.meta.url));
  const baseline = readFileSync(new URL("./p3a-04i.golden.json", import.meta.url), "utf8");
  expect(execFileSync(process.execPath, ["--experimental-transform-types", script], { encoding: "utf8" })).toBe(baseline);
});
