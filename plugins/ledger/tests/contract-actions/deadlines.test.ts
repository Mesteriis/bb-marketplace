// Quick actions on a contract (the owner's request of 07.12.2026): which action each card of «lifecycle» offers, the grounds
// the owner may invoke, and the deadlines Ledger computes by code from the contract's notice — never by a model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { actionDeadlines, cardAction, ownerGrounds } from "../../src/core/contract-review/actions.ts";
import { readAssessmentArguments, screenAssessment } from "../../src/core/contract-review/intake.ts";
import { honestAssessment, servicesText } from "../contract-review/fixtures.ts";

const section = () => {
  const read = readAssessmentArguments(honestAssessment("00000000-0000-4000-8000-000000000001"));
  return screenAssessment(read.ok ? read.value : (null as never), servicesText).assessment.lifecycle!;
};
const today = "2026-12-07";

test("кнопки карточек: «Расторгнуть договор», «Продлить» или «Отказаться от продления» по автопродлению, «Изменить условия»", () => {
  const value = section();
  assert.deepEqual([cardAction("termination", value), cardAction("renewal", value), cardAction("amendment", value)], ["terminate", "renew", "amend"]);
  assert.equal(cardAction("renewal", { ...value, renewal: { ...value.renewal, autoRenewal: true } }), "opt_out");
});

test("основания расторжения — только те, что договор даёт владельцу; иначе — по соглашению сторон", () => {
  const value = section();
  assert.deepEqual(ownerGrounds(value), [{ kind: "without_cause", label: "Без причины" }]);
  const clientOnly = { ...value, termination: { ...value.termination, grounds: [{ kind: "breach" as const, parties: "counterparty" as const, said: "x", cureDays: 15 }] } };
  assert.deepEqual(ownerGrounds(clientOnly), [{ kind: "other", label: "По соглашению сторон" }]);
});

test("сроки по уведомлению за 90 календарных дней: последний день отправки, ближайшая допустимая дата, соблюдается ли", () => {
  const value = section();
  assert.deepEqual(actionDeadlines({ kind: "terminate", section: value, date: "2027-03-31", today }),
    { lastSendDay: "2026-12-31", earliestDate: "2027-03-07", compliant: true, notes: ["Вид дней в договоре не указан: срок посчитан в календарных днях."] });
  assert.deepEqual(actionDeadlines({ kind: "terminate", section: value, date: "2027-01-15", today }),
    { lastSendDay: "2026-10-17", earliestDate: "2027-03-07", compliant: false, notes: ["Вид дней в договоре не указан: срок посчитан в календарных днях.",
      "Срок не соблюдается: уведомить нужно было не позже 17.10.2026; ближайшая допустимая дата — 07.03.2027."] });
});

test("рабочие дни — без выходных (праздники не учитываются); срок не назван — расчёта нет, сказано прямо", () => {
  const value = section();
  const business = { ...value, amendment: { ...value.amendment, notice: { text: "10 рабочих дней", days: 10, dayKind: "business" as const } } };
  assert.deepEqual(actionDeadlines({ kind: "amend", section: business, date: "2026-12-21", today }),
    { lastSendDay: "2026-12-07", earliestDate: "2026-12-21", compliant: true, notes: ["Рабочие дни посчитаны без суббот и воскресений; праздники не учтены."] });
  assert.deepEqual(actionDeadlines({ kind: "amend", section: value, date: "2026-12-21", today }),
    { lastSendDay: null, earliestDate: null, compliant: null, notes: ["Срок уведомления договор не называет: сверьте с договором."] });
});

test("отказ от автопродления считается от даты окончания договора; за нарушение — срок на исправление назван", () => {
  const value = section();
  const auto = { ...value, renewal: { ...value.renewal, endDate: "2027-12-31", autoRenewal: true, optOut: { text: "за 30 дней", days: 30, dayKind: "calendar" as const } } };
  assert.deepEqual(actionDeadlines({ kind: "opt_out", section: auto, date: "2027-12-31", today }),
    { lastSendDay: "2027-12-01", earliestDate: "2027-01-06", compliant: true, notes: [] });
  const breach = { ...value, termination: { ...value.termination, grounds: [{ kind: "breach" as const, parties: "both" as const, said: "x", cureDays: 15 }] } };
  assert.deepEqual(actionDeadlines({ kind: "terminate", section: breach, date: "2027-03-31", today, ground: "breach" }).notes.at(-1),
    "За нарушение: сначала уведомите о нарушении и дайте 15 дн. на исправление.");
});
