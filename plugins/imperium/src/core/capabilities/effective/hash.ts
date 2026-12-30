// `config_hash = sha256(canonical_json(requested ∪ stable(applied)))` (ADR-0010 §1). Порядок ключей убирает
// каноническая запись, порядок поступления списков — сборка; изменчивое (расход, фон, самоотчёт) в хэш не входит.
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import type { AppliedConfig, RequestedConfig } from "./ports.ts";

export function configHash(requested: RequestedConfig, applied: AppliedConfig): string {
  const { thread, visible_skills, imperium_contributions } = applied;
  return sha256Hex(canonicalJson({ requested, applied: { thread, visible_skills, imperium_contributions } }));
}
