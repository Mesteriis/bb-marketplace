# Выпуск счетов autónomo, часть 1: справочники и время. План реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** владелец заводит в интерфейсе Ledger клиентов, проекты, договоры и ставки, а ноябрь 2026
(169 ч 32 мин из MacTower) раскладывается по двум проектам ITQuick и даёт расчёт месяца в EUR; документы
gestoría лежат в Ledger.

**Architecture:** реестр остаётся в `ledger_registry_records` (JSON-документы), схемы получают новые
необязательные поля и операцию правки. Привязка времени и расчёт месяца берут договор, проекты и
условия пересчёта из реестра, а не из `LEDGER_AUTONAME_CONFIG`. Архив документов это новый модуль со
своей таблицей; общий расход хранится в существующих таблицах расходов под служебным проектом.

**Tech Stack:** TypeScript, zod 4, React 19, SQLite через `bb.storage.database()`, `node:test`,
`@get-bb/plugin-sdk/testing` (`createFakePluginHost`).

**Spec:** `plugins/ledger/docs/specs/2026-12-02-autonomo-invoicing-design.md`

## Global Constraints

- Все пути ниже от `plugins/ledger/`. Команды запускать из этого каталога.
- `src/core` и `src/ui` без `@get-bb/*`, `node:*`, Electron, Tauri. `tests/architecture.test.ts` не ослаблять.
- После каждой задачи: `npm run check`. Перед сдачей части: `npm run build`.
- Новые поля схем реестра необязательные: записи боевой базы, созданные до правки, обязаны проходить разбор.
- Удаления записей реестра нет. Выпущенных или импортированных данных задачи не меняют.
- Тесты поведения сравнивают с числами и строками, записанными в тесте литералами.
- В фикстурах нет настоящих адресов, налоговых номеров и текстов писем.
- Проверки на стенде не вызывают системных окон macOS. Боевой профиль `~/.bb` не изменяется; приёмка
  идёт на копии профиля.
- Push, `bb plugin update` и запись в боевой Ledger только по слову владельца.
- Контур трудового договора (`contour: "employment"`) не меняется: его экраны и данные после части 1
  ведут себя как до неё.

## Отступления от проекта, принятые в плане

Их нужно показать владельцу при сдаче плана.

1. Ставка удержания IRPF, режим IVA и подпись предпринимателя переносятся в часть 2: до счёта и PDF их
   нечем проверить.
2. Правило пересчёта «курс вручную» переносится в часть 2. В части 1 работают «без пересчёта» и
   «курс ЦБ РФ с надбавкой».
3. IVA общих расходов сохраняется в расходе, но в квартальный пакет попадает в части 2: пакет сейчас
   привязан к одному проекту из серверного файла и пересобирается вместе со счетами.
4. Смена часового пояса учёта времени вступает в силу после перезапуска плагина.
5. Квартальный пакет, налоговые снимки и подключение к Jira остаются на серверном файле.

## Review Focus

1. Запись реестра боевой базы без новых полей (клиент только с `name`) открывается, правится и
   сохраняется без потери старых полей. Тест: задача 1.
2. Проект без связи с Jira не ломает привязку времени и экраны, где раньше всегда были
   `jiraInstance` и `jiraProjectKey`. Тесты: задачи 1 и 3.
3. У клиента два договора со ставкой на один проект и день: списание не привязывается молча к одному
   из них, а требует выбора. Тест: задача 3.
4. Договор трудового контура не получает расчёт месяца и счёт. Тест: задача 4.
5. Общий расход, у которого база плюс IVA не равны сумме, отклоняется. Тест: задача 7.

---

### Task 1: Новые поля реестра и правка записей

**Files:**
- Modify: `src/core/registry/model.ts`
- Modify: `src/adapters/bb/registry/store.ts`, `src/adapters/bb/registry/routes.ts`
- Modify: `src/ui/work/index.tsx:76-79` (строка проекта без Jira)
- Test: `tests/registry/registry.test.ts`

**Interfaces:**
- Produces (в `model.ts`):
  - `business`: добавлены необязательные `taxId` (строка 1–32), `address`, `bankName`, `iban`, `bic`
    (все `label`), `timeZone` (строка 1–64);
  - `client`: добавлены необязательные `legalName`, `address` (`label`), `country` (`/^[A-Z]{2}$/`),
    `taxId` (строка 1–32),
    `taxKind: "es_business" | "es_individual" | "eu_business" | "eu_individual" | "non_eu_business"`;
  - `project`: `jiraInstance` и `jiraProjectKey` необязательные; заданы оба или ни одного;
  - `contract`: добавлены необязательные `paymentTermDays` (целое 0–365), `importedArchive` (`id`),
    `conversion`:
    `{ kind: "none" } | { kind: "cbr_surcharge"; surcharge: string; source: string }`, где `surcharge`
    это десятичная строка рублей за евро (формат `decimal` из `core/billing/contracts.ts`);
  - `export const updateInput` — объединение схем `business | client | project | contract`;
  - `journalEntry.action` дополнен значением `"update"`.
