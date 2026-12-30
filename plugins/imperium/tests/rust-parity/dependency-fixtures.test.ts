// PR-02 (D55): паритет прежней TypeScript-функции и контракта C-DOM-1 (6992853e) на общих входах.
// Файл rust/fixtures/dependency-cases.json читает и Rust. Там, где контракт намеренно отличается от
// прежнего кода, в случае есть `legacy` (что возвращает прежний код) и `difference` (причина):
// такие случаи перечислены явно и не подгоняются ни под одну из сторон.
// Тест только читает файл; записи и внешних эффектов нет.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateDependencyEdge } from "../rust/legacy/dependencies-legacy.ts";

type Pair = readonly [string, string] | readonly [string, string, string];
type Expect =
  | { readonly decision: "allowed"; readonly already_exists?: boolean }
  | { readonly decision: "rejected"; readonly code: string; readonly path?: readonly string[] };
interface Case {
  readonly name: string;
  readonly existing: readonly Pair[];
  readonly edge: Pair;
  readonly expect: Expect;
  readonly legacy?: Expect;
  readonly difference?: string;
}

const file = join(dirname(fileURLToPath(import.meta.url)), "../../rust/fixtures/dependency-cases.json");
const doc = JSON.parse(readFileSync(file, "utf8")) as { version: string; cases: Case[] };

/** Прежняя функция не знает `kind`, `already_exists` и коды `invalid_id`/`limit_exceeded`/`unsupported_value`. */
function legacyOutcome(c: Case): Expect {
  const existing = c.existing.map(([task, dependsOn]) => ({ task, dependsOn }));
  const r = validateDependencyEdge(existing, { task: c.edge[0], dependsOn: c.edge[1] });
  return r.ok ? { decision: "allowed" } : { decision: "rejected", code: r.error.code, path: r.error.path ?? [] };
}

const sameDecision = (a: Expect): Expect => (a.decision === "allowed" ? { decision: "allowed" } : a);

describe("общие фикстуры графа зависимостей: прежняя TypeScript-функция", () => {
  it("версия и объём файла; каждое отличие снабжено причиной", () => {
    expect(doc.version).toBe("2");
    expect(doc.cases.length).toBeGreaterThanOrEqual(39);
    for (const c of doc.cases) expect(Boolean(c.legacy), c.name).toBe(Boolean(c.difference));
  });

  const same = doc.cases.filter((c) => !c.legacy);
  const differing = doc.cases.filter((c) => c.legacy);

  it.each(same.map((c) => [c.name, c] as const))("совпадает с контрактом: %s", (_name, c) => {
    expect(legacyOutcome(c)).toEqual(sameDecision(c.expect));
  });

  it.each(differing.map((c) => [c.name, c] as const))("намеренное отличие по контракту: %s", (_name, c) => {
    expect(legacyOutcome(c)).toEqual(c.legacy);
    expect(legacyOutcome(c)).not.toEqual(sameDecision(c.expect));
  });
});

describe("намеренные отличия по контракту, которые не помещаются в файл фикстур", () => {
  it("Q6: идентификатор длиннее 256 байт — по контракту invalid_id, прежний код принимает", () => {
    const long = "a".repeat(257);
    expect(validateDependencyEdge([], { task: long, dependsOn: "B" }).ok).toBe(true);
  });
  it("Q7: больше 200 000 рёбер — по контракту limit_exceeded, прежний код обрабатывает", () => {
    const edges = Array.from({ length: 200_001 }, (_, i) => ({ task: `t${i}`, dependsOn: `t${i + 1}` }));
    expect(validateDependencyEdge(edges, { task: "x", dependsOn: "t0" }).ok).toBe(true);
  });
  it("Q5: дубликаты в списке рёбер не меняют решения и в прежнем коде", () => {
    const e = { task: "A", dependsOn: "B" };
    expect(validateDependencyEdge([e, e], { task: "B", dependsOn: "A" })).toMatchObject({ ok: false, error: { path: ["A", "B", "A"] } });
  });
});
