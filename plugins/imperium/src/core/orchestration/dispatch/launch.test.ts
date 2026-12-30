import type { SqlReader } from "../../storage/sql-port.ts";
// P3D-10: условия допуска пуска и запись в переданной транзакции. Ожидания — литералы таблицы карточки; база и миграции
// настоящие, настройки пуска, наблюдения host и локальный допуск — значения теста.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { journal, seedAssignedTask, seedLaunchWorld, seedRevision } from "../../../../tests/support/launch-world.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { createSanitizer, size as utf8Size } from "../../context/sanitizer.ts";
import type { LaunchObservations } from "../../ports/launch.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { launchAttempt, launchRefusal, type LaunchDeps, type LaunchOutcome, type LaunchSettings } from "./launch.ts";

let st: TestStorage;
let uow: UnitOfWork;
let ids: number;

const SEEN: LaunchObservations = {
  hostId: "h1", providerId: "claude-code", modelId: "claude-sonnet-5-5", models: ["claude-sonnet-5-5"], executablePresent: true, catalog: [],
};
const SETTINGS: LaunchSettings = {
  concurrentAttempts: () => 1, concurrentReviews: () => 1, permissionMode: () => "accept-edits", allowedProjects: () => ["bbp1"], attestedProviders: () => ["claude-code"],
};
const DEPS: LaunchDeps = {
  settings: SETTINGS, nodeAdmitted: () => true, environmentRecorded: () => true, observations: () => SEEN, journal: () => "ok", readOnly: () => false, reconciled: () => true, pinExecutor: () => undefined,
  rights: () => [{ action: "result.report", allowed: true }, { action: "task.update", allowed: true }],
};

const run = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
  return done.value;
};
const exec = (sql: string, params: readonly (string | number | null)[] = []) => run((tx) => void tx.run(sql, params));
const one = <T = unknown>(sql: string, params: readonly (string | number)[] = []) => st.port.get<T & object>(sql, params) as T | undefined;
/** Чтение допуска (T1529): обычный читатель вне единицы записи. */
const refusal = (deps: Partial<LaunchDeps> = {}, task = "t1") => launchRefusal({ tx: st.port, nodeId: "n1" }, task, { ...DEPS, ...deps })?.code ?? null;
const changes = () => one<{ n: number }>("SELECT total_changes() AS n")!.n;
/** Строка 17 и preflight: их чтение не проверяет и не обещает. */
const UNPROMISED = ["launch_not_prepared", "preflight_unverified", "model_unavailable", "bundle_unavailable", "brief_too_large"];
/** Каждый пуск этого файла сверяется с чтением на тех же данных: тот же код отказа, и чтение не изменило ни строки. */
const launch = (deps: Partial<LaunchDeps> = {}, task = "t1"): LaunchOutcome => {
  const before = changes();
  const read = refusal(deps, task);
  expect(changes()).toBe(before);
  const outcome = run((tx) => launchAttempt(
    { tx, nodeId: "n1", now: 10_000, newId: () => `id-${++ids}` }, { taskId: task, correlationId: "corr-launch", actor: { kind: "user", id: "owner" } }, { ...DEPS, ...deps },
  ));
  expect(read).toBe(outcome.ok || UNPROMISED.includes(outcome.code) ? null : outcome.code);
  return outcome;
};
const count = (table: string) => one<{ n: number }>(`SELECT count(*) n FROM ${table}`)!.n;
const WRITTEN = ["execution_attempt", "remote_dispatch", "outbox", "effective_agent_config", "context_bundle"] as const;
const nothingWritten = (attempts = 0) => expect(WRITTEN.map(count)).toEqual([attempts, 0, 0, 0, 0]);
const attempt = (no: number, state: string) => exec(
  "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 't1', 'as1', ?, 'n1', 'h1', 3, ?, ?, 1, 1, 'seed')",
  [`at-${no}`, no, no, state],
);
const current = (id: string) => exec("UPDATE task SET current_attempt_id = ? WHERE id = 't1'", [id]);
const dispatchRow = (attemptId: string, state: string) => exec(
  "INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, created_at, updated_at, created_by) VALUES (?, 'u1', 'as1', ?, 3, 3, 1, 'c', 'h', 'executor', ?, 1, 1, 'seed')",
  [`d-${attemptId}`, attemptId, state],
);

beforeEach(() => {
  st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  uow = createUnitOfWork(st.port, () => null);
  ids = 0;
  run(seedLaunchWorld);
});
afterEach(() => st.close());