- Produces (в `store.ts`): `update(actor: Actor | null, input: z.infer<typeof updateInput>): RegistryRecord`.
- Produces (в `routes.ts`): RPC `"registry.update": { input: updateInput, output: registryRecord }`.

- [ ] **Step 1: Написать падающие тесты** в `tests/registry/registry.test.ts`:

```ts
test("правка записи сохраняет связи и пишет журнал", async t => {
  // setup как в соседних тестах; завести business "self", client "acme" { name: "Acme" }
  const updated = await call("update", { kind: "client", id: "acme", businessId: "self", name: "Acme",
    legalName: "Acme Ltd", country: "DE", taxId: "DE000000000", taxKind: "eu_business" });
  assert.equal(updated.taxKind, "eu_business");
  await assert.rejects(call("update", { kind: "client", id: "acme", businessId: "other", name: "Acme" }),
    { code: "invalid" });
  await assert.rejects(call("update", { kind: "client", id: "missing", businessId: "self", name: "X" }),
    { code: "not_found" });
  const journal = await call("journal", {});
  assert.equal(journal.items.at(-1).action, "update");
  assert.equal(journal.items.at(-1).before.name, "Acme");
});

test("проект без Jira допустим, половина связи отклоняется", async t => {
  await add({ kind: "project", id: "consulting", clientId: "acme", name: "Консультации" });
  await add({ kind: "project", id: "audit", clientId: "acme", name: "Аудит" });
  await assert.rejects(add({ kind: "project", id: "bad", clientId: "acme", name: "X", jiraInstance: "jira" }));
});

test("архив импорта принадлежит одному договору", async t => {
  await add({ kind: "contract", id: "c1", clientId: "acme", reference: "C1", importedArchive: "mactower" });
  await assert.rejects(add({ kind: "contract", id: "c2", clientId: "acme", reference: "C2", importedArchive: "mactower" }),
    { code: "conflict" });
});
```

- [ ] **Step 2: Запустить и убедиться, что тесты падают**

Run: `node --disable-warning=ExperimentalWarning --test tests/registry/registry.test.ts`
Expected: FAIL, метод `registry.update` не зарегистрирован.

- [ ] **Step 3: Реализовать схемы, `update` и маршрут.** `update` выполняется в `registryTransaction`:
  запись должна существовать (`not_found`); поля `businessId` у клиента и `clientId` у проекта и
  договора менять нельзя (`invalid`); у проекта действует та же проверка дубля связи с Jira, что в
  `add`, без учёта самой записи; `importedArchive` уникален среди договоров (`conflict`) и в `add`, и
  в `update`; в журнал пишется действие `update` с прежним и новым телом. Доступ: `requireAccess(actor, kind, true)`.
  В `src/ui/work/index.tsx` строка проекта без Jira показывает подпись «Без Jira» и не рисует бейдж.

- [ ] **Step 4: Запустить тесты**

Run: `npm run check`
Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "Add editable registry profiles for Ledger clients"`

---

### Task 2: Формы справочников в интерфейсе

**Files:**
- Create: `src/ui/work/registry-forms/index.tsx` (формы предпринимателя, клиента, проекта, договора)
- Create: `src/ui/work/registry-forms/ids.ts`
- Modify: `src/ui/work/types.ts` (`RegistryOperations.update`), `src/ui/work/index.tsx`,
  `src/ui/work/contracts.tsx:188-198`
- Modify: адаптер, который собирает `RegistryOperations` (`src/adapters/bb/work-screen/`), чтобы он
  вызывал `registry.update`
- Test: `tests/ui-work/route.jsx`, `tests/ui-work/verify.mjs`; `tests/work-screen/adapter.test.ts`;
  новый `tests/ui-work/ids.test.ts`

**Interfaces:**
- Consumes: `updateInput`, RPC `registry.update` из задачи 1.
- Produces:
  - `RegistryOperations.update?: (input: z.infer<typeof updateInput>) => Promise<RegistryRecord>`;
  - `recordId(name: string, taken: ReadonlySet<string>): string` в `ids.ts`: транслитерация кириллицы
    в латиницу, нижний регистр, всё кроме `a-z0-9` заменяется на `-`, обрезка до 40 знаков, при
    совпадении добавляется `-2`, `-3`; для пустого результата основа `record`;
  - компоненты `BusinessForm`, `ClientForm`, `ProjectForm`, `ContractForm`: каждый принимает
    `{ value?: Record; operations: RegistryOperations; onDone(): void }` и работает на создание
    (без `value`) и на правку.

- [ ] **Step 1: Падающий тест `tests/ui-work/ids.test.ts`**

```ts
assert.equal(recordId("ITQuick Inc.", new Set()), "itquick-inc");
assert.equal(recordId("Золотая запись", new Set()), "zolotaya-zapis");
assert.equal(recordId("ITQuick Inc.", new Set(["itquick-inc"])), "itquick-inc-2");
assert.equal(recordId("!!!", new Set()), "record");
```

- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/ui-work/ids.test.ts`. Expected: FAIL, модуль не найден.

