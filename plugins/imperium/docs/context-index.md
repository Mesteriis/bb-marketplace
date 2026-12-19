# Индекс разделов, контрактов и владельцев (для адресной выдачи поручений)

Статус: проект на ревью (T013). Назначение — выдавать исполнителю **свои** секции, а не весь документ (инвариант 11, ТЗ R14, §17.3). Номера строк `technical-spec.md` относятся к ТЗ 1.2 (sha256 `de2b0e99…a90ec`; файл не менялся между `231abf35` и `d1315cae`); индекс сверен с принятой архитектурой `b051d0c9` и точечными правками `d1315cae`; после правки ТЗ или ADR индекс пересобирается.
Файлы вне этого индекса (инварианты, отчёты T001–T011) лежат в хранилище разработки; пути — в поручении конкретной задачи.

## 1. Как выдавать поручение

Поручение = `brief` (цель, критерии, ограничения) + ссылки на разделы ниже. Исполнитель читает только перечисленное и запрашивает недостающее адресно.

| Роль | Что читать | Чего не читать |
|---|---|---|
| Разработчик задачи `<ID>` | раздел задачи в `plans/<файл>.md` (только его `## <ID>`); ADR/контракты из его «Вход»; строки `acceptance-matrix.md`, содержащие `<ID>` (`grep -n "<ID>" acceptance-matrix.md`); инварианты | ТЗ целиком, чужие планы, `review-response.md`, донорские отчёты |
| QA задачи | раздел задачи (поля «Проверки», «Команда»); строки матрицы по `<ID>`; контракт, который проверяется | код исполнителя до написания независимых сценариев, отчёт исполнителя |
| Opus-ревью | раздел задачи; diff и тесты; ADR/контракт «Вход» (первоисточник ожидаемых значений); строки матрицы | переписка исполнителя |
| Интегратор | `plans/README.md` §2–§4; список ветвей задач; матрица в части затронутых строк | — |
| Fable (P10) | ТЗ целиком, `acceptance-matrix.md`, индекс доказательств, `plans/long-run.md`, `architecture/README.md` §4 | — |
| Аналитик архитектуры (правка ADR) | затронутый ADR/контракт; колонка «Основание» планов, где он назван (`grep -l "ADR-00NN" plans/`) | — |

## 2. Карта документов

| Документ | Содержимое | Владелец (кто правит) |
|---|---|---|
| `technical-spec.md` | ТЗ 1.2 | заказчик (изменение — только решением владельца) |
| `architecture/README.md` | состав, единая шкала уровней [К]/[Д]/[П], трассировка R→ADR (§3), блокеры AB1–AB9 и пункты `blocked_stand` (§4) | архитектор (T003) |
| `architecture/long-run-parameters.md` | структура `LongRunSpec`/`ClusterRunSpec`, условие входа в P3 | архитектор; значения — `plans/long-run.md` |
| `architecture/ADR-0001…0012` | решения | архитектор |
| `architecture/data-schema.md` | схема данных v1, словарь состояний §0 | архитектор; изменения — запросом |
| `architecture/contracts.md` | реестр контрактов C-*, **реестр идентификаторов тестов** (префиксы `ADR4:`, `ADR11:`) | архитектор |
| `architecture/review-response.md` | ответ на ревью T008/T006, T012/T014, T015 (§9) | архитектор |
| `cluster/protocol.md`, `cluster/threat-model.md` | протокол `imperium-fed/1`, угрозы | архитектор |
| `agent-profiles/{schema,permissions,assassinorum-template}.md` | профиль, права, шаблон Ассасинорум | архитектор |
| `bb-extensions.md` | предложения E1–E7 к BB core | решение владельца |
| `donors.md` | заимствования, `upstreams` | архитектор/P8-05 |
| `open-questions.md` | Q-01…Q-19; решения владельца D7, D9–D14 — `plans/README.md` §0 (закрыты Q-01, Q-03, Q-11, Q-19, Q-20) | владелец |
| `acceptance-matrix.md` | обязательства R→A, статусы | QA/приёмка; статусы — результатами |
| `plans/*.md`, `plans/README.md`, `plans/long-run.md` | планы задач, граф, параметры прогонов | аналитик планов |
| `context-index.md` | этот индекс | аналитик планов |

## 3. ТЗ: группы R и сценарии

Строки в `technical-spec.md` (коммит `231abf35`).

