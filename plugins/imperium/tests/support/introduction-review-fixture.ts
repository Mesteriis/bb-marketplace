import type { Finding } from "../../src/core/domain/introduction-review.ts";

export function finding(id: string): Finding & { part: string } {
  return {
    id, part: "a", title: "Заголовок " + id, problem: "Гипотеза автора", effect: "Эффект", path: "README.md", line: 2,
    severity: "medium", kind: "bug", evidence: "Рассуждение автора", fix: "Исправить", blocksWish: null,
  };
}