- [ ] **Step 3: Реализовать `ids.ts` и формы.** Поля форм повторяют схемы задачи 1. В форме договора
  правило пересчёта выбирается из двух вариантов: «Без пересчёта» и «Курс ЦБ РФ с надбавкой» (поля
  «Надбавка, ₽ за евро» и «Основание»). В форме клиента тип для налогов это список из пяти значений с
  русскими подписями: «Испания, компания или предприниматель», «Испания, частное лицо», «ЕС, компания
  с номером НДС», «ЕС, частное лицо», «Третья страна, компания». Ошибка сервера показывается через
  существующие `useMutation` и `Feedback`.

- [ ] **Step 4: Подключить формы к экранам.** Экран «Клиенты»: кнопки «Новый клиент», «Изменить
  клиента», «Новый проект», «Изменить проект» (кнопки видны при `registry.canEdit`); при пустом реестре
  вместо «В реестре пока нет клиентов.» показывается форма предпринимателя, затем форма клиента. Экран
  «Договоры»: кнопки «Новый договор» и «Изменить договор»; текст «Для выбранного клиента договоров
  пока нет.» остаётся и получает кнопку «Новый договор». После сохранения список перечитывается.

- [ ] **Step 5: Браузерная проверка.** Дополнить `tests/ui-work/route.jsx` и `verify.mjs` сценарием:
  пустой реестр → создан предприниматель → клиент → проект без Jira → договор с правилом «Курс ЦБ РФ с
  надбавкой 2» → правка названия клиента. Проверить ширины 1440 и 390, светлую и тёмную тему, фокус с
  клавиатуры по всем полям формы.

Run: `npm run check && node tests/ui-work/verify.mjs`
Expected: PASS, сценарий проходит на обеих ширинах.

- [ ] **Step 6: Commit** — `git commit -m "Add Ledger registry forms for clients and contracts"`

---

### Task 3: Привязка времени по реестру

**Files:**
- Modify: `src/adapters/bb/composition/time.ts:6-27`
- Modify: `server.ts:72-73` (вызов `resolveLedgerTarget`)
- Test: новый `tests/time/resolve.test.ts`

**Interfaces:**
- Consumes: проект без Jira и поля договора из задачи 1.
- Produces: `resolveLedgerTarget(registry: ReturnType<typeof createRegistryStore>, actor: Actor): ResolveTarget`
  (третий параметр `config` убран).

Правило: по ключу задачи `KEY-123` находятся проекты с `jiraProjectKey === "KEY"` (и тем же
`jiraInstance`, если он пришёл в запросе). Для каждого такого проекта берутся все договоры его
клиента, у которых `rateOn` на этот день возвращает ставку; каждая пара проект–договор даёт цель.
Если `taskId` не похож на ключ Jira и `jira` не задан, целями становятся проекты без Jira, у которых
есть ставка на день (`jira: null`, `taskId` из запроса).

- [ ] **Step 1: Падающий тест `tests/time/resolve.test.ts`.** Реестр: клиент `itq`, договоры `main` и
  `extra`, проекты `gold` (`jira`, `EDGR`), `be` (`jira`, `BUS`), `consulting` (без Jira). Ставки:
  `main`+`gold` с `2026-09-01`, `main`+`be` с `2026-05-01`, `main`+`consulting` с `2026-01-01`.

```ts
const resolve = resolveLedgerTarget(registry, owner);
assert.deepEqual(resolve({ day: "2026-11-10", jira: { instance: "jira", issueKey: "EDGR-7" } }), [
  { projectId: "gold", contractId: "main", taskId: "EDGR-7", jira: { instance: "jira", issueKey: "EDGR-7" } },
]);
assert.deepEqual(resolve({ day: "2026-08-10", jira: { instance: "jira", issueKey: "EDGR-7" } }), []);
assert.deepEqual(resolve({ day: "2026-11-10", taskId: "Созвон с клиентом" }), [
  { projectId: "consulting", contractId: "main", taskId: "Созвон с клиентом", jira: null },
]);
// после добавления ставки extra+gold с 2026-09-01:
assert.equal(resolve({ day: "2026-11-10", jira: { instance: "jira", issueKey: "EDGR-7" } }).length, 2);
```

- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/time/resolve.test.ts`. Expected: FAIL (сигнатура с `config`, пустой результат).
- [ ] **Step 3: Реализовать правило и поправить вызов в `server.ts`.**
- [ ] **Step 4: Проверить, что две цели не выбираются молча.** Добавить в `tests/time/rpc.test.ts`
  случай: списание Jira с двумя целями в `time.calendar` имеет `target: null` и `needsReview: true`.
  Run: `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "Resolve Ledger time targets from the registry"`

---

### Task 4: Расчёт месяца для любого договора autónomo

**Files:**
- Create: `src/adapters/bb/billing/policy.ts`
- Modify: `src/adapters/bb/billing/routes.ts:23-34,71-76,133-135,153,179-190`
- Modify: `src/core/billing/contracts.ts:112-118` (удалить литералы счёта №5 и схему отдельного RPC чтения счёта №5)
- Modify: `server.ts:121-124`
- Test: `tests/billing/rpc.test.ts`, `tests/billing/closing.test.ts`; новый `tests/billing/policy.test.ts`

**Interfaces:**
- Consumes: `contract.conversion` из задачи 1.
- Produces:
  - `contractPolicyFor(registry, actor: Actor, key: BillingKey): ContractPolicy | null` в `policy.ts`;
  - `BillingDependencies` без полей `contractId` и `policy`.

Правило `contractPolicyFor`: договор существует, его `conversion.kind === "cbr_surcharge"`, есть
версия договора с `startsOn` не позже последнего дня месяца (берётся версия с наибольшим `version`
среди подходящих). Результат: `{ contractId, versionId: version.id, source: version.source,
eurSurcharge: conversion.surcharge, surchargeSource: conversion.source, issuanceChannel: "Makosh Ledger" }`.
Иначе `null`.

Правило доступа в `routes.ts`: вместо сравнения с `deps.contractId` проверяется, что договор есть в
реестре и его настройки расчётов имеют `contour === "autonomo"`; иначе `forbidden` с текстом
«Расчёт месяца доступен только договорам autónomo.». Запрет на октябрь 2026 и отдельный RPC чтения счёта №5
удаляются: счёт №5 остаётся в архиве импортированных счетов.

- [ ] **Step 1: Падающий тест `tests/billing/policy.test.ts`**

```ts
// договор "main": conversion { kind: "cbr_surcharge", surcharge: "2", source: "Договор, п. 4.2" }
// версии: v1 id "main-v1" startsOn "2026-05-01" source "Договор от 01.05.2026";
//         v2 id "main-v2" startsOn "2026-12-01" source "Допсоглашение 1"
assert.deepEqual(contractPolicyFor(registry, owner, { contractId: "main", month: "2026-11" }), {
  contractId: "main", versionId: "main-v1", source: "Договор от 01.05.2026", eurSurcharge: "2",
  surchargeSource: "Договор, п. 4.2", issuanceChannel: "Makosh Ledger",
});
assert.equal(contractPolicyFor(registry, owner, { contractId: "main", month: "2026-12" })?.versionId, "main-v2");
assert.equal(contractPolicyFor(registry, owner, { contractId: "main", month: "2026-04" }), null);
assert.equal(contractPolicyFor(registry, owner, { contractId: "plain", month: "2026-11" }), null); // conversion none
```

- [ ] **Step 2: Падающие тесты в `tests/billing/rpc.test.ts`:** `billing.preview` для второго договора
  autónomo того же профиля возвращает расчёт (раньше `forbidden`); для договора с
  `contour: "employment"` отказ с кодом `forbidden`; `billing.preview` за `2026-10` больше не отвечает
  `conflict`. Существующие тесты, которые передавали `contractId` и `policy` в зависимости, перевести
  на записи реестра.
- [ ] **Step 3: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test "tests/billing/*.test.ts"`. Expected: FAIL.
- [ ] **Step 4: Реализовать `policy.ts`, правку `routes.ts`, `contracts.ts`, `server.ts`.**
- [ ] **Step 5: Run `npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit** — `git commit -m "Calculate Ledger months for any autonomo contract"`

---

### Task 5: Расчёт без пересчёта валюты

**Files:**
- Modify: `src/core/billing/calculation.ts`, `src/core/billing/contracts.ts`
- Modify: `src/adapters/bb/billing/routes.ts` (`preview`), `src/adapters/bb/billing/pdf.ts`
- Modify: `src/ui/billing-archive/month-close.ts`, `src/ui/billing-archive/invoices.ts` (показ расчёта)
- Test: `tests/billing/closing.test.ts`; новый `tests/billing/direct.test.ts`

**Interfaces:**
- Consumes: `contract.conversion.kind === "none"`, настройки расчётов договора (`settlement.currency`).
- Produces:
  - `calculateDirect(input: { month: string; contractId: string; versionId: string; currency: string;
    calendar: CalendarMonth; compensations: Compensation[] }, rateOn: RateLookup)` в `calculation.ts`;
    результат: `{ kind: "calculated_direct", month, contractId, versionId, currency,
    lines: { projectId, minor, rates, worklogs }[], compensations, servicesMinor, compensationMinor, totalMinor }`,
    суммы строками в минимальных единицах;
  - `calculation` в `contracts.ts` становится объединением по `kind`: прежний `"calculated"` и новый
    `"calculated_direct"`. Сохранённые версии прежнего вида продолжают разбираться.

Правило: ставка проекта обязана быть в валюте договора, иначе `invalid` с текстом «Ставка проекта
<id> задана не в валюте договора.». Сумма строки: секунды × ставка ÷ 3600 с округлением до ближайшей
минимальной единицы (половина вверх, как `rounded` в `calculation.ts`), суммируется по строке, а не
по списаниям. Компенсации при валюте договора EUR берутся из `eurMinor`; при другой валюте
компенсации отклоняются (`invalid`).

- [ ] **Step 1: Падающий тест `tests/billing/direct.test.ts`**

```ts
// ставка проекта "web": 4550 евроцентов в час (EUR); списания ноября: 3600 с, 5400 с, 1000 с
// 10000 с × 4550 ÷ 3600 = 12638,88… → 12639
const result = calculateDirect({ month: "2026-11", contractId: "es", versionId: "es-v1", currency: "EUR",
  calendar, compensations: [] }, rateOn);
