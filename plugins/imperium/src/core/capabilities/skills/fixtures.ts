// Входные данные тестов навыков: проверенная привязка и записи каталога.
export const HASH_A = "a".repeat(64);
export const HASH_B = "b".repeat(64);

/** Привязка с полями schema.md §3; `id` — binding_id, `source.registration_id` — запись каталога. */
export function binding(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `навык-${id}`,
    description: "Порядок отладки",
    source: { kind: "bb_user", registration_id: `reg-${id}` },
    tree_hash: HASH_A,
    version: "1",
    mode: "on_request",
    delivery: "snapshot_inline",
    providers_supported: ["anthropic"],
    scope: { projects: "all" },
    depends_on: [],
    conflicts_with: [],
    allowed_tools: ["result.report"],
    aux_files: [],
    ...over,
  };
}

export const record = (id: string, tree_hash = HASH_A) => ({
  tree_hash,
  sources: [{ id: `reg-${id}`, name: `навык-${id}` }],
  files: [{ path: "SKILL.md", kind: "reference" as const }],
});
