// P3D-02 проверка (6): единый путь запуска — в src/core/orchestration/dispatch нет ветки «если standalone» (локальный запуск
// идёт тем же путём, что удалённый; ADR-0005 §1). Лежит в tests/: в src/core тесты не импортируют node:fs (tests/architecture.test.ts).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../src/core/orchestration/dispatch");
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const BRANCH = /standalone|single[-_ ]?node|isLocal|\blocalOnly\b/i;

describe("единый путь запуска", () => {
  it("в исходниках dispatch нет ветвления по standalone/одному узлу", () => {
    const files = readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"));
    expect(files.sort()).toEqual(["assignment-brief.ts", "attempt-progress.ts", "card-launch.ts", "card-retry-gate.ts", "current-work.ts", "duplicate-guard.ts", "inbox-close.ts", "launch-config.ts", "launch-records.ts", "launch.ts", "message-correlation.ts", "meta-marks.ts", "open-rounds.ts", "payload-hash.ts", "profile-trial.ts", "read-failures.ts", "reconcile-driver.ts", "reconcile-policy.ts", "reconcile.ts", "registry.ts", "role-observation.ts", "seat-reads.ts", "spawn-flow.ts", "start-reads.ts", "thread-presence.ts"]);
    for (const f of files) expect(BRANCH.test(stripComments(readFileSync(join(dir, f), "utf8"))), f).toBe(false);
  });

  it("фикстуры ветвления ловятся, комментарии нет", () => {
    expect(BRANCH.test(stripComments("if (mode === 'standalone') return direct(req);"))).toBe(true);
    expect(BRANCH.test(stripComments("const x = isLocal ? a : b;"))).toBe(true);
    expect(BRANCH.test(stripComments("// standalone = федерация из одного узла\nexport const x = 1;"))).toBe(false);
  });

  it("инвариант кода: состояние bound пишет только registry.ts (bindInTx, пара thread_id в том же UPDATE)", () => {
    const WRITES_BOUND = /state\s*=\s*'bound'|state:\s*["']bound["']/;
    const files = readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"));
    const writers = files.filter((f) => WRITES_BOUND.test(stripComments(readFileSync(join(dir, f), "utf8"))));
    // `state IN ('spawning', 'unknown')` и `state = 'bound'` в WHERE-условиях чтения не считаются: писатель — только UPDATE … SET state = 'bound'
    expect(files.filter((f) => /SET\s+state\s*=\s*'bound'|set:\s*\{[^}]*state:\s*["']bound["']/.test(stripComments(readFileSync(join(dir, f), "utf8"))))).toEqual(["registry.ts"]);
    expect(writers).toContain("registry.ts");
    const registry = stripComments(readFileSync(join(dir, "registry.ts"), "utf8"));
    expect(registry).toMatch(/SET state = 'bound', thread_node_id = \?, thread_id = \?/);
  });
});
