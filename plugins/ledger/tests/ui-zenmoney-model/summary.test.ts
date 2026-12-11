// Fix 1 of the current-balance task: the sync's summary names each Ledger account it made from ZenMoney.
import assert from "node:assert/strict";
import { test } from "node:test";
import { syncSummary } from "../../src/ui/zenmoney/model.ts";

const none = { created: 0, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0 };
test("итог синхронизации: «Создан счёт из ZenMoney: …» по каждому; без них — как прежде", () => {
  assert.equal(syncSummary({ ...none, created: 2, accounts: ["Инвесткопилка", "Наличные"] }),
    "Готово: новых операций 2, связано с выпиской 0, обновлено 0, удалено 0. Создан счёт из ZenMoney: Инвесткопилка. Создан счёт из ZenMoney: Наличные.");
  assert.equal(syncSummary(none), "Готово: новых операций 0, связано с выпиской 0, обновлено 0, удалено 0.");
});
