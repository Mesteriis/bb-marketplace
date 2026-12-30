// Разделение «живой запуск / имитация» (R13-10, A55–A84): имитация не закрывает обязательство вида «К/С».
// Одна таблица допустимости на оба пути: запись на acceptance и закрытие критерия (evidence_complete).
import { type EvidenceRecord, qfail, qok, type QResult } from "./evidence.ts";

/** Вид обязательства по колонке «Вид» матрицы приёмки: М — модульная, К — контрактная, С — стенд, Р — ручная. */
export type ObligationKind = "М" | "К" | "С" | "Р";
export type EvidenceStage = "record" | "acceptance";

/**
 * Имитацию можно принять записью на `acceptance` как дополнительное свидетельство только для вида «М»; неизвестный вид — запрет.
 * Закрыть критерий или снять `blocks` имитацией нельзя никогда: это решает `decideProof` (`simulated === false`).
 */
const SIMULATION_ACCEPTED: Readonly<Record<ObligationKind, boolean>> = { "М": true, "К": false, "С": false, "Р": false };
const accepted = (kind: ObligationKind): boolean => SIMULATION_ACCEPTED[kind] === true;

/** Запись с `simulated=true` на этапе `acceptance` отклоняется, если таблица её не допускает; на этапе записи хранится с пометкой. */
export function checkSimulation(evidence: EvidenceRecord, kind: ObligationKind, stage: EvidenceStage): QResult<EvidenceRecord> {
  if (stage === "acceptance" && evidence.simulated && !accepted(kind)) {
    return qfail("simulated_evidence_denied", `Имитация не закрывает обязательство вида «${kind}»: нужен живой запуск.`);
  }
  return qok(evidence);
}