assert.equal(result.kind, "calculated_direct");
assert.equal(result.lines[0].minor, "12639");
assert.equal(result.totalMinor, "12639");
// та же ставка в USD:
assert.throws(() => calculateDirect({ ...input }, usdRateOn), /не в валюте договора/);
```

- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/billing/direct.test.ts`. Expected: FAIL, `calculateDirect` не экспортируется.
- [ ] **Step 3: Реализовать `calculateDirect` и объединение схем.**
- [ ] **Step 4: Ветвление в `preview`.** Для `conversion.kind === "none"` курс не запрашивается;
  версия договора выбирается как в задаче 4. Договор без `conversion` отвечает `conflict` «В договоре
  не выбрано правило пересчёта валюты.» (заменяет прежнее «Условия договора не подтверждены.»).
  Добавить тест в `tests/billing/rpc.test.ts` на оба ответа.
- [ ] **Step 5: Показ.** Экран закрытия месяца и черновик PDF выводят расчёт без пересчёта: строки по
  проектам с суммой в валюте договора, без блока курса. Подпись «Invoice draft - ITQ» заменяется на
  «Invoice draft», подписи «Расчёт ITQ», «Выставить счёт ITQ», «Часы ITQ», «Учесть встречу ITQ»
  теряют «ITQ» (`month-close.ts:54`, `invoices.ts:66`, `operation-screens/index.ts:152-153`,
  `composition/workspace-activity.ts:68`, `pdf.ts:16`).
- [ ] **Step 6: Run `npm run check`.** Expected: PASS.
- [ ] **Step 7: Commit** — `git commit -m "Support same-currency month calculation in Ledger"`

---

### Task 6: Экраны и сводки без одного договора из файла

**Files:**
- Modify: `src/adapters/bb/reconciliation/accounting.ts` (`billing`, `invoiceArchive`, `reservedArchive`)
- Modify: `src/adapters/bb/composition/workspace-activity.ts:13,49-55`
- Modify: `server.ts:66,112,240`, `src/adapters/bb/app-shell/screens.tsx:22-25,64-71,192-210`
- Modify: `src/adapters/bb/composition/config.ts` (удалить `contractId`, `projectIds`, `policies`)
- Test: `tests/accounting-context/isolation.test.ts`, `tests/server/owner.test.ts`,
  `tests/app-shell/route.jsx`

**Interfaces:**
- Consumes: `contract.importedArchive` из задачи 1.
- Produces:
  - `accountingContext(db, registry, actor)` без параметров `billingContractId` и `archive`;
  - `invoiceArchive(scope: AccountingSelection): string | null` возвращает `importedArchive` договора
    из `scope`, если его контур `autonomo`, иначе `null`;
  - `registerWorkspaceActivity(owner, db, accounting, permitted)` без `contractId`: проверки месяца
    принимают договор из запроса;
  - ответ `workspace.registry` без поля `contractId`.

Поведение экранов «Закрытие месяца» и «Счета»: работают для выбранного договора, если его контур
autónomo; текст «Для выбранного договора нет расчёта ITQ.» заменяется на «Расчёт месяца доступен
договорам autónomo.» и показывается только для трудового контура. Если у клиента один договор, он
выбирается сам (как сейчас).

- [ ] **Step 1: Падающие тесты.** В `tests/accounting-context/isolation.test.ts`: два договора
  autónomo, у первого `importedArchive: "mactower"`; `invoiceArchive` первого возвращает `"mactower"`,
  второго `null`, трудового `null`. В `tests/server/owner.test.ts`: `workspace.registry` не содержит
  `contractId`; сервер стартует без `LEDGER_AUTONAME_CONFIG`, и `billing.preview` для договора из
  реестра не отвечает «Условия договора не подтверждены.».
- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/accounting-context/isolation.test.ts tests/server/owner.test.ts`. Expected: FAIL.
- [ ] **Step 3: Реализовать.** Все места, где использовался `config.contractId`, перечислены командой
  `grep -rn "contractId" server.ts src/adapters/bb/composition`; после правки
  `grep -rn "config\.contractId\|config\.projectIds\|config\.policy" server.ts src` ничего не находит.
  `config.billingProjectId`, `config.tax`, `config.calendar`, `config.jira`, `config.archive` остаются.
- [ ] **Step 4: Браузерная проверка `tests/app-shell/browser.mjs`:** клиент с двумя договорами
  autónomo, расчёт месяца открывается для каждого; у клиента с трудовым договором экран показывает
  новый текст. Run: `npm run check && node tests/app-shell/browser.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "Drop the single configured contract from Ledger screens"`

---

### Task 7: Общие расходы

**Files:**
- Modify: `src/core/expenses/contracts.ts` (схема `expense`)
- Modify: `src/core/registry/model.ts` не требуется: служебный проект не может совпасть с проектом реестра
- Modify: `src/adapters/bb/expenses/routes.ts` (доступ к служебному проекту), `server.ts` (функция `authorize` расходов)
- Modify: `src/ui/expense-reconciliation/expenses.ts`
- Test: `tests/expenses/expenses.test.ts`, `tests/ui-expense-reconciliation/verify.mjs`

**Interfaces:**
- Produces:
  - `export const generalExpenseProject = "_general"` в `core/expenses/contracts.ts`. Идентификатор
    проекта реестра обязан начинаться с буквы или цифры, поэтому совпадение невозможно;
  - `expense.vat?: { baseMinor: string; rate: "0" | "4" | "10" | "21"; vatMinor: string }`, суммы в
    минимальных единицах; при заданном `vat` действует проверка `baseMinor + vatMinor === minor`.

- [ ] **Step 1: Падающие тесты в `tests/expenses/expenses.test.ts`**

```ts
const pba = { projectId: "_general", id: "pba-26704188", supplier: "Gestoría", category: "accountant",
  date: "2026-10-31", minor: "8470", currency: "EUR", basis: "Абонентская плата за октябрь",
  vat: { baseMinor: "7000", rate: "21", vatMinor: "1470" } };
assert.deepEqual(await call("expense_save", pba), pba);
await assert.rejects(call("expense_save", { ...pba, id: "bad", vat: { baseMinor: "7000", rate: "21", vatMinor: "1400" } }),
  { code: "invalid" });
// expense_list для "_general" возвращает ровно этот один расход (форма ответа как у расходов проекта)
// расход проекта без vat сохраняется как раньше
```

- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/expenses/expenses.test.ts`. Expected: FAIL.
- [ ] **Step 3: Реализовать схему и доступ.** Служебный проект доступен владельцу с областью
  `expenses`; компенсации (`billing.preview`) общие расходы не принимают: `collect` отвечает
  `invalid` «Общий расход не компенсируется клиентом.». Добавить этот случай в `tests/billing/rpc.test.ts`.
- [ ] **Step 4: Интерфейс.** На экране «Расходы и компенсации» переключатель «Расходы проекта / Общие
  расходы»; он виден, когда клиент не выбран или выбран договор autónomo. В форме общего расхода поля
  «База», «Ставка IVA» (0, 4, 10, 21 %) и «IVA»; «IVA» подставляется как база × ставка с округлением
  до цента и остаётся редактируемым; «Сумма» равна базе плюс IVA. Блок компенсаций для общих расходов
  скрыт. Run: `npm run check && node tests/ui-expense-reconciliation/verify.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "Add general business expenses to Ledger"`

---

### Task 8: Архив документов autónomo

**Files:**
- Create: `src/core/documents/model.ts`
- Create: `src/adapters/bb/documents/store.ts`, `src/adapters/bb/documents/routes.ts`
- Create: `src/ui/documents/index.tsx`, `src/ui/documents/documents.css`
- Modify: `server.ts` (регистрация), `src/ui/shell/sections.ts` (раздел), `src/ui/theme/icons.ts`,
  `src/adapters/bb/app-shell/screens.tsx` и `index.ts` (экран)
- Modify: `PLUGIN_OVERVIEW.md`, `package.json` (`bb.description`, `description`), запись плагина в
  корневых `marketplace.json` и `.bb/plugins.json`
- Test: новый `tests/documents/documents.test.ts`, `tests/ui-documents/route.jsx`, `tests/ui-documents/verify.mjs`

