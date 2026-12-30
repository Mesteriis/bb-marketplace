// P7-05: evidence — поля R16, отказ без лога, тип проверки. Ожидания — литералы из data-schema.md §6 и карточки.
import { describe, expect, it } from "vitest";
import { reaffirmedEvidenceInput, validEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import { checkProofSufficiency, validateEvidence, validateNewEvidence } from "./evidence.ts";

const MANDATORY = [
  "id", "task_id", "level", "applicability", "covers_paths", "env_fingerprint", "requirement_ids", "contract_rev_id",
  "source_commit", "test_version", "node_id", "thread_node_id", "thread_id", "profile_rev_ids",
  "effective_config_hash", "environment", "command", "started_at", "finished_at", "result", "executor", "limits", "simulated",
];

describe("validateEvidence", () => {
  it("принимает полную запись и возвращает её", () => {
    const r = validateEvidence(validEvidenceInput());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.result).toBe("pass");
      expect(r.value.requirement_ids).toEqual(["R16-02"]);
      expect(r.value.simulated).toBe(false);
    }
  });

  it("pass без лога отклонён: отсутствие лога не успех", () => {
    for (const log_ref of [null, "", "   "]) {
      const r = validateEvidence(validEvidenceInput({ log_ref }));
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: ["log_ref"] } });
    }
    expect(validateEvidence(validEvidenceInput({ log_ref: undefined }))).toMatchObject({ ok: false, error: { code: "invalid_evidence" } });
  });

  it("fail и inconclusive без лога тоже отклонены, not_run и blocked — допустимы", () => {
    for (const result of ["fail", "inconclusive"]) {
      expect(validateEvidence(validEvidenceInput({ result, log_ref: null }))).toMatchObject({ ok: false, error: { code: "invalid_evidence" } });
    }
    for (const result of ["not_run", "blocked"]) {
      expect(validateEvidence(validEvidenceInput({ result, log_ref: null })).ok).toBe(true);
    }
  });

  it.each(MANDATORY)("отсутствие обязательного поля %s → invalid_evidence", (field) => {
    const input = validEvidenceInput();
    delete input[field];
    const r = validateEvidence(input);
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_evidence" } });
    if (!r.ok) expect(r.error.fields).toContain(field);
  });

  it.each(["covers_paths", "requirement_ids", "profile_rev_ids"])("пустой список %s отклонён", (field) => {
    expect(validateEvidence(validEvidenceInput({ [field]: [] }))).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: [field] } });
  });

  it.each(["command", "executor", "limits", "source_commit", "test_version"])("пустая строка в %s отклонена", (field) => {
    expect(validateEvidence(validEvidenceInput({ [field]: "  " }))).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: [field] } });
  });

  it("версии BB, SDK и host обязательны в environment", () => {
    for (const key of ["bb_version", "sdk_version", "host_version"]) {
      const environment: Record<string, string> = { bb_version: "1.2.3", sdk_version: "0.6.255", host_version: "host-4" };
      delete environment[key];
      expect(validateEvidence(validEvidenceInput({ environment }))).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: [`environment.${key}`] } });
    }
  });

  it("недопустимые уровень, результат и применимость отклонены", () => {
    expect(validateEvidence(validEvidenceInput({ level: "trusted" })).ok).toBe(false);
    expect(validateEvidence(validEvidenceInput({ result: "ok" })).ok).toBe(false);
    expect(validateEvidence(validEvidenceInput({ applicability: "valid" })).ok).toBe(false);
  });

  it("время окончания раньше начала и нецелое время отклонены", () => {
    expect(validateEvidence(validEvidenceInput({ started_at: 2000, finished_at: 1999 }))).toMatchObject({ ok: false, error: { fields: ["finished_at"] } });
    expect(validateEvidence(validEvidenceInput({ started_at: 1000.5 })).ok).toBe(false);
    expect(validateEvidence(validEvidenceInput({ started_at: 1000, finished_at: 1000 })).ok).toBe(true);
  });

  it("пути покрытия — относительные, без «..», без обратной косой черты", () => {
    for (const bad of ["/etc/passwd", "../x", "src/../x", "src\\a", "./src/a", "", "src/./x.ts", "src//x.ts"]) {
      expect(validateEvidence(validEvidenceInput({ covers_paths: [bad] }))).toMatchObject({ ok: false, error: { fields: ["covers_paths"] } });
    }
  });

  it("simulated — обязательное булево поле, не строка", () => {
    expect(validateEvidence(validEvidenceInput({ simulated: "false" })).ok).toBe(false);
  });

  it("неизвестное поле отклонено (защита от опечаток)", () => {
    expect(validateEvidence(validEvidenceInput({ log: "x" }))).toMatchObject({ ok: false, error: { code: "invalid_evidence" } });
  });

  it("не объект → invalid_evidence", () => {
    expect(validateEvidence(null)).toMatchObject({ ok: false, error: { code: "invalid_evidence" } });
    expect(validateEvidence("ev")).toMatchObject({ ok: false, error: { code: "invalid_evidence" } });
  });

  it("сообщение об ошибке — по-русски и называет поля", () => {
    const r = validateEvidence(validEvidenceInput({ log_ref: null }));
    expect(r).toMatchObject({ ok: false, error: { message: "Доказательство неполно или неверно: log_ref." } });
  });
});

