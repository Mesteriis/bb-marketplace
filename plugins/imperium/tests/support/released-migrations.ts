// P3A-04g: закреплённый литерал выпущенных миграций (ADR-0002 §3: выпущенная миграция неизменна).
// Значения переписаны вручную из migrations.lock; из MIGRATIONS/MIGRATION_DEFS они не вычисляются.
// Правило: запись дописывается при ВЫПУСКЕ — вместе со строкой в migrations.lock, а не при добавлении миграции в индекс.
// При выпуске правятся ровно два файла: строка в migrations.lock и запись здесь; тестовые файлы не меняются
// (tests/migrations-lock.test.ts требует, чтобы замок и этот список совпадали). Пока миграция не выпущена (нет в замке), тесты четырёх файлов P3A-04g её не замечают (T325, п.2).
export interface ReleasedMigration {
  readonly file: string;
  readonly logical: string;
  readonly version: number;
  readonly statements: number;
  readonly fingerprint: string;
}

export const RELEASED_MIGRATIONS: readonly ReleasedMigration[] = [
  { file: "0001-initial.ts", logical: "0001", version: 1, statements: 85, fingerprint: "5a4eee91101c155d" },
  { file: "0101-node-keys.ts", logical: "0101", version: 2, statements: 3, fingerprint: "d3f863ae9c2dc7b3" },
  { file: "0010-adapter-capability.ts", logical: "0010", version: 3, statements: 2, fingerprint: "d3d6cb0a49064757" },
  { file: "0301-agent-profile-revision.ts", logical: "0301", version: 4, statements: 7, fingerprint: "4b8399691e0b44f4" },
  { file: "0097-task-estimate.ts", logical: "0097", version: 5, statements: 5, fingerprint: "6f6dd3015717580d" },
  { file: "0402-context-bundle-store.ts", logical: "0402", version: 6, statements: 2, fingerprint: "1d0ef820db3ba1ed" },
  { file: "0321-tool-grant-stale.ts", logical: "0321", version: 7, statements: 2, fingerprint: "b011267af0f5443a" },
  { file: "0011-outbox-origin.ts", logical: "0011", version: 8, statements: 2, fingerprint: "d1abde10778e4bab" },
  { file: "0012-event-hash-format.ts", logical: "0012", version: 9, statements: 2, fingerprint: "9dc95eec9e400bb6" },
  { file: "0341-executor-identity.ts", logical: "0341", version: 10, statements: 5, fingerprint: "65aca9f78dac5a1f" },
  { file: "0406-check-evidence.ts", logical: "0406", version: 11, statements: 13, fingerprint: "0992dd244ff8e917" },
  { file: "0325-agent-role.ts", logical: "0325", version: 12, statements: 3, fingerprint: "ac513c19308aa5a6" },
  { file: "0407-check-run-basis.ts", logical: "0407", version: 13, statements: 5, fingerprint: "028990c9d4debded" },
  { file: "0342-pipeline.ts", logical: "0342", version: 14, statements: 11, fingerprint: "8451fdf4708042d6" },
  { file: "0408-check-commands.ts", logical: "0408", version: 15, statements: 9, fingerprint: "242fd8515bff4783" },
  { file: "0409-check-run-commit.ts", logical: "0409", version: 16, statements: 2, fingerprint: "24439ada567a0329" },
  { file: "0343-pipeline-result-head.ts", logical: "0343", version: 17, statements: 3, fingerprint: "6ac342c0aa8cde44" },
  { file: "0344-pipeline-main-thread.ts", logical: "0344", version: 18, statements: 3, fingerprint: "ac354da0915f379b" },
  { file: "0345-pipeline-quality.ts", logical: "0345", version: 19, statements: 2, fingerprint: "b7d1c7965e0982c6" },
  { file: "0410-request-deletion.ts", logical: "0410", version: 20, statements: 21, fingerprint: "aef503079ae79a55" },
  { file: "0411-project-map.ts", logical: "0411", version: 21, statements: 2, fingerprint: "c11fa7a2757dfe70" },
  { file: "0412-code-graph.ts", logical: "0412", version: 22, statements: 12, fingerprint: "09660c15ad0b66e0" },
  { file: "0413-project-scheme.ts", logical: "0413", version: 23, statements: 3, fingerprint: "835fcf50a3d4ed7f" },
  { file: "0414-check-digest.ts", logical: "0414", version: 24, statements: 2, fingerprint: "54e5fd71d1067fdb" },
  { file: "0415-project-passport.ts", logical: "0415", version: 25, statements: 2, fingerprint: "ca0933eed474e4f2" },
  { file: "0416-review-findings.ts", logical: "0416", version: 26, statements: 6, fingerprint: "2b3098f7409d7a10" },
  { file: "0417-live.ts", logical: "0417", version: 27, statements: 5, fingerprint: "7a7a3b7272b49077" },
  { file: "0418-project-rules.ts", logical: "0418", version: 28, statements: 5, fingerprint: "16fbded4d495e17b" },
  { file: "0419-finish-started.ts", logical: "0419", version: 29, statements: 3, fingerprint: "7d8e5772734f69b4" },
];

/** Версия схемы после закреплённого списка (последняя запись). */
export const RELEASED_VERSION: number = (RELEASED_MIGRATIONS.at(-1) as ReleasedMigration).version;
/** Число операторов закреплённого списка. */
export const RELEASED_STATEMENTS: number = RELEASED_MIGRATIONS.reduce((n, p) => n + p.statements, 0);
