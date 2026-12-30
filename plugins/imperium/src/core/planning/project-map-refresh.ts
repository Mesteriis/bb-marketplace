import { acceptMapRefreshContract, draftContract, type Caller } from "./contract.ts";
import { addRequirement } from "./requirements.ts";
import type { Tx } from "../storage/unit-of-work.ts";

export function prepareMapRefreshContract(tx: Tx, runId: string, deps: {
  readonly nodeId: string; readonly now: number; readonly newId: () => string;
}): void {
  const { nodeId, now, newId } = deps;
  const caller = (expectedRev: number): Caller => ({
    campaignId: runId, expectedRev, now, actor: { kind: "system", id: "pipeline" },
    event: { id: newId(), originNodeId: nodeId, correlationId: runId },
  });
  const title = "Обновить описание изменившихся частей закреплённого коммита.";
  const draft = newId();
  const drafted = draftContract(tx, caller(1), { id: draft }, {
    purpose: title, scenarios: ["Чтение выбранных частей и запись отчётов."], configurations: [], delivery: "Снимок карты проекта.",
    authority: "Настройка автообновления карты проекта.", exclusions: ["Правки проекта, запуск его кода и обращения к сети."],
    acceptance: ["Отчёты относятся к закреплённому коммиту."],
  });
  if (!drafted.ok) throw new Error(drafted.code);
  const added = addRequirement(tx, caller(drafted.value.campaignRev), { id: newId() }, { draft_id: draft, code: "R-1", text: title });
  if (!added.ok) throw new Error(added.code);
  const accepted = acceptMapRefreshContract(tx, caller(added.value.campaignRev), { decisionId: newId(), planRevisionId: newId() },
    { draft_id: draft, basis: "Автообновление карты после влитой заявки" });
  if (!accepted.ok) throw new Error(accepted.code);
}