describe("согласованность состояния применимости (T541-04, T541-05, T542-03)", () => {
  it("reaffirmed без решения ревьюера не проходит валидацию", () => {
    expect(validateEvidence(validEvidenceInput({ applicability: "reaffirmed" }))).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: ["reaffirmation"] } });
  });

  it("reaffirmed с полным решением проходит", () => {
    expect(validateEvidence(reaffirmedEvidenceInput()).ok).toBe(true);
  });

  it.each(["by", "at", "reason", "at_commit", "evidence_id", "contract_rev_id", "env_fingerprint", "test_version"])("решение без поля %s отклонено", (key) => {
    const base = reaffirmedEvidenceInput();
    const reaffirmation = { ...(base.reaffirmation as Record<string, unknown>) };
    delete reaffirmation[key];
    expect(validateEvidence({ ...base, reaffirmation })).toMatchObject({ ok: false, error: { code: "invalid_evidence" } });
  });

  it("решение о подтверждении другого доказательства отклонено", () => {
    const base = reaffirmedEvidenceInput();
    const reaffirmation = { ...(base.reaffirmation as Record<string, unknown>), evidence_id: "ev-OTHER" };
    expect(validateEvidence({ ...base, reaffirmation })).toMatchObject({ ok: false, error: { fields: ["reaffirmation"] } });
  });

  it("current с вложенным reaffirmation отклонена (подложенная база)", () => {
    const withIt = { ...reaffirmedEvidenceInput(), applicability: "current", applicability_reason: null };
    expect(validateEvidence(withIt)).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: ["reaffirmation"] } });
  });

  it("superseded требует ссылку на замену, а ссылка допустима только у superseded", () => {
    expect(validateEvidence(validEvidenceInput({ applicability: "superseded" }))).toMatchObject({ ok: false, error: { fields: ["superseded_by"] } });
    expect(validateEvidence(validEvidenceInput({ superseded_by: "ev-2" }))).toMatchObject({ ok: false, error: { fields: ["superseded_by"] } });
    expect(validateEvidence(validEvidenceInput({ applicability: "superseded", superseded_by: "ev-2" })).ok).toBe(true);
  });
});

describe("validateNewEvidence: создание отдельно от восстановления истории", () => {
  it("новая запись всегда current", () => {
    expect(validateNewEvidence(validEvidenceInput()).ok).toBe(true);
    for (const over of [{ applicability: "needs_review" }, { applicability: "superseded", superseded_by: "e2" }]) {
      expect(validateNewEvidence(validEvidenceInput(over))).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: ["applicability"] } });
    }
    expect(validateNewEvidence(reaffirmedEvidenceInput())).toMatchObject({ ok: false, error: { code: "invalid_evidence", fields: ["applicability"] } });
  });

  it("новая запись не несёт отметки проверки кандидата", () => {
    expect(validateNewEvidence(validEvidenceInput({ assessed_candidate: "zzz" }))).toMatchObject({ ok: false, error: { fields: ["assessed_candidate"] } });
  });
});

describe("checkProofSufficiency (тип проверки)", () => {
  it("скриншот как единственное доказательство восстановления процесса отклонён", () => {
    expect(checkProofSufficiency("process_recovery", ["screenshot"])).toMatchObject({ ok: false, error: { code: "insufficient_check_type" } });
    expect(checkProofSufficiency("process_recovery", ["screenshot", "screenshot"])).toMatchObject({ ok: false, error: { code: "insufficient_check_type" } });
  });

  it("скриншот как единственное доказательство отсутствия повторного запуска отклонён", () => {
    expect(checkProofSufficiency("no_rerun", ["screenshot"])).toMatchObject({ ok: false, error: { code: "insufficient_check_type" } });
  });

  it("скриншот вместе с логом или трассой принимается", () => {
    expect(checkProofSufficiency("process_recovery", ["screenshot", "log"]).ok).toBe(true);
    expect(checkProofSufficiency("no_rerun", ["trace"]).ok).toBe(true);
  });

  it("скриншот подтверждает видимый UI", () => {
    expect(checkProofSufficiency("ui_visible", ["screenshot"]).ok).toBe(true);
  });

  it("пустой список доказательств отклонён для любого свойства", () => {
    expect(checkProofSufficiency("ui_visible", [])).toMatchObject({ ok: false, error: { code: "insufficient_check_type" } });
  });
});