describe("первый пуск: записи одной транзакцией", () => {
  it("попытка dispatching, запись запуска spawning, намерение, снимок, пакет; назначение accepted, задача work", () => {
    const result = launch();
    expect(result).toMatchObject({ ok: true, taskRev: 7, attemptNo: 1 });
    expect(one("SELECT attempt_no, execution_state, fence_attempt, fence_epoch, node_id, host_id, effective_config_id IS NOT NULL AS snapshot FROM execution_attempt"))
      .toEqual({ attempt_no: 1, execution_state: "dispatching", fence_attempt: 1, fence_epoch: 3, node_id: "n1", host_id: "h1", snapshot: 1 });
    expect(one("SELECT state, side, cluster_id, epoch FROM remote_dispatch")).toEqual({ state: "spawning", side: "executor", cluster_id: "u1", epoch: 3 });
    expect(st.port.all("SELECT kind, state FROM outbox")).toEqual([{ kind: "thread.spawn", state: "pending" }]);
    expect(one("SELECT state, context_bundle_id IS NOT NULL AS bundle FROM assignment")).toEqual({ state: "accepted", bundle: 1 });
    expect(one("SELECT phase, rev, current_attempt_id = (SELECT id FROM execution_attempt) AS current FROM task")).toEqual({ phase: "work", rev: 7, current: 1 });
    expect(["dispatch.registered", "dispatch.spawning", "effective_config.recorded", "context_bundle.created"]
      .map((action) => one<{ n: number }>("SELECT count(*) n FROM event WHERE action = ?", [action])!.n)).toEqual([1, 1, 1, 1]);
  });

  it.each([
    ['["codex"]', true, null], ['["claude-code"]', false, "executor_not_attested"], ["[]", false, "executor_not_attested"],
  ] as const)("Codex запускается только по сохранённому допуску %s", (saved, ok, reason) => {
    run((tx) => seedRevision(tx, { id: "pr-codex", set: { "model.provider_id": "codex", "model.model_id": "c1" } }));
    exec("UPDATE assignment SET profile_revision_id = 'pr-codex' WHERE id = 'as1'");
    exec("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', ?, 1, 1, 'seed')", [saved]);
    const deps = { settings: { ...SETTINGS, attestedProviders: (reader: SqlReader) => JSON.parse(
      reader.get<{ value: string }>("SELECT value FROM meta WHERE key = 'launch.attested_providers'")!.value,
    ) as string[] },
      observations: () => ({ ...SEEN, providerId: "codex", modelId: "c1", models: ["c1"] }) };
    expect(refusal(deps)).toBe(reason);
    expect(launch(deps).ok).toBe(ok);
    if (ok) {
      expect(JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM outbox")!.payload_json))
        .toMatchObject({ providerId: "codex", model: "c1" });
    } else nothingWritten();
  });

  it.each(["acp-codex-acp", "pi"])("неподтверждаемый канал %s остаётся закрыт и при негодном источнике списка", (provider) => {
    run((tx) => seedRevision(tx, { id: "pr-other", set: { "model.provider_id": provider } }));
    exec("UPDATE assignment SET profile_revision_id = 'pr-other' WHERE id = 'as1'");
    expect(refusal({ settings: { ...SETTINGS, attestedProviders: () => [provider] } })).toBe("executor_not_attested");
  });

  it("запрос: проект из привязки, host назначения, режим настройки, метаданные — идентификаторы этой же транзакции", () => {
    expect(launch().ok).toBe(true);
    const request = JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM outbox")!.payload_json) as Record<string, unknown>;
    const row = one<{ dispatch_id: string; attempt_id: string; payload_hash: string }>("SELECT dispatch_id, attempt_id, payload_hash FROM remote_dispatch")!;
    expect(request).toMatchObject({
      projectId: "bbp1", providerId: "claude-code", model: "claude-sonnet-5-5", permissionMode: "accept-edits", title: "Починить выгрузку",
      environment: { type: "host", hostId: "h1", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
      metadata: { clusterId: "u1", dispatchId: row.dispatch_id, assignmentId: "as1", attemptId: row.attempt_id, epoch: 3, fence: 1, payloadHash: row.payload_hash },
    });
    expect(Object.keys(request).filter((key) => /parent|lifecycle|reasoning/i.test(key))).toEqual([]);
    expect(request.prompt).toContain("- R-1: Выгрузка не теряет строк");
    expect(request.prompt).toContain("- Все тесты зелёные");
  });

  it("К5: стадия задаёт режим разрешений, ветку рабочей копии и разделы поручения", () => {
    const asked: unknown[] = [];
    expect(launch({ stage: (_reader, input) => {
      asked.push(input);
      return { permissionMode: "full", branch: "imperium/todo", materials: ["docs/plan.json"] };
    } }).ok).toBe(true);
    expect(asked).toEqual([{ taskId: "t1", assignmentId: "as1", projectId: "p1", bindingId: "b1", hostId: "h1" }]);
    const request = JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM outbox")!.payload_json) as Record<string, unknown>;
    expect(request).toMatchObject({ permissionMode: "full", environment: { workspace: { baseBranch: { kind: "named", name: "imperium/todo" } } } });
    expect(request.prompt).toContain("## Материалы заявки");
  });

  it("К5: `{run}` в путях стадии — идентификатор заявки", () => {
    expect(launch({ stage: () => ({ output: "docs/imperium/{run}/design.md", materials: ["docs/imperium/{run}/requirements.md", "docs/{run}/{run}.json"] }) }).ok).toBe(true);
    const { prompt } = JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM outbox")!.payload_json) as { prompt: string };
    expect(prompt).toContain("Файл стадии: `docs/imperium/c1/design.md`");
    expect(prompt).toContain("- `docs/imperium/c1/requirements.md`\n- `docs/c1/c1.json`");
    expect(prompt).not.toContain("{run}");
  });

  it("T1526: поручение называет путь и вид проверки каждого критерия действующей версии; значение и отпечаток — никогда", () => {
    exec("INSERT INTO criterion (id, task_id, text, mandatory, version, created_at, updated_at, created_by) VALUES ('cr2', 't1', 'Схема не изменилась', 1, 2, 2, 2, 'seed')");
    const expectation = (criterion: string, version: number, path: string, kind: string, value: string) =>
      exec(`INSERT INTO criterion_check (criterion_id, criterion_version, path, expect_kind, expect_value, created_at, updated_at, created_by) VALUES ('${criterion}', ${version}, '${path}', '${kind}', '${value}', 1, 1, 'seed')`);
    expectation("cr-t1", 1, "REPORT.md", "contains", "значение-которого-нет-в-поручении");
    expectation("cr2", 1, "docs/old.sql", "contains", "прежнее-значение");
    expectation("cr2", 2, "docs/schema.sql", "sha256", "ab".repeat(32));
    expect(launch().ok).toBe(true);
    const { prompt } = JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM outbox")!.payload_json) as { prompt: string };
    expect(prompt).toContain("- Все тесты зелёные\n  Проверка: `REPORT.md` — содержит заданный текст.");
    expect(prompt).toContain("- Схема не изменилась\n  Проверка: `docs/schema.sql` — совпадает отпечаток.");
    expect(["значение-которого-нет-в-поручении", "ab".repeat(32), "docs/old.sql"].filter((text) => prompt.includes(text))).toEqual([]);
  });

  it("пуск карточки фиксирует её пакет и круг до создания треда", () => {
    expect(utf8Size("ёж")).toBe(4);
    exec("INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, round, created_at, updated_at, created_by) VALUES ('t1','c1','dev','work',3,1,1,'seed')");
    expect(launch().ok).toBe(true);
    expect(one(`SELECT attempt_id, bundle_id, items_inline, items_by_ref, bytes_inline,
      json_extract(usage_json, '$.round') AS round, json_extract(usage_json, '$.promptBytes') AS prompt_bytes,
      json_extract(usage_json, '$.snapshot') AS snapshot FROM context_measure`))
      .toEqual({ attempt_id: "id-1", bundle_id: "id-2", items_inline: 2, items_by_ref: 0, bytes_inline: 77, round: 3, prompt_bytes: 1132, snapshot: null });
    expect(one("SELECT length(CAST(json_extract(payload_json, '$.prompt') AS BLOB)) AS bytes FROM outbox")).toEqual({ bytes: 1132 });
  });

  it("размер элементов пакета поручения — байты UTF-8 их текста", () => {
    expect(launch().ok).toBe(true);
    expect(st.port.all("SELECT kind, size_bytes FROM context_bundle_entry ORDER BY kind")).toEqual([{ kind: "contract", size_bytes: 32 }, { kind: "requirement", size_bytes: 45 }]);
  });

  // P6A-12, проверка (16): прежнее правило D882 — все действия ревизии сняты причиной `profile_layers_unavailable`; новое —
  // снимок несёт решения слоёв по действиям ревизии.
  it("снимок несёт права: разрешённые действия и снятые с причиной — решения порта прав", () => {
    const asked: unknown[] = [];
    expect(launch({ rights: (_reader, input) => {
      asked.push(input);
      return [{ action: "result.report", allowed: true }, { action: "task.update", allowed: false, reason: "not_granted:task" }];
    } }).ok).toBe(true);
    expect(asked).toEqual([{ taskId: "t1", assignmentId: "as1", revisionId: "pr1", providerId: "claude-code", now: 10_000 }]);
    const stored = one<{ requested_json: string }>("SELECT requested_json FROM effective_agent_config")!;
    expect((JSON.parse(stored.requested_json) as { permissions: unknown }).permissions).toEqual(["result.report"]);
    // Действие ревизии, снятое слоями, поручение не обещает.
    const { payload_json: request } = one<{ payload_json: string }>("SELECT payload_json FROM outbox")!;
    expect([request.includes("imperium_result_report"), request.includes("imperium_task_transition")]).toEqual([true, false]);
    expect(one("SELECT authority_json FROM assignment")).toEqual({ authority_json: "{}" });
  });

  // D972: передачу на проверку открывают два права. Ревизия даёт все три; снятое слоями `task.update` в решениях порта —
  // отказ, и при оставшемся `review.request` поручение передачу не обещает. Вторая строка — та же расстановка без снятия.
  it.each([
    ["снято слоями", { action: "task.update", allowed: false, reason: "not_granted:task" }, false],
    ["разрешено", { action: "task.update", allowed: true }, true],
  ] as const)("review.request есть, task.update %s → передача в поручении по решению слоёв", (_name, update, promised) => {
    expect(launch({ rights: () => [{ action: "result.report", allowed: true }, update, { action: "review.request", allowed: true }] }).ok).toBe(true);
    const { payload_json: request } = one<{ payload_json: string }>("SELECT payload_json FROM outbox")!;
    expect([request.includes("imperium_result_report"), request.includes("imperium_task_transition")]).toEqual([true, promised]);
  });

  it("слоёв у ревизии нет — отказ пуска, а не пустой перечень: записей 0", () => {
    expect(launch({ rights: () => undefined })).toMatchObject({ ok: false, code: "preflight_unverified" });
    nothingWritten();
  });
});

type Spoil = () => void;
const refused = (code: string, params?: object): { ok: boolean; code: string; params?: object; temporary?: boolean } => ({ ok: false, code, ...(params === undefined ? {} : { params }) });

describe("строки таблицы отказов: записей 0", () => {
  it.each<[string, Spoil, Partial<LaunchDeps>, ReturnType<typeof refused>]>([
    ["3а журнал down", () => undefined, { journal: () => "down" }, { ...refused("journal_down"), temporary: true }],
    ["3б read_only", () => undefined, { readOnly: () => true }, { ...refused("threads_read_missing"), temporary: true }],
    ["3б read_only раньше сверки", () => undefined, { readOnly: () => true, reconciled: () => false }, refused("threads_read_missing")],
    ["4 кампания paused", () => exec("UPDATE campaign SET state = 'paused'"), {}, refused("campaign_paused")],
    ["4 кампания completed", () => exec("UPDATE campaign SET state = 'completed'"), {}, refused("campaign_completed")],
    ["4 кампания cancelled", () => exec("UPDATE campaign SET state = 'cancelled'"), {}, refused("campaign_completed")],
    ["4 кампания draft", () => exec("UPDATE campaign SET state = 'draft'"), {}, refused("campaign_state_invalid")],
    ["4 кампании нет", () => exec("DELETE FROM campaign"), {}, refused("campaign_not_found")],
    ["5 пауза владельца", () => exec("UPDATE task SET availability = 'paused', block_reason = 'paused_by_owner'"), {}, refused("paused_by_owner")],
    ["5 пауза без основания", () => exec("UPDATE task SET availability = 'paused', block_reason = 'paused_unverified'"), {}, refused("paused_unverified")],
    ["7 не ready", () => exec("UPDATE task SET phase = 'analysis'"), {}, refused("task_not_ready", { phase: "analysis", attempt: "none" })],
    ["8 заблокирована", () => exec("UPDATE task SET availability = 'blocked', block_reason = 'model_unavailable'"), {}, refused("task_blocked", { reason: "model_unavailable" })],
    ["9 назначения нет", () => exec("UPDATE task SET current_assignment_id = NULL"), {}, refused("assignment_missing")],
    ["9 назначение accepted на первом пуске", () => exec("UPDATE assignment SET state = 'accepted'"), {}, refused("assignment_missing")],
    ["9 назначение другой задачи", () => exec("UPDATE assignment SET task_id = 't2'"), {}, refused("assignment_missing")],
    ["10 чужой узел", () => exec("UPDATE assignment SET assignee_node_id = 'n2'"), {}, refused("node_not_local")],
    ["10 узел не допущен", () => undefined, { nodeAdmitted: () => false }, refused("node_not_local")],
    ["11 проект заморожен", () => exec("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('freeze_new:project:p1', '1', 1, 1, 'x')"), {}, refused("frozen")],
    ["11 узел заморожен", () => exec("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('freeze_new:node:n1', '1', 1, 1, 'x')"), {}, refused("frozen")],
    ["12 ревизии нет", () => exec("UPDATE assignment SET profile_revision_id = 'pr9'"), {}, refused("profile_not_published")],
    ["12 ревизия не опубликована", () => { run((tx) => seedRevision(tx, { id: "pr2", state: "validated" })); exec("UPDATE assignment SET profile_revision_id = 'pr2'"); }, {}, refused("profile_not_published")],
    ["12 тело не по форме", () => { run((tx) => seedRevision(tx, { id: "pr2", set: { extra: 1 } })); exec("UPDATE assignment SET profile_revision_id = 'pr2'"); }, {}, refused("profile_not_published")],
    ["12а перечень пуст", () => undefined, { settings: { ...SETTINGS, attestedProviders: () => [] } }, refused("executor_not_attested", { provider: "claude-code", list_empty: true })],
    ["12а провайдер не в перечне", () => undefined, { settings: { ...SETTINGS, attestedProviders: () => ["other"] } }, refused("executor_not_attested", { provider: "claude-code", list_empty: false })],
    ["13 host пуст", () => exec("UPDATE assignment SET assignee_host_id = NULL"), {}, refused("host_required")],
    ["13 host не из ревизии", () => exec("UPDATE assignment SET assignee_host_id = 'h2'"), {}, refused("host_not_allowed")],
    ["14 привязки нет", () => exec("UPDATE project_binding SET state = 'unbound'"), {}, refused("project_not_allowed")],
    ["14 список пуст", () => undefined, { settings: { ...SETTINGS, allowedProjects: () => [] } }, refused("project_not_allowed")],
    ["14 проект не в списке", () => exec("UPDATE project_binding SET bb_project_id = 'bbp2'"), {}, refused("project_not_allowed")],
    ["14 порт списка бросил", () => undefined, { settings: { ...SETTINGS, allowedProjects: () => { throw new Error("x"); } } }, refused("project_not_allowed")],
    ["14 привязка из знакомства менялась после назначения", () => run((tx) => journal(tx, "ev-introduce", "project.introduce", [{ type: "project_binding", id: "b1", rev: 2 }])), {}, refused("project_not_allowed", { reason: "binding_changed" })],
    ["14 привязка менялась после назначения", () => run((tx) => journal(tx, "ev-unbind", "project.unbind", [{ type: "project_binding", id: "b1", rev: 2 }])), {}, refused("project_not_allowed", { reason: "binding_changed" })],
    ["9 ссылка на несуществующее назначение", () => exec("UPDATE task SET current_assignment_id = 'as-unknown'"), {}, refused("assignment_missing")],
    ["18 нет записи среды", () => undefined, { environmentRecorded: () => false }, refused("preflight_unverified")],
    ["18 источник моделей не ответил", () => undefined, { observations: () => ({ ...SEEN, models: null }) }, refused("preflight_unverified")],
    ["18 модели нет", () => undefined, { observations: () => ({ ...SEEN, models: ["other"] }) }, refused("model_unavailable", { preflight: "ModelUnavailable" })],
    ["18 исполняемого файла нет", () => undefined, { observations: () => ({ ...SEEN, executablePresent: false }) }, refused("model_unavailable", { preflight: "model_unavailable" })],
    ["18 контракта нет", () => exec("UPDATE campaign SET contract_rev_id = NULL"), {}, refused("bundle_unavailable", { preflight: "bundle_unavailable" })],
    ["18 требований нет", () => exec("UPDATE requirement SET status = 'withdrawn'"), {}, refused("bundle_unavailable", { preflight: "bundle_unavailable" })],
    ["поручение длиннее предела", () => { run((tx) => seedRevision(tx, { id: "pr2", set: { "knowledge.limits.brief_chars": 50 } })); exec("UPDATE assignment SET profile_revision_id = 'pr2'"); }, {}, refused("brief_too_large")],
  ])("%s", (_name, spoil, deps, expected) => {
    spoil();
    expect(launch(deps)).toMatchObject(expected);
    nothingWritten();
  });

  it("14: назначение без события в журнале — привязку после него не проверить → binding_changed", () => {
    exec("UPDATE assignment SET state = 'withdrawn' WHERE id = 'as1'");
    exec("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as-silent', 't1', 'pr1', 'n1', 'h1', '{}', 'offered', 3, 1, 1, 'x')");
    exec("UPDATE task SET current_assignment_id = 'as-silent'");
    expect(launch()).toMatchObject(refused("project_not_allowed", { reason: "binding_changed" }));
    nothingWritten();
  });

  it("14: привязка чужого проекта после назначения пуску не мешает", () => {
    exec("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b2', 'p2', 'n1', 'bbp2', 'active', 1, 1, 'x')");
    run((tx) => journal(tx, "ev-bind-b2", "project.bind", [{ type: "project_binding", id: "b2", rev: 1 }]));
    expect(launch().ok).toBe(true);
  });

  it("T1523: каталог прочитан не для навыков назначенной ревизии → временный launch_not_prepared, записей 0", () => {
    run((tx) => seedRevision(tx, { id: "pr2", set: { skills: ["sb1"] } }));
    exec("UPDATE assignment SET profile_revision_id = 'pr2'");
    expect(launch()).toMatchObject({ ok: false, code: "launch_not_prepared", temporary: true });
    nothingWritten();
  });

  it("T1526: между подготовкой и пуском навыки ревизии заменены другими того же числа → временный launch_not_prepared", () => {
    run((tx) => seedRevision(tx, { id: "pr2", set: { skills: ["sb1"] } }));
    exec("UPDATE assignment SET profile_revision_id = 'pr2'");
    expect(launch({ observations: () => ({ ...SEEN, skillRefs: ["sb2"] }) })).toMatchObject({ ok: false, code: "launch_not_prepared", temporary: true });
    nothingWritten();
  });

  // T1523: владелец видит, какого источника не хватило; перечень закрыт, текста хоста в нём нет.
  it.each<[string, Partial<LaunchDeps>]>([
    ["models", { observations: () => ({ ...SEEN, models: null }) }],
    ["executablePresent", { observations: () => ({ ...SEEN, executablePresent: null }) }],
    ["catalog", { observations: () => ({ ...SEEN, catalog: null }) }],
    ["models,executablePresent", { observations: () => ({ ...SEEN, models: null, executablePresent: null }) }],
    ["launch", { environmentRecorded: () => false }],
    ["actions", { rights: () => undefined }],
  ])("отказ называет недостающее: %s", (sources, deps) => {
    expect(launch(deps)).toMatchObject({ ok: false, code: "preflight_unverified", params: { preflight: "preflight_unverified", sources } });
    nothingWritten();
  });

  it("3в: сверка этого запуска не пройдена → временный not_ready, записей 0", () => {
    expect(launch({ reconciled: () => false })).toMatchObject({ ok: false, code: "not_ready", temporary: true });
    nothingWritten();
    expect(launch().ok).toBe(true);
  });

  // Настройки пуска (P3B-15) принимают и проект BB, привязанный на другом узле: свой узел сверяет пуск.
  const bindOn = (id: string, node: string, bbProject: string) => exec(
    "INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, 'p1', ?, ?, 'active', 1, 1, 'x')",
    [id, node, bbProject],
  );

  it("14: проект задачи привязан только на другом узле → project_not_allowed", () => {
    exec("UPDATE project_binding SET node_id = 'n2'");
    expect(launch()).toMatchObject(refused("project_not_allowed"));
    nothingWritten();
  });

  it("14: разрешён проект чужого узла, а свой привязан к неразрешённому → project_not_allowed", () => {
    exec("UPDATE project_binding SET bb_project_id = 'bbp-own'");
    bindOn("b-other", "n2", "bbp1");
    expect(launch()).toMatchObject(refused("project_not_allowed"));
    nothingWritten();
  });

  it("14: перепривязка на другом узле после назначения пуску не мешает, запрос идёт в проект своего узла", () => {
    bindOn("b-other", "n2", "bbp-other");
    run((tx) => journal(tx, "ev-bind-other", "project.bind", [{ type: "project_binding", id: "b-other", rev: 1 }]));
    expect(launch().ok).toBe(true);
    expect(JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM outbox")!.payload_json)).toMatchObject({ projectId: "bbp1" });
  });

  it.each(["project_checkout", "temp"])("15 рабочее место %s → workspace_unsupported", (workspace) => {
    run((tx) => seedRevision(tx, { id: "pr2", set: { "execution.workspace": workspace } }));
    exec("UPDATE assignment SET profile_revision_id = 'pr2'");
    expect(launch()).toMatchObject(refused("workspace_unsupported"));
    nothingWritten();
  });

  it.each<[string, () => string]>([["bypass", () => "bypass"], ["пустая строка", () => ""], ["порт бросил", () => { throw new Error("x"); }]])(
    "15 режим разрешений %s → permission_mode_invalid", (_name, permissionMode) => {
      expect(launch({ settings: { ...SETTINGS, permissionMode } })).toMatchObject(refused("permission_mode_invalid"));
      nothingWritten();
    });

  it("режим auto из настройки уходит в запрос", () => {
    expect(launch({ settings: { ...SETTINGS, permissionMode: () => "auto" } }).ok).toBe(true);
    expect(JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM outbox")!.payload_json)).toMatchObject({ permissionMode: "auto" });
  });

  it.each<[string, LaunchObservations | undefined]>([
    ["ячейки нет", undefined], ["наблюдения другого host", { ...SEEN, hostId: "h2" }], ["другого провайдера", { ...SEEN, providerId: "p2" }],
    ["другой модели", { ...SEEN, modelId: "m2" }],
  ])("17 %s → временный launch_not_prepared", (_name, observed) => {
    expect(launch({ observations: () => observed })).toMatchObject({ ok: false, code: "launch_not_prepared", temporary: true });
    nothingWritten();
  });

  it("порядок: пауза раньше фазы; заморозка раньше профиля", () => {
    exec("UPDATE task SET availability = 'paused', block_reason = 'paused_by_owner', phase = 'analysis'");
    expect(launch()).toMatchObject(refused("paused_by_owner"));
    exec("UPDATE task SET availability = 'runnable', block_reason = NULL, phase = 'ready'");
    exec("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('freeze_new:campaign:c1', '1', 1, 1, 'x')");
    exec("UPDATE assignment SET profile_revision_id = 'pr9'");
    expect(launch()).toMatchObject(refused("frozen"));
  });
});

describe("(6), (7): состояние текущей попытки и три входа", () => {
  const back = () => { exec("UPDATE task SET phase = 'work'"); exec("UPDATE assignment SET state = 'active'"); };

  it.each(["dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown"])("%s → attempt_exists", (state) => {
    attempt(1, state);
    current("at-1");
    back();
    expect(launch()).toMatchObject(refused("attempt_exists"));
    nothingWritten(1);
  });

  it("queued с записью запуска → attempt_exists", () => {
    attempt(1, "queued");
    current("at-1");
    dispatchRow("at-1", "registered");
    back();
    expect(launch()).toMatchObject(refused("attempt_exists"));
  });

  it("вход (б): возврат на доработку пускает ту же попытку, новой строки нет, предел её не считает", () => {
    attempt(1, "finished");
    attempt(2, "queued");
    current("at-2");
    back();
    expect(launch()).toMatchObject({ ok: true, attemptId: "at-2", attemptNo: 2, taskRev: 7 });
    expect(st.port.all("SELECT id, execution_state FROM execution_attempt ORDER BY attempt_no")).toEqual([
      { id: "at-1", execution_state: "finished" }, { id: "at-2", execution_state: "dispatching" },
    ]);
    expect(one("SELECT state FROM assignment")).toEqual({ state: "active" });
    expect(one("SELECT phase FROM task")).toEqual({ phase: "work" });
  });

  it("вход (в): после отказа host — новая попытка с номером и fence на единицу больше, прежняя не тронута", () => {
    attempt(1, "failed_infra");
    current("at-1");
    dispatchRow("at-1", "rejected");
    exec("UPDATE task SET phase = 'work'");
    exec("UPDATE assignment SET state = 'accepted'");
    const result = launch();
    expect(result).toMatchObject({ ok: true, attemptNo: 2 });
    expect(st.port.all("SELECT attempt_no, execution_state, fence_attempt, fence_epoch, host_id FROM execution_attempt ORDER BY attempt_no")).toEqual([
      { attempt_no: 1, execution_state: "failed_infra", fence_attempt: 1, fence_epoch: 3, host_id: "h1" },
      { attempt_no: 2, execution_state: "dispatching", fence_attempt: 2, fence_epoch: 3, host_id: "h1" },
    ]);
    expect(one("SELECT current_attempt_id FROM task")).toEqual({ current_attempt_id: result.ok ? result.attemptId : "" });
  });

  it.each<[string, string, string | null]>([
    ["конечная попытка с иным состоянием", "finished", "rejected"],
    ["отказ без отклонённой записи запуска", "failed_infra", "terminal"],
    ["отказ без записи запуска", "failed_infra", null],
    ["остановленная", "stopped", "rejected"],
  ])("%s → task_not_ready", (_name, state, dispatch) => {
    attempt(1, state);
    current("at-1");
    if (dispatch !== null) dispatchRow("at-1", dispatch);
    exec("UPDATE task SET phase = 'work'");
    exec("UPDATE assignment SET state = 'accepted'");
    expect(launch()).toMatchObject(refused("task_not_ready", { phase: "work", attempt: state }));
  });

  it("ready с уже имеющейся попыткой первым пуском не считается", () => {
    attempt(1, "finished");
    expect(launch()).toMatchObject(refused("task_not_ready", { phase: "ready", attempt: "none" }));
  });
});

describe("(10) предел одновременных попыток", () => {
  const second = () => run((tx) => seedAssignedTask(tx, { task: "t2", assignment: "as2" }));
  const third = () => run((tx) => seedAssignedTask(tx, { task: "t3", assignment: "as3" }));
  const limit = (value: number) => ({ settings: { ...SETTINGS, concurrentAttempts: () => value } });

  it("предел 1: вторая задача при живой попытке первой — отказ с числами", () => {
    second();
    expect(launch().ok).toBe(true);
    expect(launch({}, "t2")).toMatchObject(refused("launch_limit_reached", { limit: 1, live: 1 }));
  });

  it("предел 2: вторая проходит, третья — отказ", () => {
    second();
    third();
    expect(launch(limit(2)).ok).toBe(true);
    expect(launch(limit(2), "t2").ok).toBe(true);
    expect(launch(limit(2), "t3")).toMatchObject(refused("launch_limit_reached", { limit: 2, live: 2 }));
  });

  it.each([0, -1, 1.5, Number.NaN])("порт вернул %s → предел 1", (value) => {
    second();
    expect(launch(limit(value)).ok).toBe(true);
    expect(launch(limit(value), "t2")).toMatchObject(refused("launch_limit_reached", { limit: 1, live: 1 }));
  });

  it("порт бросил (порченая настройка, D870) — отказ порта проходит наружу, записей 0", () => {
    const broken = { settings: { ...SETTINGS, concurrentAttempts: () => { throw new Error("team_limits_invalid"); } } };
    expect(() => launch(broken)).toThrow("team_limits_invalid");
    nothingWritten();
  });

  it("конечные попытки предел не занимают", () => {
    second();
    expect(launch().ok).toBe(true);
    exec("UPDATE execution_attempt SET execution_state = 'failed_infra'");
    expect(launch({}, "t2").ok).toBe(true);
  });
});

describe("P3D-11: закрепление исполнителя при пуске", () => {
  const derivedInRegistry = () => exec(
    "INSERT INTO executor_identity (actor_id, key_kind, subject_key, created_at, updated_at, created_by) VALUES ('attempt:att-dev', 'node_provider_model', ?, 1, 1, 'seed')",
    [`["n1","claude-code","claude-sonnet-5-5"]`],
  );

  it("новая попытка закрепляется в той же транзакции идентификаторами пуска", () => {
    const seen: unknown[] = [];
    const result = launch({ pinExecutor: (tx, stamp, link) => {
      seen.push({ link, actor: stamp.actor, correlationId: stamp.correlationId, stored: tx.get("SELECT execution_state FROM execution_attempt WHERE id = ?", [link.attemptId]) });
      return undefined;
    } });
    expect(result.ok).toBe(true);
    expect(seen).toEqual([{
      link: { taskId: "t1", assignmentId: "as1", attemptId: one<{ id: string }>("SELECT id FROM execution_attempt")!.id },
      actor: { kind: "user", id: "owner" }, correlationId: "corr-launch", stored: { execution_state: "queued" },
    }]);
  });

  it("порт не подан → executor_unresolved, записей 0", () => {
    expect(launch({ pinExecutor: undefined })).toEqual({ ok: false, code: "executor_unresolved", params: {}, temporary: false });
    nothingWritten();
  });

  it("под ключом исполнителя производный идентификатор → executor_unresolved, записей 0", () => {
    derivedInRegistry();
    expect(launch()).toMatchObject(refused("executor_unresolved", {}));
    nothingWritten();
  });

  it("D1064: при двойном отказе чтение называет отсутствие исполнителя, пуск — отсутствие подготовки", () => {
    derivedInRegistry();
    const deps = { ...DEPS, observations: () => undefined };
    expect(refusal(deps)).toBe("executor_unresolved");
    expect(run((tx) => launchAttempt(
      { tx, nodeId: "n1", now: 10_000, newId: () => "id-test" },
      { taskId: "t1", correlationId: "corr-launch", actor: { kind: "user", id: "owner" } },
      deps,
    ))).toEqual({ ok: false, code: "launch_not_prepared", params: {}, temporary: true });
    nothingWritten();
  });

  it("закрепление сорвалось — не остаётся ни попытки, ни записи запуска", () => {
    expect(() => launch({ pinExecutor: () => { throw new Error("событие не записано"); } })).toThrow();
    nothingWritten();
  });

  it("закрепление отказало после проверки — это ошибка программы, записей нет", () => {
    expect(() => launch({ pinExecutor: () => ({}) })).toThrow();
    nothingWritten();
  });

  it("ожидающая попытка возврата повторно не закрепляется", () => {
    attempt(1, "finished");
    attempt(2, "queued");
    current("at-2");
    exec("UPDATE task SET phase = 'work' WHERE id = 't1'");
    exec("UPDATE assignment SET state = 'active'");
    expect(launch({ pinExecutor: () => { throw new Error("не должен зваться"); } }).ok).toBe(true);
  });
});

describe("T1476: поручение больше предела очистки", () => {
  const sanitized = () => (uow = createUnitOfWork(st.port, () => null, createSanitizer(() => [])));
  it.each([
    ["название задачи", "UPDATE task SET title = ? WHERE id = 't1'"],
    ["текст требования", "UPDATE requirement SET text = ?"],
    ["текст критерия", "UPDATE criterion SET text = ?"],
  ])("%s в 256 КиБ и больше → brief_too_large, записей 0", (_name, statement) => {
    st.port.run(statement, ["a".repeat(262_145)]);
    sanitized();
    expect(launch()).toMatchObject({ ok: false, code: "brief_too_large", temporary: false });
    nothingWritten();
  });
});

// T1529, D1046: чтение отвечает и в фазе work и не требует наблюдений host.
describe("чтение допуска пуска", () => {
  const noHost: Partial<LaunchDeps> = {
    observations: () => undefined, environmentRecorded: () => { throw new Error("не должен зваться"); },
    rights: () => { throw new Error("не должен зваться"); }, pinExecutor: () => { throw new Error("не должен зваться"); },
  };
  const work = (assignment: string) => { exec("UPDATE task SET phase = 'work'"); exec("UPDATE assignment SET state = ?", [assignment]); };

  it("ready без наблюдений host → допуск есть; сам пуск отвечает временным launch_not_prepared", () => {
    expect(refusal(noHost)).toBeNull();
    expect(launch({ observations: () => undefined })).toMatchObject({ ok: false, code: "launch_not_prepared" });
  });

  it("work: после отклонённого запуска (failed_infra) → допуск есть", () => {
    attempt(1, "failed_infra");
    current("at-1");
    dispatchRow("at-1", "rejected");
    work("accepted");
    expect(refusal(noHost)).toBeNull();
  });

  it("work: ожидающая попытка возврата → допуск есть, предел её не считает", () => {
    attempt(1, "finished");
    attempt(2, "queued");
    current("at-2");
    work("active");
    expect(refusal(noHost)).toBeNull();
  });

  it("work: действующая попытка → attempt_exists", () => {
    attempt(1, "running");
    current("at-1");
    work("active");
    expect(refusal(noHost)).toBe("attempt_exists");
  });

  it("задачи нет → task_not_found", () => expect(refusal({}, "нет")).toBe("task_not_found"));

  it("порт настройки бросил — ошибка проходит наружу, как у пуска", () => {
    const broken = { settings: { ...SETTINGS, concurrentAttempts: () => { throw new Error("team_limits_invalid"); } } };
    expect(() => refusal(broken)).toThrow("team_limits_invalid");
  });
});

// К6 (T1575): места по карточкам заявки. Автор, сдавший работу и ждущий проверки, места не занимает; проверяющие работы
// считаются по своему пределу. У отдельных задач счёт прежний.
describe("пределы: карточки заявки", () => {
  const add = (task: string, assignment: string) => run((tx) => seedAssignedTask(tx, { task, assignment }));
  const card = (task: string, kind: "work" | "verify") => exec(
    "INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, subject_task_id, round, created_at, updated_at, created_by) VALUES (?, 'c1', 's', ?, ?, 1, 1, 1, 'seed')",
    [task, kind, `${task}-subject`],
  );
  const phase = (task: string, value: string) => exec("UPDATE task SET phase = ? WHERE id = ?", [value, task]);
  const limits = (authors: number, reviewers = 1) => ({ settings: { ...SETTINGS, concurrentAttempts: () => authors, concurrentReviews: () => reviewers } });
  const full = (limit: number) => refused("launch_limit_reached", { limit, live: limit });

  beforeEach(() => add("t2", "as2"));

  it("карточка сдана и ждёт проверки — место свободно; у отдельной задачи в review оно занято, как прежде", () => {
    expect(launch(limits(1)).ok).toBe(true);
    phase("t1", "review");
    expect(launch(limits(1), "t2")).toMatchObject(full(1));
    card("t1", "work");
    expect(launch(limits(1), "t2").ok).toBe(true);
  });

  it("на границе: автора вернули, а место уже занято — пуск отклонён, живых тредов не больше предела", () => {
    expect(launch(limits(1)).ok).toBe(true);
    card("t1", "work");
    phase("t1", "review");
    expect(launch(limits(1), "t2").ok).toBe(true);
    // Возврат: прежняя попытка завершена, задача снова в работе, ждёт новая попытка без пуска.
    exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE task_id = 't1'");
    attempt(9, "queued");
    current("at-9");
    phase("t1", "work");
    expect(launch(limits(1))).toMatchObject(full(1));
  });

  it("попытка карточки в очереди без пуска места не занимает — иначе два возврата запирают друг друга", () => {
    attempt(1, "queued");
    current("at-1");
    expect(launch(limits(1), "t2")).toMatchObject(full(1));
    card("t1", "work");
    expect(launch(limits(1), "t2").ok).toBe(true);
  });

  it("проверяющая работа не занимает места автора и держит свой предел", () => {
    card("t1", "verify");
    expect(launch(limits(1)).ok).toBe(true);
    add("t3", "as3");
    expect(launch(limits(1), "t2").ok).toBe(true);
    card("t3", "verify");
    expect(launch(limits(1), "t3")).toMatchObject(full(1));
    expect(launch(limits(1, 2), "t3").ok).toBe(true);
  });

  it("на пределе 1 проверяющий пускается, пока сданная карточка ждёт его вердикта", () => {
    expect(launch(limits(1)).ok).toBe(true);
    card("t1", "work");
    phase("t1", "review");
    card("t2", "verify");
    expect(launch(limits(1), "t2").ok).toBe(true);
  });

  it("проверяющий с вынесенным вердиктом места не занимает", () => {
    card("t1", "verify");
    expect(launch(limits(1)).ok).toBe(true);
    exec("UPDATE pipeline_card SET verdict = 'pass' WHERE task_id = 't1'");
    card("t2", "verify");
    expect(launch(limits(1), "t2").ok).toBe(true);
  });
});
