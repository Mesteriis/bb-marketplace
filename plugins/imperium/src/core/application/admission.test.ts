// P7-14, выход (6), D749: предварительный допуск до чтений хоста. Проверки (18)–(21), (24): отказ и повтор не допускаются,
// а допуск ничего не пишет и доказательство не расходует.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checksWorld } from "../../../tests/support/checks-kit.ts";
import { agent, ownerChannel, OWNER } from "../../../tests/support/ops-kit.ts";
import { admit } from "./admission.ts";
import type { CommandActor } from "./envelope.ts";

let w: ReturnType<typeof checksWorld>;
beforeEach(() => {
  w = checksWorld();
  w.add();
  w.submit();
});
afterEach(() => w.close());

const UNSIGNED: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
const written = () => ["command_log", "event", "approval", "approval_lockout", "check_run", "evidence"].map(w.count);
const prepared = (over: Parameters<typeof w.envelope>[2] = {}, actor: CommandActor = OWNER, payload: unknown = {}) => {
  const body = w.envelope("check.run", payload, over);
  return { body, evidence: w.k.evidence(actor, body) };
};
const admitted = ({ body, evidence }: ReturnType<typeof prepared>) => admit(w.deps, w.rule, body, evidence);

describe("admit", () => {
  it("(24) допущенная команда: ничего не записано, значение не израсходовано, та же команда проходит execute", () => {
    const command = prepared();
    const before = written();
    expect([admitted(command), admitted(command)]).toEqual([true, true]);
    expect(written()).toEqual(before);
    w.setCell(w.observe(command.body.command_id));
    expect(w.application.execute(command.body, command.evidence as never)).toMatchObject({ status: "ok" });
  });

  it("(19), (20) повтор принятой команды не допускается — и с тем же, и с изменённым телом", () => {
    const command = prepared();
    w.setCell(w.observe(command.body.command_id));
    expect(w.application.execute(command.body, command.evidence as never).status).toBe("ok");
    expect(admitted(command)).toBe(false);
    expect(admitted(prepared({ command_id: command.body.command_id }, OWNER, { x: 1 }))).toBe(false);
  });

  it("(19) повтор отклонённой команды не допускается, даже когда причина отказа уже снята", () => {
    // Отказ откатывает расход значения, но исход записан за command_id: `execute` отдаст его же, читать хост незачем.
    w.run("UPDATE task SET phase = 'work' WHERE id = 't1'");
    const command = prepared();
    expect(w.application.execute(command.body, command.evidence as never)).toMatchObject({ error: { code: "task_not_in_review" } });
    w.run("UPDATE task SET phase = 'review' WHERE id = 't1'");
    expect([admitted(command), admitted(prepared())]).toEqual([false, true]);
  });

  it.each([["панель без подписи", UNSIGNED], ["агент", agent("exec")], ["CLI", { kind: "user", id: "cli-user", via: "cli", assurance: "A0" } as CommandActor]])(
    "(18) %s — не допущен", (_name, actor) => {
      expect(admitted(prepared({}, actor))).toBe(false);
    });

  it("(21) задача не в review — не допущена", () => {
    w.run("UPDATE task SET phase = 'work' WHERE id = 't1'");
    expect(admitted(prepared())).toBe(false);
  });

  it.each([
    ["тело не пустое", () => prepared({}, OWNER, { force: true })],
    ["нет expected_rev", () => prepared({ expected_rev: null })],
    ["задача вне области", () => prepared({ scope: { task: "t9" }, expected_rev: 1 })],
    ["чужая ревизия", () => prepared({ expected_rev: 1 })],
  ])("строки 1–3: %s — не допущена", (_name, command) => {
    expect(admitted(command())).toBe(false);
  });

  it.each([
    ["критериев нет", "UPDATE criterion SET mandatory = 0"],
    ["треда нет", "UPDATE execution_attempt SET thread_id = NULL"],
    ["требования нет", "UPDATE requirement SET status = 'withdrawn'"],
  ])("строка 6: %s — не допущена", (_name, sql) => {
    w.run(sql);
    expect(admitted(prepared())).toBe(false);
  });

  it("израсходованное значение доказательства — не допущено", () => {
    const command = prepared();
    const approval = (command.evidence as unknown as { proof: { nonce: string } }).proof;
    w.run("INSERT INTO approval (command_id, env_mode, payload_hash, nonce, not_after, proof_kind, outcome, created_at, updated_at, created_by) VALUES ('other', 'P', 'h', ?, 1, 'primary', 'ok', 1, 1, 'seed')", [approval.nonce]);
    expect(admitted(command)).toBe(false);
  });

  it("свидетельство чужого экземпляра, чужое имя и негодный конверт — не допущены", () => {
    const command = prepared();
    expect(admit(w.deps, w.rule, command.body, ownerChannel().panel())).toBe(false);
    expect(admit(w.deps, w.rule, { ...command.body, name: "criteria.modify" }, command.evidence)).toBe(false);
    expect(admit(w.deps, w.rule, "x", command.evidence)).toBe(false);
  });

  it("без проверки доказательства владельца у приложения — не допущена", () => {
    const command = prepared();
    expect(admit({ ...w.deps, ownerProof: undefined }, w.rule, command.body, command.evidence)).toBe(false);
    expect(admit({ ...w.deps, ownerProof: { ...w.deps.ownerProof!, envMode: () => undefined as never } }, w.rule, command.body, command.evidence)).toBe(false);
  });
});