**Interfaces:**
- Produces (в `core/documents/model.ts`):
  - `documentType = z.enum(["contract", "registration", "certificate", "letter", "reminder", "other"])`;
  - `documentInput`: `{ id, title, type, date, counterparty?, note?, name, contentBase64 }`, где `id`
    и `date` из `core/registry/model.ts`, `title` и `counterparty` до 500 знаков, `note` до 2000,
    файл до 5 МиБ, форматы PDF, JPEG, PNG, WebP, DOCX;
  - `document`: метаданные без содержимого плюс `contentType`, `sha256`, `bytes`, `addedAt`,
    `closedAt: string | null`;
  - RPC: `documents.add` (вход `documentInput`, выход `document`), `documents.list` (вход
    `{ query?: string; includeClosed?: boolean; after?: string }`, выход `{ items: document[]; next: string | null }`),
    `documents.file` (вход `{ id }`, выход `{ contentBase64 }`), `documents.close` (вход `{ id }`,
    выход `document`).
- Таблица `ledger_documents (id TEXT PRIMARY KEY, details TEXT NOT NULL CHECK(json_valid(details)), bytes BLOB NOT NULL) STRICT`.
- Область доступа: `archive`, только владелец.

- [ ] **Step 1: Падающий тест `tests/documents/documents.test.ts`**

```ts
const pdf = Buffer.from("%PDF-1.4\n%test\n").toString("base64");
const added = await call("documents.add", { id: "reminder-1", title: "Напоминание об оплате 1", type: "reminder",
  date: "2026-10-26", counterparty: "Gestoría", name: "Reminder.pdf", contentBase64: pdf });
assert.equal(added.bytes, 15);
assert.equal(added.closedAt, null);
assert.equal((await call("documents.file", { id: "reminder-1" })).contentBase64, pdf);
assert.equal((await call("documents.list", { query: "напоминание" })).items.length, 1);
assert.equal((await call("documents.list", { query: "договор" })).items.length, 0);
await assert.rejects(call("documents.add", { ...same, id: "reminder-1" }), { code: "conflict" });
await assert.rejects(call("documents.add", { ...same, id: "exe", name: "a.exe", contentBase64: Buffer.from("MZ").toString("base64") }),
  { code: "invalid" });
await call("documents.close", { id: "reminder-1" });
assert.equal((await call("documents.list", {})).items.length, 0);
assert.equal((await call("documents.list", { includeClosed: true })).items.length, 1);
assert.equal((await call("documents.file", { id: "reminder-1" })).contentBase64, pdf); // файл не удалён
```

- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/documents/documents.test.ts`. Expected: FAIL, модуль не найден.
- [ ] **Step 3: Реализовать модель, хранилище, маршруты.** Формат определяется по содержимому файла,
  а не по имени (PDF, JPEG, PNG, WebP по сигнатурам, как `expenses/original-format.ts`; DOCX как
  ZIP с записью `word/document.xml`). Поиск без учёта регистра по названию, контрагенту и заметке.
  Чтение файла сверяет размер и SHA-256.
- [ ] **Step 4: Экран «Документы».** Раздел в группе «Документы» после «Договоры», `id: "documents"`.
  Список: название, тип, дата, контрагент; поиск; «Загрузить документ» (форма с полями модели);
  «Скачать»; «Убрать из списка» с подтверждением; переключатель «Показывать убранные». Экран виден,
  когда клиент не выбран или выбран договор autónomo; для трудового договора показывает «Архив
  относится к деятельности autónomo.». Оформление по токенам темы BB, как соседние экраны.
- [ ] **Step 5: Браузерная проверка `tests/ui-documents/verify.mjs`** на 1440 и 390, обе темы:
  загрузка, поиск, скачивание, скрытие. Затем манифесты.
  Run: `npm run check && node tests/ui-documents/verify.mjs && node ../../scripts/check-manifests.mjs`
  Expected: PASS.
- [ ] **Step 6: Commit** — `git commit -m "Add the autonomo document archive to Ledger"`

---

### Task 9: Настройки предпринимателя и часовой пояс

**Files:**
- Modify: `app.tsx:131-155` (раздел настроек)
- Create: `src/ui/settings/index.tsx`
- Modify: `server.ts:72` (часовой пояс из реестра)
- Test: `tests/server/owner.test.ts`, новый `tests/ui-settings/route.jsx` и `verify.mjs`

**Interfaces:**
- Consumes: `business.timeZone` и `BusinessForm` из задач 1 и 2.
- Produces: `ledgerTimeZone(registry, actor): string` в `src/adapters/bb/composition/time.ts`.

Правило `ledgerTimeZone`: берётся `timeZone` предпринимателя, у которого есть хотя бы один договор с
контуром autónomo; если такой предприниматель один и поле задано и `Intl.DateTimeFormat` принимает
значение, возвращается оно; во всех остальных случаях `"Europe/Moscow"`.

- [ ] **Step 1: Падающий тест** в `tests/server/owner.test.ts`: без поля `timeZone` результат
  `"Europe/Moscow"`; с `timeZone: "Europe/Madrid"` результат `"Europe/Madrid"`; с `timeZone: "Mars/Olympus"`
  результат `"Europe/Moscow"`.
- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/server/owner.test.ts`. Expected: FAIL.
- [ ] **Step 3: Реализовать `ledgerTimeZone`** и использовать его в `server.ts` вместо литерала.
- [ ] **Step 4: Раздел настроек.** Вместо справочного текста: форма предпринимателя (`BusinessForm`)
  с полем «Часовой пояс учёта времени» и подписью «Изменение вступит в силу после перезапуска
  плагина.»; ниже свёрнутый блок «Серверные переменные» с прежним списком. Браузерная проверка: поля
  сохраняются и читаются после перезагрузки страницы.
  Run: `npm run check && node tests/ui-settings/verify.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "Move Ledger business settings into the interface"`

