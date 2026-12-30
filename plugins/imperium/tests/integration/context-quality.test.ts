// P7-06, P7-06b: приёмка через `execute` на настоящей базе с настоящими сторожем прав, историей авторства и хранилищем
// проверки. Сценарий среза: критерий → исполнитель сдал → `check.run` → `review.verify` → `task.accept`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandActor } from "../../src/core/application/envelope.ts";
import { recordCommand } from "../../src/core/storage/command-log.ts";
import { appendEvent } from "../../src/core/storage/journal.ts";
import { buildProof, ownerKey, PHRASE_2, type Env } from "../support/assurance-kit.ts";
import { createFakeCrypto } from "../support/fake-crypto.ts";
import { file } from "../support/checks-kit.ts";
import { acceptanceWorld, SCOPE, worker } from "../support/acceptance-kit.ts";
import { agent, OWNER } from "../support/ops-kit.ts";
import { shownPayload } from "../support/shown-payload.ts";

let w: ReturnType<typeof acceptanceWorld>;
beforeEach(() => {
  w = acceptanceWorld();
});
afterEach(() => w.close());

const UNSIGNED: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
const refused = (code: string, params: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  ({ status: "rejected", error: { code, params, ...over } });
const denied = (reason: string) => refused("permission_denied", { reason });
const quality = (reason: string, retryable = false) => refused("acceptance_not_permitted", { reason }, { retryable });
type Why = "failed" | "unchecked" | "changed";
const unproven = (...list: [string, Why][]) => refused("acceptance_requires_evidence", {
  criteria_json: JSON.stringify(list.map(([id, reason]) => ({ id, reason }))),
  failed: list.filter(([, why]) => why === "failed").length, unchecked: list.filter(([, why]) => why === "unchecked").length,
  changed: list.filter(([, why]) => why === "changed").length,
}, { retryable: false });
const NO_CRITERIA = refused("acceptance_requires_criteria", {}, { retryable: false });
const STALE = refused("acceptance_candidate_changed", {}, { retryable: false });
const UNCONFIRMED = refused("acceptance_requires_review", {}, { retryable: false });
const SUBTASK = refused("acceptance_open_subtask", {}, { retryable: false });
const criterion = (at = 0) => w.k.rows("SELECT id FROM criterion ORDER BY created_at, id")[at]!.id as string;
const CHANGED = () => ({ "REPORT.md": file("REPORT.md", { content: "Черновик", sha256: "a".repeat(64) }) });
const FAILED = { "REPORT.md": { kind: "failed" as const } };

/** Задача с критерием, сданная исполнителем. */
function ready(): void {
  expect(w.add()).toMatchObject({ status: "ok" });
  expect(w.submitted()).toMatchObject({ status: "ok" });
}
/** …проверенная и подтверждённая владельцем. */
function verified(): void {
  ready();
  expect(w.check()).toMatchObject({ status: "ok" });
  expect(w.verify()).toMatchObject({ status: "ok" });
}
const untouched = () => expect([w.task().phase, w.accepted()]).toEqual(["review", [0, 0, 0]]);

describe("task.accept", () => {
  it("(S1-1), (П1), (П7) владелец принимает: фаза, одна запись, право из решения проверяющего и запуск, по которому принято", () => {
    verified();
    const before = w.task().rev;
    expect(w.accept()).toMatchObject({ status: "ok", new_rev: before + 1 });
    expect([w.task().phase, w.accepted()]).toEqual(["accepted", [1, 1, 1]]);
    expect(w.k.rows("SELECT by_identity, result FROM acceptance")).toEqual([{ by_identity: "owner", result: "pass" }]);
    const runId = w.k.row("SELECT run_id FROM check_run")!.run_id;
    const event = JSON.parse(w.k.row("SELECT payload_json FROM event WHERE action = 'task.accept'")!.payload_json as string);
    expect(event).toEqual({
      from: "review", to: "accepted", run_id: runId, run_no: 1,
      acceptance: expect.objectContaining({ action: "acceptance.record", class: "govern", independence: "advisory", env_mode: "P" }),
    });
    expect(w.k.rows("SELECT subject_kind, run_id, run_no FROM check_run_basis ORDER BY subject_kind")).toEqual([
      { subject_kind: "acceptance", run_id: runId, run_no: 1 }, { subject_kind: "review", run_id: runId, run_no: 1 },
    ]);
  });

  it("(S1-2) владелец сам передал задачу в проверку — своё не принимает", () => {
    w.add();
    expect(w.submitted(OWNER)).toMatchObject({ status: "ok" });
    w.check();
    expect(w.verify()).toMatchObject(denied("separation_violation"));
    expect(w.accept()).toMatchObject(denied("separation_violation"));
    untouched();
  });

  it("исполнитель не принимает и не подтверждает свою работу", () => {
    ready();
    w.check();
    expect(w.verify("pass", { actor: worker() })).toMatchObject(denied("separation_violation"));
    expect(w.accept({}, { actor: worker() })).toMatchObject(denied("separation_violation"));
    untouched();
  });

  it("(S1-3) без доказательства владельца — отказ; агент без права на приёмку своей попытки не получает", () => {
    verified();
    expect(w.accept({}, { actor: UNSIGNED })).toMatchObject(denied("approval_required"));
    untouched();
  });

  it.each([
    ["без проекта", { task: "t1", campaign: "c1" }, "scope_required"],
    ["без кампании", { task: "t1", project: "p1" }, "scope_required"],
    ["чужой проект", { ...SCOPE, project: "p9" }, "scope_mismatch"],
    ["чужая кампания", { ...SCOPE, campaign: "c9" }, "scope_mismatch"],
  ])("(S1-4) область %s — %s", (_name, scope, code) => {
    verified();
    expect(w.accept({}, { scope })).toMatchObject(refused(code));
    untouched();
  });

  it("(S1-5) без expected_rev — invalid_payload; устаревшая ревизия — rev_conflict", () => {
    verified();
    expect(w.accept({}, { expected_rev: null })).toMatchObject(refused("invalid_payload", { field: "expected_rev" }));
    expect(w.accept({}, { expected_rev: w.task().rev - 1 })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    untouched();
  });

  it("непустое тело — invalid_payload", () => {
    verified();
    expect(w.accept({}, { payload: { force: true } })).toMatchObject(refused("invalid_payload", { field: "payload" }));
    untouched();
  });

  it.each(["work", "accepted", "ready"])("задача в %s — transition_denied", (phase) => {
    verified();
    w.run("UPDATE task SET phase = ? WHERE id = 't1'", [phase]);
    expect(w.accept()).toMatchObject(refused("transition_denied", { from: phase, to: "accepted" }));
    expect(w.accepted()).toEqual([0, 0, 0]);
  });

  it("повтор принятой команды — сохранённый ответ, записей не прибавляется; то же имя с иным телом — command_id_reused", () => {
    verified();
    const command_id = w.nextId();
    const rev = w.task().rev;
    const first = w.accept({}, { command_id, expected_rev: rev });
    expect(first.status).toBe("ok");
    expect(w.accept({}, { command_id, expected_rev: rev })).toEqual(first);
    expect(w.accept({}, { command_id, expected_rev: rev, payload: { x: 1 } })).toMatchObject(refused("command_id_reused"));
    expect(w.accepted()).toEqual([1, 1, 1]);
  });

  it("(S1-7) переход task.transition в accepted закрыт и владельцу; принимает только task.accept", () => {
    verified();
    expect(w.command("task.transition", { to: "accepted" })).toMatchObject(refused("transition_not_available", { from: "review", to: "accepted" }));
    untouched();
  });
});

describe("качество", () => {
  it("(П6), (4а) запусков нет — критерий не проверен", () => {
    ready();
    expect(w.verify()).toMatchObject({ status: "ok" });
    expect(w.accept()).toMatchObject(unproven([criterion(), "unchecked"]));
    untouched();
  });

  it("запуск есть, подтверждения нет — нужна проверка владельца", () => {
    ready();
    w.check();
    expect(w.accept()).toMatchObject(UNCONFIRMED);
    untouched();
  });

  it("(П2), (S1-9) файл изменён после проверки — содержимое изменилось; после новой проверки и подтверждения — принято", () => {
    verified();
    expect(w.accept(CHANGED())).toMatchObject(STALE);
    untouched();
    expect(w.accept()).toMatchObject({ status: "ok" });
  });

  it("(П5) повторная проверка дала fail — критерий не пройден", () => {
    verified();
    w.check({ "REPORT.md": file("REPORT.md", { content: "Черновик", sha256: "a".repeat(64) }) });
    w.verify();
    expect(w.accept(CHANGED())).toMatchObject(unproven([criterion(), "failed"]));
    untouched();
  });

  it("неполный запуск — критерий не проверен, хотя прежний был полным", () => {
    verified();
    w.check(FAILED);
    expect(w.verify()).toMatchObject({ status: "ok" });
    expect(w.accept()).toMatchObject(unproven([criterion(), "unchecked"]));
    untouched();
  });

  it("(П8) новый запуск после подтверждения делает основание непригодным, пока не подтверждён он", () => {
    verified();
    w.check();
    expect(w.accept()).toMatchObject(UNCONFIRMED);
    w.verify();
    expect(w.accept()).toMatchObject({ status: "ok" });
    expect(w.k.rows("SELECT run_no FROM check_run_basis WHERE subject_kind = 'acceptance'")).toEqual([{ run_no: 2 }]);
  });

  it("(П11) подтверждение до первого запуска не засчитывается", () => {
    ready();
    w.verify();
    w.check();
    expect(w.accept()).toMatchObject(UNCONFIRMED);
    untouched();
  });

  it("(П3) наблюдения нет — временный отказ, за command_id не сохраняется: та же команда после подготовки проходит", () => {
    verified();
    const command_id = w.nextId();
    const rev = w.task().rev;
    expect(w.accept({}, { command_id, expected_rev: rev, cell: null })).toMatchObject(quality("snapshot_unavailable", true));
    untouched();
    expect(w.accept({}, { command_id, expected_rev: rev })).toMatchObject({ status: "ok" });
  });

  it.each([
    ["(П4) иной попытки", { attemptId: "at0" }],
    ["(П12) прежнего номера запуска", { lastRunNo: 0 }],
    ["иного треда", { threadId: "th9" }],
    ["другой команды", { commandId: "01930000-0000-7000-800d-999999999999" }],
  ])("наблюдение %s — snapshot_unavailable", (_name, cell) => {
    verified();
    expect(w.accept({}, { cell })).toMatchObject(quality("snapshot_unavailable", true));
    untouched();
  });

  it("свежее содержимое неизвестно — snapshot_unavailable, а не «изменилось»", () => {
    verified();
    expect(w.accept(FAILED)).toMatchObject(quality("snapshot_unavailable", true));
    untouched();
  });

  describe("родитель", () => {
    const child = (phase: string) => {
      w.k.seedTask("t2", { phase });
      w.run("UPDATE task SET parent_id = 't1' WHERE id = 't2'");
    };

    it("непринятая подзадача не даёт принять родителя; принятая — не мешает", () => {
      verified();
      child("work");
      expect(w.accept()).toMatchObject(SUBTASK);
      untouched();
      w.run("UPDATE task SET phase = 'accepted' WHERE id = 't2'");
      expect(w.accept()).toMatchObject({ status: "ok" });
    });

    it("(A30) подзадачи приняты, а интеграционный критерий родителя не выполнен — родитель остаётся в проверке", () => {
      child("accepted");
      ready();
      const broken = { "REPORT.md": file("REPORT.md", { content: "сборка сломана", sha256: "b".repeat(64) }) };
      expect(w.check(broken)).toMatchObject({ status: "ok" });
      w.verify();
      expect(w.accept(broken)).toMatchObject(unproven([criterion(), "failed"]));
      untouched();
    });

    it("у родителя нет своих критериев: закрытые подзадачи сами не принимают — решает владелец по отчёту (D1184)", () => {
      child("accepted");
      expect(w.submitted()).toMatchObject({ status: "ok" });
      expect(w.accept({}, { actor: agent("qa") })).toMatchObject(NO_CRITERIA);
      untouched();
      expect(w.accept()).toMatchObject({ status: "ok" });
    });
  });
});

describe("порядок причин отказа: называется первая (D1000)", () => {
  const openChild = () => {
    w.k.seedTask("t2", { phase: "work" });
    w.run("UPDATE task SET parent_id = 't1' WHERE id = 't2'");
  };
  const BROKEN = () => ({ "REPORT.md": file("REPORT.md", { content: "сборка сломана", sha256: "b".repeat(64) }) });
  /** Правка критерия после проверки: новая версия со своим ожиданием. Командой после пуска это не сделать. */
  const edit = (id: string) => {
    w.run("UPDATE criterion SET version = 2 WHERE id = ?", [id]);
    w.run(`INSERT INTO criterion_check (criterion_id, criterion_version, path, expect_kind, expect_value, created_at, updated_at, created_by)
      SELECT criterion_id, 2, path, expect_kind, expect_value, created_at, updated_at, created_by FROM criterion_check WHERE criterion_id = ? AND criterion_version = 1`, [id]);
  };

  it("нет критериев и есть открытая подзадача: агенту — критерии, владельцу — подзадача (D1184)", () => {
    w.submitted();
    openChild();
    expect(w.accept({}, { actor: agent("qa") })).toMatchObject(NO_CRITERIA);
    expect(w.accept()).toMatchObject(SUBTASK);
    untouched();
  });

  it("критерий не пройден и файл после проверки изменён — перечень критериев", () => {
    ready();
    w.check(BROKEN());
    w.verify();
    expect(w.accept(CHANGED())).toMatchObject(unproven([criterion(), "failed"]));
    untouched();
  });

  it("запусков нет и подтверждения нет — перечень критериев", () => {
    ready();
    expect(w.accept()).toMatchObject(unproven([criterion(), "unchecked"]));
  });

  it("файл изменён и подтверждения нет — файл изменён", () => {
    ready();
    w.check();
    expect(w.accept(CHANGED())).toMatchObject(STALE);
  });

  it("файл изменён и есть открытая подзадача — файл изменён", () => {
    verified();
    openChild();
    expect(w.accept(CHANGED())).toMatchObject(STALE);
  });

  it("подтверждения нет и есть открытая подзадача — подтверждение", () => {
    ready();
    w.check();
    openChild();
    expect(w.accept()).toMatchObject(UNCONFIRMED);
  });

  it("в перечне только недоказанные: пройденный критерий не назван", () => {
    w.add();
    w.add("LOG.md", { text: "Журнал есть" });
    expect(w.submitted()).toMatchObject({ status: "ok" });
    const answers = { "REPORT.md": file("REPORT.md", { content: "Черновик", sha256: "a".repeat(64) }) };
    expect(w.check(answers)).toMatchObject({ status: "ok" });
    w.verify();
    expect(w.accept(answers)).toMatchObject(unproven([criterion(0), "failed"]));
  });

  it("критерий изменён после проверки назван так; два критерия — каждый со своей причиной, в порядке критериев", () => {
    w.add();
    w.add("LOG.md", { text: "Журнал есть" });
    expect(w.submitted()).toMatchObject({ status: "ok" });
    const first = criterion(0);
    const second = criterion(1);
    expect(w.check({ "REPORT.md": file("REPORT.md", { content: "Черновик", sha256: "a".repeat(64) }) })).toMatchObject({ status: "ok" });
    w.verify();
    edit(second);
    expect(w.accept({ "REPORT.md": file("REPORT.md", { content: "Черновик", sha256: "a".repeat(64) }) }))
      .toMatchObject(unproven([first, "failed"], [second, "changed"]));
    untouched();
  });
});

describe("review.verify", () => {
  it("требует expected_rev, фазы review и результата pass либо fail; ревизию задачи не меняет", () => {
    ready();
    const rev = w.task().rev;
    expect(w.verify("pass", { expected_rev: null })).toMatchObject(refused("invalid_payload", { field: "expected_rev" }));
    expect(w.verify("maybe")).toMatchObject(refused("invalid_payload", { field: "result" }));
    expect(w.verify("fail")).toMatchObject({ status: "ok" });
    expect(w.task().rev).toBe(rev);
    w.run("UPDATE task SET phase = 'work' WHERE id = 't1'");
    expect(w.verify()).toMatchObject(refused("transition_denied", { from: "work", to: "review" }));
  });

  it("событие несёт задачу, результат и запуск", () => {
    verified();
    const runId = w.k.row("SELECT run_id FROM check_run")!.run_id;
    expect(JSON.parse(w.k.row("SELECT payload_json FROM event WHERE action = 'review.verify'")!.payload_json as string)).toEqual({ task_id: "t1", result: "pass", run_id: runId, run_no: 1 });
  });

  it("поздний fail снимает подтверждение", () => {
    verified();
    w.verify("fail");
    expect(w.accept()).toMatchObject(UNCONFIRMED);
    untouched();
  });
});

// D1015: порченую строку операции не пишут, но схема её допускает. Предикат отвечает «не доказано» без перечня —
// разрешать по пустому перечню нельзя.
describe("порченая строка критерия не открывает приёмку проваленной работы", () => {
  const BROKEN = () => ({ "REPORT.md": file("REPORT.md", { content: "сборка сломана", sha256: "b".repeat(64) }) });
  const optional = () => w.run(`INSERT INTO criterion (id, task_id, text, version, mandatory, changed_by, created_at, updated_at, created_by)
    VALUES ('k-opt', 't1', '', 1, 0, NULL, 1, 1, 'seed')`);

  it.each([
    ["пустой changed_by", () => w.run("UPDATE criterion SET changed_by = ''")],
    ["пробельный changed_by", () => w.run("UPDATE criterion SET changed_by = '  '")],
    ["пустой text", () => w.run("UPDATE criterion SET text = ''")],
    ["порча только необязательного критерия", optional],
  ])("проверка провалена, %s — snapshot_unavailable, записей нет", (_name, corrupt) => {
    ready();
    expect(w.check(BROKEN())).toMatchObject({ status: "ok" });
    expect(w.verify()).toMatchObject({ status: "ok" });
    corrupt();
    expect(w.accept(BROKEN())).toMatchObject(quality("snapshot_unavailable", true));
    untouched();
  });
});

describe("(S1-3) доказательство владельца", () => {
  it("«Операции владельца» выключены — approval_required, записей нет", () => {
    const closed = acceptanceWorld({ ownerProofEnabled: false });
    try {
      // До качества дело не доходит: проверки и подтверждения здесь не нужны.
      expect(closed.submitted()).toMatchObject({ status: "ok" });
      expect(closed.accept()).toMatchObject(denied("approval_required"));
      expect([closed.task().phase, closed.accepted()]).toEqual(["review", [0, 0, 0]]);
    } finally {
      closed.close();
    }
  });

  it("среда не определена — env_mode_required, ответ временный: та же команда после восстановления проходит", () => {
    verified();
    const ports = w.k.subjects.ownerProof as { envMode: () => "P" | undefined };
    const real = ports.envMode;
    ports.envMode = () => undefined;
    const command_id = w.nextId();
    const rev = w.task().rev;
    expect(w.accept({}, { command_id, expected_rev: rev })).toMatchObject({ ...denied("env_mode_required"), error: { retryable: true } });
    untouched();
    ports.envMode = real;
    expect(w.accept({}, { command_id, expected_rev: rev })).toMatchObject({ status: "ok" });
  });
});

describe("(S1-10) срок доказательства владельца", () => {
  const MIN = 60_000;
  /** Ключ владельца двойника выводится из той же фразы: подпись строится здесь, проверяет настоящая граница. */
  function signer() {
    const env = { crypto: createFakeCrypto(), clock: w.k.clock, seq: 0, envMode: "P" } as unknown as Env;
    w.k.subjects.enroll();
    return { env, primary: ownerKey(env), session: ownerKey(env, PHRASE_2) };
  }
  const acceptWith = (proofOf: (envelope: ReturnType<typeof w.envelope>) => ReturnType<typeof buildProof>) => {
    const command_id = w.nextId();
    const envelope = w.envelope("task.accept", shownPayload(w.k.st.port), { command_id, scope: SCOPE, expected_rev: w.task().rev });
    w.setCell(w.observe(command_id));
    try {
      return w.application.execute(envelope, w.k.subjects.rpc(proofOf(envelope)));
    } finally {
      w.setCell(undefined);
    }
  };

  it("подпись основным ключом сроком 31 минута — proof_ttl_too_long, записей нет; 30 минут — ok", () => {
    verified();
    const { env, primary } = signer();
    expect(acceptWith((e) => buildProof(env, primary, e as never, { ttl: 31 * MIN, nonce: "n31" }))).toMatchObject(denied("proof_ttl_too_long"));
    untouched();
    expect(acceptWith((e) => buildProof(env, primary, e as never, { ttl: 30 * MIN, nonce: "n30" }))).toMatchObject({ status: "ok" });
  });

});

describe("история авторства (T993)", () => {
  /** Вторая сдача после возврата: новая попытка закрепляется и передаёт задачу сама. */
  function resubmit(by: CommandActor, name = "task.transition", payload: unknown = { to: "review" }) {
    const attempt = w.k.row("SELECT current_attempt_id AS id FROM task WHERE id = 't1'")!.id as string;
    w.run("UPDATE execution_attempt SET execution_state = 'running', host_id = 'h1', thread_node_id = 'n1', thread_id = 'th2', effective_config_id = 'cfg-at2' WHERE id = ?", [attempt]);
    w.run("INSERT INTO effective_agent_config (id, attempt_id, config_hash, snapshot_json, created_at, updated_at, created_by) VALUES ('cfg-at2', ?, 'hash-at2', '{}', 1, 1, 'seed')", [attempt]);
    w.bind(attempt, "exec-8");
    return w.send(name, payload, { actor: { ...by, attempt_id: attempt } });
  }

  it.each([
    ["task.transition", "task.transition", "task.transition", "task.transition"],
    ["review.request", "review.request", "task.transition", "task.transition"],
    ["task.transition", "task.transition", "review.reject", "review.reject"],
    ["review.request", "review.request", "review.reject", "review.reject"],
  ])("передача %s, возврат %s/%s: прежний отправитель остаётся автором, история доказана", (send, _again, back) => {
    w.add();
    const body = (name: string) => (name === "task.transition" ? { to: "review" } : {});
    expect(w.submitted(worker(), send, body(send))).toMatchObject({ status: "ok" });
    w.check();
    w.verify();
    w.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'at1'");
    expect(w.command(back, back === "task.transition" ? { to: "work" } : {})).toMatchObject({ status: "ok" });
    expect(w.task().phase).toBe("work");
    expect(resubmit(worker("exec-8", "at2", "th2"), send, body(send))).toMatchObject({ status: "ok" });
    // Подтверждение и проверка прежней попытки новой не достаются.
    expect(w.accept()).toMatchObject(unproven([criterion(), "unchecked"]));
    expect(w.accept({}, { actor: worker("exec-7", "at1", "th1") })).toMatchObject({ error: { code: "permission_denied" } });
    w.check();
    w.verify();
    expect(w.accept()).toMatchObject({ status: "ok" });
  });

  it("review.request — та же передача, что переход: право на обе пары, фаза work, автор в событии", () => {
    w.add();
    expect(w.submitted(worker(), "review.request", {})).toMatchObject({ status: "ok" });
    expect(w.task().phase).toBe("review");
    expect(JSON.parse(w.k.row("SELECT payload_json FROM event WHERE action = 'review.request'")!.payload_json as string)).toEqual({
      from: "work", to: "review", author: { actor_id: "exec-7", profile_id: "prof-exec-7", attempt_id: "at1" },
    });
    expect(w.command("review.request")).toMatchObject(refused("transition_denied", { from: "review", to: "review" }));
  });

  /** Приёмка так, как она писалась до `task.accept`: переход в accepted с записью команды или без неё. */
  function legacyAcceptance(withCommand: boolean): void {
    const id = "01930000-0000-7000-800f-000000000001";
    const commandId = "01930000-0000-7000-800f-000000000002";
    const entityRefs = [{ type: "task", id: "t1", rev: w.task().rev }];
    const actor = { kind: "user", id: "owner" };
    expect(w.k.uow.run((tx) => {
      appendEvent(tx, {
        id, originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor, action: "task.transition", result: "ok",
        correlationId: "corr", entityRefs, payload: { from: "review", to: "accepted" }, commandId,
      });
      if (withCommand) recordCommand(tx, { commandId, name: "task.transition", actor, issuedAt: 1 }, { result: { status: "ok", event_id: id, entity_refs: entityRefs } });
    }).ok).toBe(true);
  }

  it("смешанная история: прежняя приёмка переходом и task.accept читаются обе", () => {
    verified();
    legacyAcceptance(true);
    expect(w.accept()).toMatchObject({ status: "ok" });
    w.run("UPDATE task SET phase = 'review' WHERE id = 't1'");
    expect(w.accept()).toMatchObject({ status: "ok" });
  });

  it("та же история без записи команды прежней приёмки — не доказана", () => {
    verified();
    legacyAcceptance(false);
    expect(w.accept()).toMatchObject(refused("permission_denied", { reason: "snapshot_unavailable" }));
  });

  it.each([
    ["без task.update", ["review.request"] as const, refused("permission_denied", { reason: "not_granted" }), "work"],
    ["с обеими правами", ["review.request", "task.update"] as const, { status: "ok" }, "review"],
  ])("review.request %s: отдельное имя не даёт более слабого пути, чем переход", (_name, agentActions, outcome, phase) => {
    w.close();
    w = acceptanceWorld({ agentActions });
    w.add();
    expect(w.submitted(worker(), "review.request", {})).toMatchObject(outcome);
    expect(w.task().phase).toBe(phase);
  });

  it("событие приёмки удалено — история не доказана, а не «принято»", () => {
    verified();
    expect(w.accept()).toMatchObject({ status: "ok" });
    w.run("UPDATE task SET phase = 'review' WHERE id = 't1'");
    w.run("DROP TRIGGER IF EXISTS event_no_delete");
    w.run("DELETE FROM event WHERE action = 'task.accept'");
    expect(w.accept({}, { actor: agent("qa") })).toMatchObject({ error: { params: { reason: "snapshot_unavailable" } } });
  });
});

describe("владелец смотрит сам: у задачи нет обязательного критерия (D1184)", () => {
  const submitted = () => expect(w.submitted()).toMatchObject({ status: "ok" });
  const payloadOfAccept = () => JSON.parse(w.k.row("SELECT payload_json FROM event WHERE action = 'task.accept'")!.payload_json as string) as object;

  it("владелец принимает после сдачи без проверки и подтверждения: запись без запуска, в событии пометка", () => {
    submitted();
    const before = w.task().rev;
    expect(w.accept()).toMatchObject({ status: "ok", new_rev: before + 1 });
    expect([w.task().phase, w.accepted()]).toEqual(["accepted", [1, 1, 0]]);
    expect(w.k.rows("SELECT by_identity, result FROM acceptance")).toEqual([{ by_identity: "owner", result: "pass" }]);
    expect(payloadOfAccept()).toEqual({
      from: "review", to: "accepted", without_check: true,
      acceptance: expect.objectContaining({ action: "acceptance.record", class: "govern" }),
    });
  });

  it("повтор той же команды — тот же ответ и одна запись", () => {
    submitted();
    const over = { command_id: w.nextId(), expected_rev: w.task().rev };
    const first = w.accept({}, over);
    expect(first).toMatchObject({ status: "ok" });
    expect(w.accept({}, over)).toStrictEqual(first);
    expect(w.accepted()).toEqual([1, 1, 0]);
  });

  it("наблюдения хоста не нужно: читать по такой задаче нечего", () => {
    submitted();
    expect(w.accept({}, { cell: null })).toMatchObject({ status: "ok" });
  });

  it("агенту путь закрыт: приёмка агентом по-прежнему требует критерия", () => {
    submitted();
    expect(w.accept({}, { actor: agent("qa") })).toMatchObject(NO_CRITERIA);
    untouched();
  });

  it("задача с критерием идёт прежним путём: без проверки владельцу отказ", () => {
    ready();
    expect(w.accept()).toMatchObject(unproven([criterion(), "unchecked"]));
    untouched();
  });
});
