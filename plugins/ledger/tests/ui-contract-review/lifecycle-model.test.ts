// The cards «Как расторгнуть / Как продлить / Как изменить условия»: what each says, in the order the owner reads it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readAssessmentArguments, screenAssessment } from "../../src/core/contract-review/intake.ts";
import { lifecycleCards } from "../../src/ui/contract-review/lifecycle-model.ts";
import { honestAssessment, servicesText } from "../contract-review/fixtures.ts";

const body = () => {
  const read = readAssessmentArguments(honestAssessment("00000000-0000-4000-8000-000000000001"));
  return screenAssessment(read.ok ? read.value : (null as never), servicesText).assessment;
};

test("три карточки по порядку: заголовок, статус, строки, основания, цитаты, пробелы, id вердикта", () => {
  const cards = lifecycleCards(body().lifecycle!);
  assert.deepEqual(cards.map(card => [card.title, card.status, card.itemId]), [
    ["Как расторгнуть", "Договор описывает", "lifecycle-termination"],
    ["Как продлить", "Договор молчит", "lifecycle-renewal"],
    ["Как изменить условия", "Договор молчит", "lifecycle-amendment"]]);
  assert.deepEqual(cards[0].lines, [["Право", "у обеих сторон"], ["Срок уведомления", "90 дн. — клиент — без уведомления; вы — за 90 дней"],
    ["Форма", "не сказано"], ["Что после", "не сказано"]]);
  assert.deepEqual(cards[0].grounds, [["Без причины", "Клиент — в любой момент без уведомления; исполнитель — за 90 дней. (у обеих сторон)"]]);
  assert.deepEqual(cards[0].clauses, [{ clause: "6.1", quote: "The Client may terminate this Agreement at any time without notice." }]);
  assert.deepEqual(cards[1].lines, [["Право", "не сказано"], ["Срок уведомления", "не сказано"], ["Форма", "не сказано"], ["Что после", "не сказано"],
    ["Окончание", "не сказано"], ["Автопродление", "не сказано"], ["Отказ от продления", "не сказано"]]);
  assert.deepEqual(cards[1].gaps, [["Нет срока действия", "Указать срок и порядок продления"]]);
  assert.equal(cards[0].unquoted, false);
});

test("продление с датой и автопродлением; часть без подтверждённых цитат помечена", () => {
  const lifecycle = body().lifecycle!;
  const cards = lifecycleCards({ ...lifecycle,
    renewal: { ...lifecycle.renewal, status: "described", endDate: "2027-12-31", autoRenewal: true, optOut: { text: "за месяц до окончания", days: 30, dayKind: "calendar" } },
    termination: { ...lifecycle.termination, clauses: [], unquoted: true } });
  assert.deepEqual(cards[1].lines.slice(4), [["Окончание", "31.12.2027"], ["Автопродление", "да"], ["Отказ от продления", "30 календарных дн. — за месяц до окончания"]]);
  assert.equal(cards[0].unquoted, true);
});
