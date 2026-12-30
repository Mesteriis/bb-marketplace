// T401: независимый набор приёмки QA на действующей TypeScript-реализации (без записи и внешних эффектов).
// Те же файлы читает Rust: rust/crates/imperium-core/tests/acceptance_t401.rs.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateDependencyEdge, type DependencyEdge } from "../rust/legacy/dependencies-legacy.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../rust/fixtures");
const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
type Pair = [string, string];
const toEdges = (ps: Pair[]): DependencyEdge[] => ps.map(([task, dependsOn]) => ({ task, dependsOn }));

function assertSimpleClosed(existing: readonly DependencyEdge[], edge: DependencyEdge, path: readonly string[], what: string): void {
  if (edge.task === edge.dependsOn) {
    expect(path, what).toEqual([edge.task, edge.task]);
    return;
  }
  expect(path[0], `${what}: замкнут`).toBe(path[path.length - 1]);
  const inner = path.slice(0, -1);
  expect(new Set(inner).size, `${what}: вершины различны`).toBe(inner.length);
  const steps = path.slice(0, -1).map((v, i) => [v, path[i + 1] as string] as const);
  expect(steps[steps.length - 1], `${what}: замыкает добавляемое`).toEqual([edge.task, edge.dependsOn]);
  const have = new Set(existing.map((e) => `${e.task}\u0000${e.dependsOn}`));
  for (const [a, b] of steps.slice(0, -1)) expect(have.has(`${a}\u0000${b}`), `${what}: ${a}→${b}`).toBe(true);
}

const acceptance = read("graph-acceptance.json");

describe("набор приёмки T401 (TypeScript)", () => {
  it("38 ручных сценариев", () => {
    expect(acceptance.cases).toHaveLength(38);
    for (const c of acceptance.cases) {
      const existing = toEdges(c.existing);
      const edge = { task: c.edge[0], dependsOn: c.edge[1] };
      const r = validateDependencyEdge(existing, edge);
      if (c.expect.decision === "ok") {
        expect(r.ok, c.id).toBe(true);
        continue;
      }
      expect(r.ok, c.id).toBe(false);
      if (r.ok) continue;
      expect(r.error.code, c.id).toBe("dependency_cycle");
      const path = r.error.path as string[];
      if (c.expect.path) expect(path, c.id).toEqual(c.expect.path);
      if (c.expect.validPaths) expect(c.expect.validPaths, c.id).toContainEqual(path);
      assertSimpleClosed(existing, edge, path, c.id);
    }
  });

  it("7 цепочек по 50 000 рёбер", () => {
    expect(acceptance.generated).toHaveLength(7);
    for (const g of acceptance.generated) {
      const { prefix, n, order, seed } = g.generator;
      const idx = Array.from({ length: n }, (_, i) => i);
      if (order === "reverse") idx.reverse();
      if (order === "shuffled") {
        let s = (BigInt(seed) * 0x9e3779b97f4a7c15n) | 1n;
        const next = () => {
          s ^= s >> 12n;
          s ^= (s << 25n) & 0xffffffffffffffffn;
          s ^= s >> 27n;
          return Number(((s * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn) % 1000003n);
        };
        for (let i = idx.length - 1; i > 0; i--) {
          const j = next() % (i + 1);
          [idx[i], idx[j]] = [idx[j] as number, idx[i] as number];
        }
      }
      const existing = idx.map((i) => ({ task: `${prefix}${i}`, dependsOn: `${prefix}${i + 1}` }));
      const edge = { task: `${prefix}${g.edge.task}`, dependsOn: `${prefix}${g.edge.dependsOn}` };
      const r = validateDependencyEdge(existing, edge);
      if (g.expect.decision === "ok") {
        expect(r.ok, g.id).toBe(true);
      } else {
        expect(r.ok, g.id).toBe(false);
        if (!r.ok) {
          expect(r.error.path?.length, g.id).toBe(g.expect.pathLength);
          assertSimpleClosed(existing, edge, r.error.path as string[], g.id);
        }
      }
    }
  });

  it("65 536 строк малых графов совпадают с эталоном", () => {
    const small = read("small-graphs.json");
    const index = small.edgeIndex as Pair[];
    let total = 0;
    for (const part of ["acyclicExisting", "cyclicExisting"] as const) {
      expect(small[part].rows).toHaveLength(small[part].count);
      for (const [mask, newIdx, verdict] of small[part].rows as number[][]) {
        const existing = toEdges(index.filter((_, b) => b < 12 && ((mask as number) >> b) & 1));
        const [task, dependsOn] = index[newIdx as number] as Pair;
        const edge = { task, dependsOn };
        const r = validateDependencyEdge(existing, edge);
        if (r.ok !== (verdict === 0)) throw new Error(`${part}: маска ${mask}, ребро ${newIdx}: эталон ${verdict}, получено ${r.ok}`);
        if (!r.ok) assertSimpleClosed(existing, edge, r.error.path as string[], `${part} ${mask}/${newIdx}`);
        total++;
      }
    }
    expect(total).toBe(65_536);
  });
});
