import assert from "node:assert/strict";
import { test } from "node:test";
import { clientFacts, clientRows, projectRows } from "../../src/ui/work/clients-model.ts";

const records = [
  { kind: "business", id: "biz", name: "Тестовый предприниматель" },
  { kind: "client", id: "alfa", businessId: "biz", name: "Альфа", legalName: "Альфа ООО", address: "Улица, 1",
    country: "ES", taxId: "B00000000", taxKind: "es_business" },
  { kind: "client", id: "beta", businessId: "biz", name: "Бета" },
  { kind: "client", id: "gamma", businessId: "biz", name: "Гамма", country: "RU" },
  { kind: "project", id: "p1", clientId: "alfa", name: "Первый", jiraInstance: "itq", jiraProjectKey: "ONE" },
  { kind: "project", id: "p2", clientId: "alfa", name: "Второй" },
  { kind: "project", id: "p3", clientId: "gamma", name: "Третий" },
  { kind: "settlement", id: "s1", clientId: "alfa", contractId: "c1", contour: "autonomo", currency: "EUR", accountId: "a1" },
  { kind: "settlement", id: "s2", clientId: "gamma", contractId: "c2", contour: "employment", currency: "RUB", accountId: "a2" },
  { kind: "settlement", id: "s3", clientId: "gamma", contractId: "c3", contour: "autonomo", currency: "EUR", accountId: "a3" },
] as const;

test("список клиентов: название, контур по расчётам договоров, страна и число проектов", () => {
  assert.deepEqual(clientRows(records), [
    { id: "alfa", name: "Альфа", contour: "Autónomo", country: "ES", projects: "2 проекта" },
    { id: "beta", name: "Бета", contour: "Контур не задан", country: "—", projects: "Нет проектов" },
    { id: "gamma", name: "Гамма", contour: "Autónomo, трудовой", country: "RU", projects: "1 проект" },
  ]);
});

test("реквизиты клиента подписью и значением; пустые поля не показываются", () => {
  assert.deepEqual(clientFacts(records, records[1]), [
    { label: "Предприниматель", value: "Тестовый предприниматель" },
    { label: "Юридическое название", value: "Альфа ООО" },
    { label: "Адрес", value: "Улица, 1" },
    { label: "Страна", value: "ES" },
    { label: "Налоговый номер", value: "B00000000" },
    { label: "Тип для налогов", value: "Испания, компания или предприниматель" },
  ]);
  assert.deepEqual(clientFacts(records, records[2]), [{ label: "Предприниматель", value: "Тестовый предприниматель" }]);
});

test("проекты клиента: ключ Jira и подключение, без Jira — прочерк", () => {
  assert.deepEqual(projectRows(records, "alfa"), [
    { id: "p1", name: "Первый", key: "ONE", connection: "itq" },
    { id: "p2", name: "Второй", key: "—", connection: "Без Jira" },
  ]);
});
