// P7-14, выход (2) и проверки (2), (12): запись критерия внутри транзакции вызывающего и правило разделения прямым вызовом
// (через `execute` эти случаи недостижимы: отказ приходит раньше, от сторожа прав).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import { writeCriterionChangeTx, type CriterionWrite } from "./criterion-write.ts";

let kit: Kit;
beforeEach(() => {
  kit = createOpsKit();
});
afterEach(() => kit.close());

const input = (over: Partial<CriterionWrite> = {}): CriterionWrite => ({
  task_id: "t1", actor: { id: "u1" }, taskAuthor: { id: "u1" },
  change: { op: "add", criterion: { id: "k1", task_id: "t1", text: "Файл отчёта создан", mandatory: true } },
  event: { id: "ev1", originNodeId: "node-1", sourceTs: 5, receivedTs: 5, correlationId: "corr1" },
  ...over,
});
const criteria = () => kit.rows("SELECT id, task_id, text, version FROM criterion");
const events = () => kit.rows("SELECT id, action, correlation_id FROM event WHERE action LIKE 'criterion.%'");

describe("writeCriterionChangeTx", () => {
  it("строка и событие пишутся транзакцией вызывающего и откатываются вместе с ней", () => {
    const done = kit.uow.run((tx) => writeCriterionChangeTx(tx, input({ ownerProofVerified: true })));
    expect(done).toMatchObject({ ok: true, value: { ok: true } });
    expect(criteria()).toEqual([{ id: "k1", task_id: "t1", text: "Файл отчёта создан", version: 1 }]);
    expect(events()).toEqual([{ id: "ev1", action: "criterion.add", correlation_id: "corr1" }]);

    expect(() => kit.uow.run((tx) => {
      writeCriterionChangeTx(tx, input({ ownerProofVerified: true, task_id: "t2", change: { op: "add", criterion: { id: "k2", task_id: "t2", text: "т", mandatory: true } }, event: { ...input().event, id: "ev2" } }));
      throw new Error("after");
    })).toThrow("after");
    expect([criteria().length, events().length]).toEqual([1, 1]);
  });

  it.each([
    ["автор задачи без проверенного доказательства", input({ ownerProofVerified: false })],
    ["агент — автор задачи", input({ actor: { id: "a1", attempt_id: "at1" }, taskAuthor: { id: "a1" } })],
  ])("%s → separation_violation, строк и событий 0", (_name, denied) => {
    const done = kit.uow.run((tx) => writeCriterionChangeTx(tx, denied));
    expect(done).toMatchObject({ ok: true, value: { ok: false, error: { code: "separation_violation" } } });
    expect([criteria(), events()]).toEqual([[], []]);
  });

  it("негодный конверт события — snapshot_unavailable без записи", () => {
    const done = kit.uow.run((tx) => writeCriterionChangeTx(tx, input({ event: { ...input().event, id: "" } })));
    expect(done).toMatchObject({ ok: true, value: { ok: false, error: { code: "snapshot_unavailable" } } });
    expect(criteria()).toEqual([]);
  });
});