| Раздел | Строки | Основной ADR / документ | Пакеты планов |
|---|---|---|---|
| R01 Самостоятельный продукт | 23–35 | ADR-0001, ADR-0007, `donors.md` | P3A-01, P3A-02, P8-06 |
| R02 Зависимость от BB | 37–44 | ADR-0004, `bb-extensions.md` | P3C |
| §2 Архитектура, модули | 45–70 | ADR-0001, ADR-0002 | P3A |
| R03 Предметная модель | 74–109 | `data-schema.md`, ADR-0001 | P3A, P3D |
| R04 Вкладка и доски | 113–139 | ADR-0004 §3.2, `screens.md` §1–§3 | P4 |
| R05 Панель и треды | 125–139 | ADR-0004 §3, `bb-extensions.md` E1 | P4, P5, P31-13/14 |
| R06 Читаемость, русский | 141–157 | ADR-0006 §7 | P3A-08, P4-09 |
| R07 Специалисты, команды | 161–173 | `agent-profiles/schema.md` | P6A |
| R08 Команды и состояние | 177–187 | ADR-0006 | P3B, P5-02 |
| R09 Контракт продукта | 189–199 | `data-schema.md` §2 | P5 |
| R10 Главный тред | 201–207 | ADR-0003 §8 | P3D-06, P5-06/07 |
| R11 Диспетчер, передача | 211–227 | ADR-0003, ADR-0005 | P3D, P6B |
| R12 Комиссариат | 229–239 | ADR-0012 §1–§2 | P3D-07, P6B-06 |
| R13 Остановка, ресурсы | 241–253 | ADR-0003 §7, `protocol.md` §9 | P3D-05, P6B-04, P6B-09 |
| R14 Контекст | 257–273 | ADR-0012 §3, `data-schema.md` §5 | P7-01…P7-03 |
| R15 Знания | 275–281 | ADR-0012 §4 | P7-04 |
| R16 Приёмка | 285–301 | ADR-0012 §5, ADR-0011 | P7-05…P7-07 |
| R17 Наблюдаемость | 305–319 | `data-schema.md` §7, `protocol.md` §10 | P3A-05, P4-06, P6B-07 |
| R18 Транзакции | 323–331 | ADR-0003, ADR-0005, ADR-0002 | P3A-06, P3D |
| R19 Миграции, backup | 335–339 | ADR-0002 | P3A-04, P8-02…04, P8-09 |
| R20 Полномочия | 343–351 | ADR-0006, `threat-model.md`, ADR-0011 (§2.1 режимы П/Г, §5 `blocked_stand`) | P3B, P3C-08, P8-01 |
| R21 Одна логика | 353–359 | ADR-0006 | P3B-05, P3C-06 |
| R22 Аудит доноров | 363–375 | `donors.md` | P8-05 |
| R23 Upstream | 377–387 | `donors.md` §4 | P8-05 |
| R24 Установка | 391–401 | ADR-0004 §4 | P8-06…P8-08 |
| R25 Федерация, доверие | 407–435 | ADR-0008, `protocol.md` | P31-01…P31-05 |
| R26 Распределённые поручения | 437–473 | ADR-0003, ADR-0005 (§1а зеркала), `protocol.md` | P31-06…P31-15, P6B |
| R27 Конструктор | 477–517 | `agent-profiles/schema.md`, ADR-0010 | P6A-01…P6A-04, P6A-10/11 |
| R28 MCP | 519–539 | ADR-0009 | P6A-05…P6A-09 |
| R29 Ассасинорум | 543–557 | `assassinorum-template.md` | P6A-02, P6B-08 |
| §15 Этапы P0–P10 | 559–580 | — | `plans/README.md` §4 |
| §16 Матрица A01–A84 | 582–674 (таблица 588–674) | — | `acceptance-matrix.md` §3 |
| Длительные прогоны A46/A47, A38, A84 | 676–680 | — | `plans/long-run.md` |
| §17 Процесс (журнал, отчёт, экономия) | 682–737 | — | — |
| §18 Комплект сдачи | 739–754 | — | P8, P9, P10 |

## 4. Контракты: владелец и задачи

Из `architecture/contracts.md`; колонка «Задачи» — где контракт реализуется/тестируется по планам.

