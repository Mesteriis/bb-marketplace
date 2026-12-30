import { fail, ok, type Result } from "../../../src/core/domain/errors.ts";

/** `task` зависит от `dependsOn`. */
export interface DependencyEdge {
  readonly task: string;
  readonly dependsOn: string;
}

/**
 * Проверяет новое ребро до записи (SQL от циклов не защищает, data-schema.md §2).
 * Цикл возвращается путём от `dependsOn` обратно к нему: A→B→C и новое C→A дают [A,B,C,A].
 * Обход итеративный (явный стек), поэтому длинные цепочки не переполняют стек вызовов.
 */
export function validateDependencyEdge(existing: readonly DependencyEdge[], edge: DependencyEdge): Result<DependencyEdge> {
  if (edge.task === edge.dependsOn) {
    return fail("dependency_cycle", `Задача «${edge.task}» не может зависеть от себя.`, [edge.task, edge.task]);
  }
  const next = new Map<string, string[]>();
  for (const e of existing) {
    const list = next.get(e.task);
    if (list) list.push(e.dependsOn);
    else next.set(e.task, [e.dependsOn]);
  }
  const seen = new Set<string>([edge.dependsOn]);
  const path: string[] = [edge.dependsOn];
  const cursor: number[] = [0];
  while (path.length > 0) {
    const node = path[path.length - 1] as string;
    const idx = cursor[cursor.length - 1] as number;
    const children = next.get(node) ?? [];
    if (idx >= children.length) {
      path.pop();
      cursor.pop();
      continue;
    }
    cursor[cursor.length - 1] = idx + 1;
    const child = children[idx] as string;
    if (child === edge.task) {
      const cycle = [...path, child, edge.dependsOn];
      return fail("dependency_cycle", `Зависимость образует цикл: ${cycle.join(" → ")}.`, cycle);
    }
    if (!seen.has(child)) {
      seen.add(child);
      path.push(child);
      cursor.push(0);
    }
  }
  return ok(edge);
}
