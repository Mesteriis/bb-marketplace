// Индекс миграций (владелец — P3A-04; интегратор при слиянии пакета добавляет одну строку: импорт файла и запись в список).
// Порядок записей = порядок выпуска и совпадает с migrations.lock; новые — только в конец, по возрастанию номера.
import { flattenMigrations, type MigrationDef } from "../migrate.ts";
import { INITIAL_MIGRATION } from "./0001-initial.ts";
import { NODE_KEYS_MIGRATION } from "./0101-node-keys.ts";
import { ADAPTER_CAPABILITY_MIGRATION } from "./0010-adapter-capability.ts";
import { AGENT_PROFILE_REVISION_MIGRATION } from "./0301-agent-profile-revision.ts";
import { TASK_ESTIMATE_MIGRATION } from "./0097-task-estimate.ts";
import { CONTEXT_BUNDLE_STORE_MIGRATION } from "./0402-context-bundle-store.ts";
import { TOOL_GRANT_STALE_MIGRATION } from "./0321-tool-grant-stale.ts";
import { OUTBOX_ORIGIN_MIGRATION } from "./0011-outbox-origin.ts";
import { EVENT_HASH_FORMAT_MIGRATION } from "./0012-event-hash-format.ts";
import { EXECUTOR_IDENTITY_MIGRATION } from "./0341-executor-identity.ts";
import { CHECK_EVIDENCE_MIGRATION } from "./0406-check-evidence.ts";
import { AGENT_ROLE_MIGRATION } from "./0325-agent-role.ts";
import { CHECK_RUN_BASIS_MIGRATION } from "./0407-check-run-basis.ts";
import { PIPELINE_MIGRATION } from "./0342-pipeline.ts";
import { PIPELINE_RESULT_HEAD_MIGRATION } from "./0343-pipeline-result-head.ts";
import { CHECK_COMMANDS_MIGRATION } from "./0408-check-commands.ts";
import { CHECK_RUN_COMMIT_MIGRATION } from "./0409-check-run-commit.ts";
import { PIPELINE_MAIN_THREAD_MIGRATION } from "./0344-pipeline-main-thread.ts";

import { PIPELINE_QUALITY_MIGRATION } from "./0345-pipeline-quality.ts";

import { REQUEST_DELETION_MIGRATION } from "./0410-request-deletion.ts";

import { PROJECT_MAP_MIGRATION } from "./0411-project-map.ts";
import { PROJECT_SCHEME_MIGRATION } from "./0413-project-scheme.ts";
import { CODE_GRAPH_MIGRATION } from "./0412-code-graph.ts";

import { CHECK_DIGEST_MIGRATION } from "./0414-check-digest.ts";

import { PROJECT_PASSPORT_MIGRATION } from "./0415-project-passport.ts";

import { REVIEW_FINDINGS_MIGRATION } from "./0416-review-findings.ts";
import { LIVE_MIGRATION } from "./0417-live.ts";
import { PROJECT_RULES_MIGRATION } from "./0418-project-rules.ts";

import { FINISH_STARTED_MIGRATION } from "./0419-finish-started.ts";

export const MIGRATION_DEFS: readonly MigrationDef[] = [INITIAL_MIGRATION, NODE_KEYS_MIGRATION, ADAPTER_CAPABILITY_MIGRATION, AGENT_PROFILE_REVISION_MIGRATION, TASK_ESTIMATE_MIGRATION, CONTEXT_BUNDLE_STORE_MIGRATION, TOOL_GRANT_STALE_MIGRATION, OUTBOX_ORIGIN_MIGRATION, EVENT_HASH_FORMAT_MIGRATION, EXECUTOR_IDENTITY_MIGRATION, CHECK_EVIDENCE_MIGRATION, AGENT_ROLE_MIGRATION, CHECK_RUN_BASIS_MIGRATION, PIPELINE_MIGRATION, CHECK_COMMANDS_MIGRATION, CHECK_RUN_COMMIT_MIGRATION, PIPELINE_RESULT_HEAD_MIGRATION, PIPELINE_MAIN_THREAD_MIGRATION, PIPELINE_QUALITY_MIGRATION, REQUEST_DELETION_MIGRATION, PROJECT_MAP_MIGRATION, CODE_GRAPH_MIGRATION, PROJECT_SCHEME_MIGRATION, CHECK_DIGEST_MIGRATION, PROJECT_PASSPORT_MIGRATION, REVIEW_FINDINGS_MIGRATION, LIVE_MIGRATION, PROJECT_RULES_MIGRATION, FINISH_STARTED_MIGRATION];

/** Плоский список операторов: индекс хоста = позиция. */
export const MIGRATIONS: readonly string[] = flattenMigrations(MIGRATION_DEFS);

/** Версия схемы, которую знает этот код. */
export const KNOWN_SCHEMA_VERSION: number = MIGRATION_DEFS.reduce((max, d) => Math.max(max, d.version), 0);