| Контракт | Модуль-владелец | Где описан | Задачи |
|---|---|---|---|
| C-DOM-1 состояния, переходы, инварианты | `domain` | `data-schema.md` §0, ADR-0003, ADR-0006 | P3A-03 |
| C-CMD-1 конверт и `Result` | `application` | ADR-0006 §1 | P3B-01 |
| C-PRM-1 словарь прав | `application` | `permissions.md` | P3B-02 |
| C-STO-1 схема и миграции | `storage` | ADR-0002, `data-schema.md` | P3A-04, P8-04 |
| C-EVT-1 журнал с хэш-цепочкой `prev_hash`/`hash` | `storage`, `observability` | `data-schema.md` §7 | P3A-05, P31-07 |
| C-OUT-1 outbox/inbox, порядок старта | `storage`, `orchestration` | ADR-0003 | P3A-06, P3D-01 |
| C-DSP-1 реестр dispatch | `orchestration`, `federation` | ADR-0005, `protocol.md` | P3D-02, P3D-03, P31-06 |
| C-PRT-1 протокол `imperium-fed/1` | `federation` | `protocol.md`, ADR-0008 | P31-02…P31-08 |
| C-ART-1 артефакты, пакет контекста, Git | `context` | `protocol.md` §8, `data-schema.md` §5 | P7-01, P7-02, P31-09, P31-10 |
| C-PRF-1 профиль и ревизия | `organization` | `schema.md` | P6A-01 |
| C-CAP-1 снимок возможностей, `SkillBinding` | `capabilities` | `protocol.md` §2.1, `schema.md` §3 | P6A-03, P31-05 |
| C-EAC-1 `EffectiveAgentConfig` | `capabilities` | ADR-0010 | P6A-04 |
| C-MCP-1 MCP | `mcp` | ADR-0009, `schema.md` §4 | P6A-05…P6A-09 |
| C-BBA-1 порты адаптера | `adapters/bb` | ADR-0004 | P3C-01…P3C-07 |
| C-BND-1 границы слоёв | `application` | ADR-0001, ADR-0007 | P3A-02 |
| C-ASR-1 (версия 3) уровни A0–A3 (A1 `attested`/`claimed`), режимы среды П/Г, `OwnerProof`, ключ владельца | `application` | ADR-0011 | P3B-03, P3B-06, P3C-08 |
| C-HLT-1 health | `observability` | ADR-0012 §1 | P3D-07 |
| C-SUP-1 правила комиссара | `supervision` | ADR-0012 §2 | P6B-06 |
| C-KNW-1 знания | `context` | ADR-0012 §4 | P7-04 |
| C-ASG-1 `SpecialAssignment` | `orchestration` | `assassinorum-template.md` | P6B-08 |
| C-EXP-1 экспорт/импорт | `storage`, `organization` | ADR-0002 §6, `schema.md` §7 | P8-03, P6A-11 |
| C-UPS-1 реестр upstream | `upstreams` | `donors.md` §4 | P8-05 |
| C-I18-1 строки и ключи | `ui`, `application` | ADR-0006 §7 | P3A-08 |

## 5. ADR → разделы и задачи

| ADR | Что решает | Читать разделы | Задачи |
|---|---|---|---|
| 0001 | модульный монолит, граф зависимостей | «Решение», «Граф» | P3A-02, P3D-01 |
| 0002 | БД только через хост, миграции, backup, экспорт, деинсталляция | §1–§8 | P3A-04, P3A-07, P8-02…P8-04, P8-09 |
| 0003 | outbox, сверка, fencing, остановка, смена штаба | §1–§8 | P3A-06, P3D-01, P3D-03…P3D-06 |
| 0004 | адаптер BB, поверхности B/U, результаты зонда §3.3 [П], источник и тесты по группам §3.4 (`tool_identity`), контрактные тесты (`ADR4:TL-1`, `ADR4:A-1…`) | §2–§5 | P3C-01…P3C-07, P4-01 |
| 0005 | реестр dispatch ID; §1а исключение треда-зеркала; §2а данные зонда | §1–§4 | P3D-02, P3D-03, P31-06 |
| 0006 | application services, права, `OwnerProof` в транспортах | §1–§7 | P3B-01…P3B-05 |
| 0007 | соответствие слоям `core/ui/adapters` | всё | P3A-02 |
| 0008 | транспорт федерации, идентичность узла | §1–§7 | P31-01…P31-04 |
| 0009 | MCP gateway, stdio, HTTP, grants | §1–§7 | P6A-05…P6A-09 |
| 0010 | сборка effective config | §1–§7 | P6A-03, P6A-04, P6A-11 |
| 0011 | уровни уверенности (A1 `attested`/`claimed`), режимы среды П/Г, `OwnerProof`, жизненный цикл ключа, остатки, тесты `ADR11:ASR-T1…T10`, пункты `blocked_stand` | §0, §1а, §2.1–§2.4, §3, §5 | P3B-03, P3B-06, P3C-08, P31-04, P31-11, P7-06, P7-07, P8-01 |
| 0012 | health, комиссар, измерение контекста, знания, применимость доказательств | §1–§5 | P3D-07, P6B-06, P7-03, P7-04, P7-05 |

