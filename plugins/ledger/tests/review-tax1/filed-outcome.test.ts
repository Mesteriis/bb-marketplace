// Review 1 of the second queue, finding 7: «возврат запрошен» only for the year's last period (art. 115.Uno LIVA: the
// balance in one's favour at 31 December), and the kind of result checked against its sign (a mismatch is a warning).
import assert from "node:assert/strict";
import { test } from "node:test";
import { outcomeOptions, outcomeWarning } from "../../src/ui/spain-tax/model.ts";

test("вид результата: возврат — только IV квартал", () => {
  assert.deepEqual(outcomeOptions(3).map(row => row.value), ["", "pay", "compensate", "zero"]);
  assert.deepEqual(outcomeOptions(4).map(row => row.value), ["", "pay", "compensate", "refund", "zero"]);
});

test("вид результата против знака: несовпадение — предупреждение, совпадение и «не задано» — нет", () => {
  assert.equal(outcomeWarning("pay", "-1411"), "«К уплате» при результате −14,11 €: к уплате бывает только положительный результат — проверьте поданную форму.");
  assert.equal(outcomeWarning("compensate", "21000"), "«A compensar» при результате 210,00 €: переносится только отрицательный результат — проверьте поданную форму.");
  assert.equal(outcomeWarning("refund", "500"), "«Возврат запрошен» при результате 5,00 €: возврат бывает только при отрицательном результате — проверьте поданную форму.");
  assert.equal(outcomeWarning("zero", "-1"), "«Ноль» при результате −0,01 €: проверьте поданную форму.");
  assert.equal(outcomeWarning("pay", "21000"), null);
  assert.equal(outcomeWarning("compensate", "-1411"), null);
  assert.equal(outcomeWarning("zero", "0"), null);
  assert.equal(outcomeWarning("", "-1411"), null);
  assert.equal(outcomeWarning("refund", null), null);
});
