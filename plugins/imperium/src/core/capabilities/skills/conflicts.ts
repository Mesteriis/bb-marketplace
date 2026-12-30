// Конфликты набора навыков (schema.md §3, строка 2 таблицы P6A-03): конфликт отклоняет публикацию и называет обе стороны.
// Скрытого выбора одной из сторон нет.
import { canonicalJson } from "../../storage/hash-chain.ts";
import type { SkillBinding } from "./binding.ts";

export interface ConflictSide {
  readonly binding_id: string;
  readonly name: string;
  readonly tree_hash: string;
  readonly description: string;
}

export interface SkillConflict {
  /** `declared` — `conflicts_with`; `same_name` — одно имя с разным содержимым; `same_binding` — два описания привязки. */
  readonly reason: "declared" | "same_name" | "same_binding";
  readonly sides: readonly [ConflictSide, ConflictSide];
}

const side = ({ id, name, tree_hash, description }: SkillBinding): ConflictSide => ({ binding_id: id, name, tree_hash, description });

/** Описание без различий в порядке ключей и отсутствующих значениях. */
const described = (binding: SkillBinding): string => canonicalJson(JSON.parse(JSON.stringify(binding)));

function clash(a: SkillBinding, b: SkillBinding): SkillConflict["reason"] | undefined {
  if (a.id === b.id) return described(a) === described(b) ? undefined : "same_binding";
  if (a.conflicts_with.includes(b.id) || b.conflicts_with.includes(a.id)) return "declared";
  return a.name === b.name && a.tree_hash !== b.tree_hash ? "same_name" : undefined;
}

/** Первый конфликт в порядке переданного (уже упорядоченного) списка. */
export function findConflict(bindings: readonly SkillBinding[]): SkillConflict | undefined {
  for (const [i, a] of bindings.entries()) {
    for (const b of bindings.slice(i + 1)) {
      const reason = clash(a, b);
      if (reason) return { reason, sides: [side(a), side(b)] };
    }
  }
  return undefined;
}