## 6. Модули ТЗ §2 → владельцы и пакеты

| Модуль | Каталог | Пакет планов |
|---|---|---|
| `domain` | `src/core/domain/` | P3A |
| `application` | `src/core/application/` (включая `assurance/environment/`) | P3B |
| `storage` | `src/core/storage/` | P3A (+ `backup/`, `export/` — P8) |
| `organization` | `src/core/organization/` | P6A |
| `federation` | `src/core/federation/` | P3.1 |
| `capabilities` | `src/core/capabilities/` | P6A (+ `adapter-capability.ts` — P3C) |
| `mcp` | `src/core/mcp/` | P6A |
| `planning` | `src/core/planning/` | P5 |
| `orchestration` | `src/core/orchestration/` | P3D (диспетчер, dispatch, fencing, stop, coordinator), P6B (scheduler, assignment, handoff, quota, special, integration) |
| `context` | `src/core/context/` | P7 (`transfer/` — P3.1) |
| `quality` | `src/core/quality/` | P7 |
| `supervision` | `src/core/supervision/` | P6B |
| `observability` | `src/core/observability/` | P3D (`health/`), P6B (`attention/`) |
| `adapters/bb` | `src/adapters/bb/` | P3C и пакеты по префиксам файлов (`plans/README.md` §2.6) |
| `ui` | `src/ui/` | P4 и области P5, P6A, P6B, P7 |
| `upstreams` | `src/core/upstreams/` | P8 |

## 7. Блокеры и вопросы: где смотреть

| Что | Где | Какие задачи затрагивает |
|---|---|---|
| AB1–AB9 | `architecture/README.md` §4 | колонка «Причина блокировки» в `acceptance-matrix.md`; `plans/README.md` §5 |
| Q-01…Q-19 | `open-questions.md` (открыты: Q-02, Q-05, Q-18; остальные закрыты — `plans/README.md` §0) | то же |
| D7, D9–D14 | `plans/README.md` §0 | стенд D11, UI-проверки (D10), модельные схемы (D13), режим Г (D14) |
| E1–E7 | `bb-extensions.md` | P31-13, P31-14, P3C-05 |
| Риски интерфейса Р1–Р11 | хранилище разработки `T007/ui-risks.md` (не принято) | P4 |
| Зонд SDK | хранилище разработки `T009/sdk-probe-results.md` (не принято) | P3C |
| Рецепт стенда | хранилище разработки `T005/stand-recipe.md` | P3C-07, P31-15, `long-run.md` |

## 8. Пометки в матрице и планах

| Пометка | Где определена | Значение |
|---|---|---|
| `blocked_provider`, `blocked_ui`, `blocked_stand` (код `BS`) | `architecture/ADR-0011.md` §5; `acceptance-matrix.md` §1, §4 | приёмка пункта блокирована на стенде (a); нужен стенд (b) с режимом Г или явное решение владельца; результат `blocked`, требование не снято |
| `advisory` / `owner_secret` | ADR-0011 §0, §2.1 | уровень подтверждения владельца: режим П / режим Г |
| `attested` / `claimed` | ADR-0011 §1а, `permissions.md` §5а | достоверность идентичности A1 по провайдеру |
| `ПТУ-n` | `plans/README.md` §6 (решения T016) | предложение автора планов, требует утверждения |
| `ADR11:ASR-T1…T10`, `ADR4:TL-1`, `ADR4:*` | ADR-0011 §5; ADR-0004 §5 | имена контрактных тестов |

## 9. Правила обновления индекса

1. Правка ADR/контракта → обновить строки §4–§5 и колонку «Основание» затронутых задач; матрицу — только если изменилось обязательство.
2. Правка ТЗ → пересобрать §3 (строки), проверить, что все R01–R29 и A01–A84 на месте в матрице.
3. Новая задача плана → ID по схеме `<пакет>-NN`, строка в `plans/README.md` §8, обязательства — в матрице.
4. Индекс не содержит секретов, адресов и личных данных; ссылки на файлы хранилища — путями без значений.
