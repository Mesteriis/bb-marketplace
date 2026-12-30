// Общие входные данные для тестов модуля quality (P7-05). Значения — литералы, не вычисляются проверяемым кодом.
export const validEvidenceInput = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "ev-1",
  task_id: "task-1",
  level: "verified_by_run",
  applicability: "current",
  applicability_reason: null,
  superseded_by: null,
  covers_paths: ["src/core/quality/"],
  env_fingerprint: "bb-1.2.3",
  requirement_ids: ["R16-02"],
  contract_rev_id: "contract-rev-7",
  source_commit: "abc1234",
  test_version: "test-v5",
  artifact_hash: null,
  node_id: "node-a",
  thread_node_id: "node-a",
  thread_id: "thread-9",
  profile_rev_ids: ["profile-rev-2"],
  effective_config_hash: "cfg-hash-1",
  environment: { bb_version: "1.2.3", sdk_version: "0.6.255", host_version: "host-4" },
  command: "npx vitest run src/core/quality",
  started_at: 1000,
  finished_at: 2000,
  result: "pass",
  log_ref: "artifact://logs/run-1.txt",
  executor: "qa-agent",
  limits: "только модульные проверки ядра",
  simulated: false,
  ...over,
});

/** Подтверждённая ревьюером запись: состояние согласовано с решением (кто, когда, по какому доказательству). */
export const reaffirmedEvidenceInput = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  validEvidenceInput({
    applicability: "reaffirmed",
    applicability_reason: "правка комментария не меняет проверенное свойство",
    reaffirmation: {
      by: "reviewer-1", at: 3000, reason: "правка комментария не меняет проверенное свойство", at_commit: "def5678",
      evidence_id: "ev-1", contract_rev_id: "contract-rev-7", env_fingerprint: "bb-1.2.3", test_version: "test-v5",
    },
    ...over,
  });
