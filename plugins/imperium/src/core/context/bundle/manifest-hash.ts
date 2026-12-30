// Хэш манифеста пакета контекста (P7-01, C-ART-1): зависит от всех полей пункта, не зависит от порядка входа.
import { sha256Hex } from "../../storage/hash-chain.ts";
import type { BundleItem } from "./build.ts";

const byId = (a: BundleItem, b: BundleItem): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Каноническая форма: массив строк по возрастанию id; поля в фиксированном порядке; отсутствующие — null.
export function computeManifestHash(items: readonly BundleItem[]): string {
  const rows = [...items].sort(byId).map((i) => [
    i.id,
    i.kind,
    i.category,
    i.scope,
    i.author,
    i.access,
    i.sourceUri ?? null,
    i.version ?? null,
    i.commit ?? null,
    i.hash ?? null,
    i.revision ?? null,
    i.knowledgeStatus ?? null,
    i.summarizes ?? null,
    i.sizeBytes,
    i.included,
  ]);
  return sha256Hex(JSON.stringify(rows));
}