---

### Task 10: Наполнение и приёмка на копии профиля

**Files:**
- Create: `tools/part1-load/run.ts`, `tools/part1-load/README.md`
- Test: `tests/part1-load/load.test.ts`

**Interfaces:**
- Consumes: RPC `registry.add`, `registry.update`, `expense_save`, `expense_original_upload`,
  `documents.add` из задач 1, 7, 8.
- Produces: `run.ts --server <origin> --input <файл.json> --documents <каталог> [--apply]`. Без
  `--apply` печатает, что будет создано и что уже есть, и ничего не пишет. Повторный запуск с
  `--apply` ничего не дублирует. Адрес сервера принимается только вида `http://127.0.0.1:<порт>`.

Входной файл владельца не коммитится и хранит реальные данные: предприниматель, клиент ITQuick Inc.,
проекты `EDGR` («Золотая запись») и `BUS` (BE) с `jiraInstance: "itq"`, договор с правилом «курс ЦБ РФ
с надбавкой 2», `importedArchive: "mactower"`, ставки (BE 2900 ₽, «Золотая запись» 3200 ₽ с
`2026-09-01`), счета PBA 25701104 (254,10 €: база 210,00, IVA 44,10) и 26704188 (84,70 €: база 70,00,
IVA 14,70) как общие расходы с оригиналами, два напоминания и предложение услуг как документы.
Идентификаторы существующих в боевой базе клиента и договора ITQuick скрипт берёт из
`workspace.registry` и правит их, а не создаёт вторые.

- [ ] **Step 1: Падающий тест `tests/part1-load/load.test.ts`** на синтетическом входе: сухой прогон
  ничего не пишет; `--apply` создаёт 2 проекта, 2 ставки, 2 расхода, 3 документа; второй `--apply`
  создаёт 0 записей; адрес `http://example.org` отклоняется до первого запроса.
- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --disable-warning=ExperimentalWarning --test tests/part1-load/load.test.ts`. Expected: FAIL.
- [ ] **Step 3: Реализовать `run.ts`.**
- [ ] **Step 4: Приёмка на копии профиля.** Снять копию `~/.bb` в каталог хранилища треда, поднять на
  ней стенд BB с локальной сборкой плагина, подготовить входной файл, выполнить сухой прогон и
  `--apply`. Открытые вопросы владельца (ставка `EDGR` за июль и август 2026, дата начала ставки BE)
  должны быть закрыты до этого шага; без них ноябрь всё равно считается, а ранние месяцы нет.
  Проверить в браузере и записать в отчёт:
  - «Время и встречи», ноябрь 2026: 610 320 с всего (169 ч 32 мин), из них «Золотая запись»
    584 520 с в 68 списаниях и BE 25 800 с в 17 списаниях; ни одной записи «требует проверки» из-за
    отсутствия проекта;
  - «Закрытие месяца», ноябрь 2026: расчёт в EUR с курсом ЦБ РФ на последний рабочий день ноября и
    надбавкой 2 ₽; строки в рублях: «Золотая запись» 519 573,33 ₽ (584 520 с по 3200 ₽), BE
    20 783,33 ₽ (25 800 с по 2900 ₽), всего 540 356,66 ₽;
  - «Клиенты» и «Договоры»: правка названия клиента и добавление ставки из интерфейса;
  - «Расходы и компенсации» → «Общие расходы»: два счёта PBA с оригиналами, IVA 44,10 и 14,70;
  - «Документы»: три документа скачиваются, SHA-256 совпадает с файлами в исходной папке;
  - клиент АО «ЭКОС»: трудовой договор и 9 расчётных листков на месте, экраны ведут себя как до правки.
- [ ] **Step 5: Сборка и манифесты.**
  Run: `npm run check && npm run build && node ../../scripts/check-manifests.mjs`
  Expected: PASS, сборка без ошибок.
- [ ] **Step 6: Commit** — `git commit -m "Add the Ledger part one loader and acceptance notes"`

После задачи 10: показать владельцу отчёт приёмки. Слияние в `main`, отправка и установка в боевой BB,
запуск `run.ts --apply` на боевом профиле выполняются только по его слову.
