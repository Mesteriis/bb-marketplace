# Схема данных v1

Статус: предложено · Требования: R03, R09, R11, R14–R19, R25–R29 · Владелец контракта C-STO-1: `storage`; владельцы таблиц — указанные модули · Решение о хранении: ADR-0002.

Соглашения:
- Идентификаторы: `id TEXT PRIMARY KEY` — ULID (сортируются по времени, генерирует порт `Ids`). Кластерно-уникальные ID (`dispatch_id`, `command_id`, `correlation_id`) — UUIDv7. ID BB-объектов (тред, проект) **никогда** не хранятся без `node_id`: колонка-пара `*_node_id` + `*_local_id` (внутренне `BBRef`, ТЗ R25).
- Время: `INTEGER` мс UTC. Для кластерных записей — `source_ts` (часы источника) и `received_ts` (часы получателя); порядок определяет `origin_seq`, не часы (R17, R26).
- Каждая изменяемая сущность: `rev INTEGER NOT NULL DEFAULT 1`; обновление условное по `rev` (ADR-0002 §2).
- Удалённые во внешней системе объекты не удаляют строки Империума (ссылка-заместитель; перехват удаления треда — экспериментальный hook `thread.delete_finalize`, `BB:docs/api_to_audit.md:1161-1167`, решение в плане адаптера, M-09): колонки **`ref_state TEXT NOT NULL DEFAULT 'ok' CHECK (ref_state IN ('ok','unavailable','replaced'))` и `ref_note TEXT`** (R03 «ссылка-заместитель», R03-05) **входят в миграцию `0001`** в пяти таблицах с BB-ссылками: `project_binding`, `coordinator_session`, `execution_attempt`, `remote_dispatch`, `evidence`. Смысл: `ok` — объект на месте; `unavailable` — объект удалён/недоступен в BB (строка, история и доказательства сохранены, `ref_note` — причина и время); `replaced` — ссылка **перепривязана** к другому объекту BB (прежняя пара `*_node_id`/`*_id` записывается в `ref_note`). Перепривязку выполняет **команда владельца** (`project.bind` — P4-03 для проектов, навигация к тредам — P4-08 для тредов), не автоматика; событие BB `thread.deleted`/`project`-удаление ставит только `unavailable` (P3C-03). Это единственное утверждение о ссылках-заместителях; прежняя оговорка §0a.6 о «будущей minor-правке» снята (колонки в v1).
- `phase`, `availability`, `execution_state` — три разные колонки (R03); значения — **единый машинный словарь §0**; русские подписи — только в `i18n` (источник подписей и подсказок — глоссарий T007, не источник значений).
- **Внешних ключей (`FOREIGN KEY`) нет:** ссылочную целостность проверяет домен; удаление объекта ничего не каскадирует (R03, данные федерации приходят не по порядку).
- Колонки `created_at/updated_at/created_by` есть у всех таблиц и ниже не повторяются.

## 0. Единый машинный словарь состояний (согласован с глоссарием T007; расхождения решены здесь)

Источник значений — **эта таблица**. Глоссарий T007 задаёт подписи/пояснения и совпадает по ID; добавленное Империумом отмечено «+».

| Колонка | Значения |
|---|---|
| `task.phase` | `inbox`, `analysis`, `ready`, `work`, `review`, `accepted`, `archived`, `cancelled` (`archived` и `cancelled` — **не успех**, по умолчанию скрыты фильтром) |
| `task.availability` | `runnable`, `blocked`, `waiting_decision`, `needs_context`, `paused`, `unknown` |
| `execution_attempt.execution_state` | `none`, `queued`, `dispatching`, `running`, `awaiting_input`, `stop_requested`, `stopped` (+, остановка подтверждена), `finished` (заявление `DONE`, не приёмка), `failed_agent`, `failed_infra`, `lost`, `unknown` (+, исход создания/запуска неопределён: ADR-0005), `superseded` |
| `task.block_reason` (обязательна при `availability≠runnable`; множества по значениям `availability` — §0a.3) | `dependency_open`, `decision_pending`, `context_missing`, `no_executor`, `node_unreachable`, `node_incompatible`, `node_draining`, `model_unavailable`, `skill_missing`, `mcp_tool_missing`, `auth_expired`, `budget_exceeded`, `paused_by_owner` (пауза с `OwnerProof`), `paused_unverified` (пауза A0 с `claimed_thread`; снимает **A2 либо тот же субъект с тем же `claimed_thread` при A1 `attested`**; координатор и комиссар чужую паузу не снимают (`permissions.md` §5б)), `unknown_attempt_state` (≡ `reconciliation_required`, прежнее имя снято), `acceptance_pending`, `controller_unavailable`, `policy_denied`; + `config_violation`, `enforcement_unavailable`, `node_quarantined`, `approval_required` (ADR-0011), `write_scope_conflict`, `safe_mode` |
| `evidence.level` | `claimed`, `found_in_code`, `verified_by_run`, `unverified` (глоссарий §2); результат проверки — отдельная колонка `result` ∈ `pass|fail|not_run|blocked|inconclusive` |
| `event.confidence` | `observed`, `reported`, `reconciled`, `inferred`, `coalesced` |

Соответствие прежних значений из ADR-0003/0005 новому словарю: `created→queued`, `waiting→awaiting_input`, `stopping→stop_requested`, `succeeded→finished`, `failed→failed_agent|failed_infra`, `abandoned→superseded`. Ярлыки R06 («В работе», «Ожидает решения», «Заблокировано», «Нужен контекст», «Проверка не выполнена», «Готов к приёмке») — **вычисляются** из комбинации колонок, а не хранятся (T007 §1.3).

## 0a. Допустимые переходы автоматов домена (C-DOM-1 версия 1; T039)

Источник допустимых переходов — **эта таблица**. Тест `domain.transitions.test` копирует её **литералом** (не вычисляет из кода); все остальные пары запрещены (`transition_denied`), проверяется полным перебором пар (from,to) словаря. Добавить переход можно только вместе с тестом и **minor**-версией C-DOM-1; удалить переход — только как **major** (контракт `contracts.md`). Конечные состояния помечены «—».

Автоматы домена: `task.phase`, `execution_state`, `assignment.state`, `handoff.state`. `task.availability` автоматом **не является** (см. п.3).

### 0a.1. `task.phase`

| from | допустимые to | основание |
|---|---|---|
| `inbox` | `analysis`, `cancelled`, `archived` | ТЗ R03 (жизненный цикл); `archived`/`cancelled` — не успех (ТЗ стр. 119, §0) |
| `analysis` | `ready`, `inbox` (откат неразобранного), `cancelled`, `archived` | ТЗ R03; R08 |
| `ready` | `work`, `analysis`, `cancelled`, `archived` | ТЗ R03; `analysis` — пересмотр до старта (R08 `plan_revision`) |
| `work` | `review`, `ready` (переназначение/недоступный исполнитель, ADR-0003 §6), `analysis` (только после применённого `change_request`, ТЗ R08), `cancelled` | ТЗ R03, R08; ADR-0003 §6–§7 |
| `review` | `accepted`, `work` (возврат на доработку — **новой попыткой/этапом**, ТЗ стр. 105; не цикл зависимостей), `analysis` (только после применённого `change_request`), `cancelled` | ТЗ R03 стр. 105, R08; ADR-0006 §4 |
| `accepted` | `archived` | ТЗ R03; `accepted → work` запрещён (негативная проверка карточки) |
| `archived` | — | глоссарий T007 §1.1 |
| `cancelled` | — | глоссарий T007 §1.1; ADR-0003 §7 `cancel_task` |

Литерал для теста: `inbox:[analysis,cancelled,archived]; analysis:[ready,inbox,cancelled,archived]; ready:[work,analysis,cancelled,archived]; work:[review,ready,analysis,cancelled]; review:[accepted,work,analysis,cancelled]; accepted:[archived]; archived:[]; cancelled:[]`. Что `review→ready` и `work→archived` запрещены, закреплено перебором.

Предусловия переходов `work→analysis`, `review→analysis` (после применённого `change_request`) и `review→work` (новая попытка) — §0a.7 №5–№6.

### 0a.2. `execution_attempt.execution_state`

| from | допустимые to | основание |
|---|---|---|
| `none` | `queued` | §0 (`none` — попытки ещё нет; `created→queued`) |
| `queued` | `dispatching`, `stop_requested`, `superseded` | ADR-0005 §1 п.3, ADR-0003 §7; `queued → unknown` **запрещён**: правило момента перехода (п. §0a.7 №1) — до `dispatching` внешнего эффекта нет; при сверке (ADR-0003 §3 п.2) `queued` остаётся `queued` |
| `dispatching` | `running`, `unknown`, `failed_infra`, `stop_requested`, `lost`, `stopped`, `superseded` | ADR-0005 §1 п.5 (`ModelMismatch` → `stopped`, **обязательно**), §2; ADR-0003 §3, §4 |
| `running` | `awaiting_input`, `finished`, `failed_agent`, `failed_infra`, `lost`, `stop_requested`, `unknown`, `stopped`, `superseded` | ADR-0005 §1 п.5 (`ModelMismatch` после привязки; подтверждённая внешняя остановка); ADR-0003 §3 п.2, §6 |
| `awaiting_input` | `running`, `stop_requested`, `lost`, `unknown`, `failed_agent`, `failed_infra`, `stopped`, `superseded` | ADR-0003 §3 п.2 (безопасный режим: нетерминальное → `unknown`); §6а |
| `stop_requested` | `stopped`, `lost`, `unknown`, `finished`, `failed_agent`, `failed_infra`, `superseded` | ADR-0003 §7 (гонка остановки, «остановка не подтверждена») |
| `lost` | `running`, `awaiting_input`, `finished`, `failed_agent`, `failed_infra`, `stopped`, `unknown`, `superseded` | ADR-0003 §3 п.4, §6а (участник вернулся и доложил состояние — перехода через `unknown` не требуется; путь через `unknown` остаётся допустимым) |
| `unknown` | `dispatching` (повтор после `absent_confirmed`, **один раз**, тот же `dispatch_id`), `running`, `awaiting_input`, `finished`, `failed_agent`, `failed_infra`, `lost`, `stopped`, `superseded` | ADR-0005 §2 п.3–п.5; ADR-0003 §4 |
| `stopped`, `finished`, `failed_agent`, `failed_infra`, `superseded` | — | исход попытки **не затирается**: замена попытки выражена `task.current_attempt_id` (ADR-0003 §5); `superseded` ставится только нетерминальной попытке; поздний результат хранится как `late` (ADR-0003 §5); различие `failed_agent`/`failed_infra` нужно R17 |

Литерал для теста: `none:[queued]; queued:[dispatching,stop_requested,superseded]; dispatching:[running,unknown,failed_infra,stop_requested,lost,stopped,superseded]; running:[awaiting_input,finished,failed_agent,failed_infra,lost,stop_requested,unknown,stopped,superseded]; awaiting_input:[running,stop_requested,lost,unknown,failed_agent,failed_infra,stopped,superseded]; stop_requested:[stopped,lost,unknown,finished,failed_agent,failed_infra,superseded]; lost:[running,awaiting_input,finished,failed_agent,failed_infra,stopped,unknown,superseded]; unknown:[dispatching,running,awaiting_input,finished,failed_agent,failed_infra,lost,stopped,superseded]; stopped:[]; finished:[]; failed_agent:[]; failed_infra:[]; superseded:[]`.

Все самопереходы (`X→X`) запрещены: повторная доставка того же перехода — no-op уровня `application`/`command_log` (R18), вызывающий код отсекает её **до** вызова `transition*`. Условия, которых таблица не выражает, перечислены в §0a.7 (столбец «предусловие» с модулем-проверяющим и задачей плана).

### 0a.3. `task.availability` и `block_reason` (не автомат)

`availability` — отдельная колонка, **переходы между её значениями не ограничиваются** (любое значение допустимо из любого), потому что она пересчитывается из причин блокировки, а не проходит этапы. Ограничена только **согласованность пары** `(availability, block_reason)`; проверяет `validateTaskAvailability`, а `TaskSchema` вызывает её (`superRefine`):

| `availability` | `block_reason` |
|---|---|
| `runnable` | пусто (NULL) |
| `blocked` | одно из: `dependency_open`, `no_executor`, `node_unreachable`, `node_incompatible`, `node_draining`, `model_unavailable`, `skill_missing`, `mcp_tool_missing`, `auth_expired`, `budget_exceeded`, `controller_unavailable`, `policy_denied`, `config_violation`, `enforcement_unavailable`, `node_quarantined`, `write_scope_conflict` |
| `waiting_decision` | `decision_pending`, `approval_required`, `acceptance_pending` |
| `needs_context` | `context_missing` |
| `paused` | `paused_by_owner`, `paused_unverified` (кто снимает — `permissions.md` §5б) |
| `unknown` | `unknown_attempt_state`, `safe_mode` |

Пауза хранится как `availability=paused` **вместе** с причиной `paused_*` (причина определяет, кто вправе её снять). 16 + 3 + 1 + 2 + 2 = 24 причины — все значения словаря §0, каждое ровно в одной строке. Сторожевой тест: объединение множеств равно `BLOCK_REASONS`, пересечений нет. Источник: ADR-0006 §4а; ADR-0005 §2 п.5; `permissions.md` §5б; ТЗ A19.

**Несколько одновременных причин и пауза (T047, N-03).** У задачи одна колонка `block_reason`, поэтому действуют два правила:
1. **Пауза не снимается пересчётом.** Автоматический пересчёт `availability`/`block_reason` (планировщик, сверка, закрытие зависимости, смена узла) **не пишет** в задачу, у которой `availability=paused` (`paused_by_owner` или `paused_unverified`); в том числе `dependency_open`, `safe_mode`, `node_quarantined` не заменяют причину паузы. Пауза ставится и снимается **только командой** по `permissions.md` §5б (`paused_by_owner` — владелец с `OwnerProof`; `paused_unverified` — A2 либо тот же субъект с тем же `claimed_thread` при A1 `attested`); комиссар, координатор и пересчёт её не снимают (ТЗ R12, R13, A19; ADR-0003 §7; `paused_by_owner` снимает только владелец с `OwnerProof`, ADR-0011; `paused_unverified` — по §5б, как указано ниже). Причины под паузой не теряются: при снятии паузы пересчёт выполняется заново по фактам, а не по сохранённой записи.
2. **Старшинство при пересчёте** (первая подходящая группа записывается; внутри группы — по порядку перечисления §0a.3): `unknown` (`unknown_attempt_state`, `safe_mode`) › `waiting_decision` (`approval_required`, `decision_pending`, `acceptance_pending`) › `blocked` › `needs_context`. `paused` стоит выше всех, но выставляется только командой (п.1).
Проверяет модуль `planning` (пересчёт доступности) — P6B-01 (тест «пересчёт не меняет `paused`») и `application` — P3B-04 (команды паузы и возобновления).

### 0a.4. `assignment.state`

| from | допустимые to | основание |
|---|---|---|
| `offered` | `accepted`, `withdrawn`, `superseded` | ADR-0006 §4; ТЗ R03 (один живой владелец) |
| `accepted` | `active`, `withdrawn`, `superseded` | ТЗ R11 |
| `active` | `completed`, `withdrawn`, `superseded` | ТЗ R11; ADR-0003 §6 |
| `completed`, `withdrawn`, `superseded` | — | ТЗ R03 |

Литерал: `offered:[accepted,withdrawn,superseded]; accepted:[active,withdrawn,superseded]; active:[completed,withdrawn,superseded]; completed:[]; withdrawn:[]; superseded:[]`.

### 0a.5. `handoff.state`

| from | допустимые to | основание |
|---|---|---|
| `awaiting_acceptance` | `accepted`, `unavailable`, `failed` | ТЗ R11, A43 (повторы не создают второго владельца) |
| `unavailable` | `awaiting_acceptance`, `failed` | ТЗ A43 |
| `accepted`, `failed` | — | ТЗ A43 |

Литерал: `awaiting_acceptance:[accepted,unavailable,failed]; unavailable:[awaiting_acceptance,failed]; accepted:[]; failed:[]`.

### 0a.6. Схемы сущностей `domain` (F-08)

`domain` владеет сущностями `task`, `task_dependency`, `execution_attempt`, `assignment`, `handoff`; схемы остальных таблиц — у модулей-владельцев (§1–§8). Схема содержит **все колонки** §2–§3 соответствующей таблицы с нужной обязательностью; значения словарей — только из §0 (общие константы `vocab.ts`). Тесты: на каждую схему (1) позитивный — полная корректная запись; (2) негативный — значение вне словаря отвергается (по одному на каждое поле со словарём); (3) пропуск обязательной колонки отвергается; (4) `TaskSchema`: пара `(availability, block_reason)` вне §0a.3 отвергается. (5) **Пустая строка** в необязательном текстовом поле-ссылке (`task.parent_id`, `current_assignment_id`, `current_attempt_id`, `*_node_id`/`*_id` пар `BBRef`, `block_reason`) **недопустима**: «нет значения» — только `null`/отсутствие; `""` и строка из пробелов отвергаются (выжившая мутация QA N55); пара `*_node_id`/`*_local_id` — обе заданы или обе `null`; лишние ключи отвергаются. **Добавление колонки в DDL §2–§3 — одновременная правка схемы `domain` и minor C-DOM-1**; колонки `ref_state`/`ref_note` в `execution_attempt` входят в `0001` и в схему `domain` (C-DOM-1 1.1, правку делает P3A-04 одной строкой схемы по явной записи карточки); колонки `INTEGER 0/1` (`late`, `side_effecting`…) схема принимает как `boolean`, отображение `0/1 ↔ boolean` — обязанность адаптера хранения (P3A-04), проверка — его тест.

### 0a.7. Предусловия переходов (столбец «предусловие»)

Таблицы §0a.1–§0a.5 задают только допустимость пары. Переходы с предусловием разрешены **только** при его выполнении; домен предусловие не проверяет (у него нет данных), проверяет указанный модуль, а тест закреплён в указанной задаче плана.

| № | Переход | Предусловие | Проверяет модуль | Задача плана (тест) |
|---|---|---|---|---|
| 1 | `queued→dispatching` | записывается **в той же транзакции**, что и outbox-намерение запуска (локальный `spawn` или отправка поручения участнику, ADR-0003 §1 п.3–5); пока намерения нет, внешнего эффекта нет, поэтому `queued→unknown` запрещён | `orchestration` (диспетчер) | P3D-01 |
| 2 | `unknown→dispatching` | только после сверки: `remote_dispatch.state=absent_confirmed` (ADR-0005 §2 п.4–5; ступени `unknown→absent_confirmed→spawning` записываются в одной транзакции, T343 R-03; тред-подделка с нашим `originPluginId` блокирует переход, п.4); поручение не пишущее (`side_effecting=0`) с `retry_on_absence`; **один раз**, тот же `dispatch_id`; слепой повтор запрещён (ТЗ R18) | `orchestration` (сверка) | P3D-03 |
| 3 | **создание новой попытки** пишущей задачи (смена `task.current_attempt_id`) и `→superseded` из `dispatching`, `running`, `awaiting_input`, `stop_requested`, `lost`, `unknown` | пока прежняя попытка не **доказанно остановлена**, действует одно из (а)/(б)/(в) ADR-0003 §6 (`canReassignSideEffecting`): (а) есть запись подтверждения остановки (`event.confidence ∈ observed, reported, reconciled`: статус треда `idle/stopped/failed` от участника после reconnect, либо тред удалён/архивирован и участник отозван); (б) изолированная область записи; (в) `Decision` владельца с текстом риска. **Терминальное состояние, выставленное по таймауту (`confidence=inferred`: `lost/unknown/stop_requested/dispatching → failed_infra/failed_agent`), доказательством не является и охрану не снимает**; только по timeout запрещено (A60, ТЗ R18, R26). Охрана стоит на **создании попытки**, а не на ребре `superseded`. Для не пишущих — политика `reassign_on_timeout` | `orchestration` | P3D-04 |
| 4 | `→stopped` из `dispatching`/`running`/`awaiting_input`/`stop_requested`/`lost`/`unknown` | `ModelMismatch` (ADR-0005 §1 п.5) либо **подтверждённая** остановка (исход `confirmed`, `confidence ∈ observed, reported, reconciled`); исходы `stopping`/`unconfirmed` оставляют `stop_requested`; по таймауту `stopped` не ставится (только `failed_*` с `inferred`, см. №3) | `orchestration` | P3D-02, P3D-05 |
| 5 | `work→analysis`, `review→analysis` | применён `change_request` (`state=applied`, ТЗ R08, `plan_revision`) | `planning` / `application` (операция применения изменения) | P3B-04 |
| 6 | `review→work` | возврат на доработку оформляется **новой попыткой/этапом**, а не циклом зависимостей (ТЗ стр. 105) | `application` (операции задач) | P3B-04 |
| 7 | `work→ready` | переназначение/недоступный исполнитель (ADR-0003 §6); текущее назначение снято; **для пишущей задачи со снятой, но не доказанно остановленной попыткой — только по №3**, иначе следующий запуск не создаст новую попытку | `orchestration` | P3D-04 |
| 8 | паузы `paused_*` | только командой §5б; пересчёт паузу не снимает (§0a.3) | `application`, `planning` | P3B-04, P6B-01 |

Повторное применение того же перехода — no-op до вызова `transition*` (см. начало §0a). Любое изменение предусловия — правка этого раздела вместе с тестом в указанной задаче.

## 0b. Подписи статусов (C-I18-1; T040)

Русские тексты подписей — `glossary.md` (подписи), значения — §0/§0a. Машинное значение при смене локали не меняется.

### 0b.1. Словари, для которых обязана существовать подпись (литерал для теста полноты каталога)

| Ключевое пространство | Значения (все, ровно) |
|---|---|
| `status.phase` (8) | `inbox`, `analysis`, `ready`, `work`, `review`, `accepted`, `archived`, `cancelled` |
| `status.availability` (6) | `runnable`, `blocked`, `waiting_decision`, `needs_context`, `paused`, `unknown` |
| `status.execution` (13) | `none`, `queued`, `dispatching`, `running`, `awaiting_input`, `stop_requested`, `stopped`, `finished`, `failed_agent`, `failed_infra`, `lost`, `unknown`, `superseded` |
| `status.blockReason` (24) | `dependency_open`, `decision_pending`, `context_missing`, `no_executor`, `node_unreachable`, `node_incompatible`, `node_draining`, `model_unavailable`, `skill_missing`, `mcp_tool_missing`, `auth_expired`, `budget_exceeded`, `paused_by_owner`, `paused_unverified`, `unknown_attempt_state`, `acceptance_pending`, `controller_unavailable`, `policy_denied`, `config_violation`, `enforcement_unavailable`, `node_quarantined`, `approval_required`, `write_scope_conflict`, `safe_mode` |
| `status.evidenceLevel` (4) | `claimed`, `found_in_code`, `verified_by_run`, `unverified` |
| `status.evidenceResult` (5) | `pass`, `fail`, `not_run`, `blocked`, `inconclusive` |
| `status.eventConfidence` (5) | `observed`, `reported`, `reconciled`, `inferred`, `coalesced` |
| ярлыки R06 (6, тексты) | «В работе», «Ожидает решения», «Заблокировано», «Нужен контекст», «Проверка не выполнена», «Готов к приёмке»; служебные: «Состояние неизвестно», «Связь потеряна», «Приостановлена» (имена ключей — решение кода, тексты сверяются с этим литералом) |

Тест полноты сверяет каталог с этим перечнем **литералом** (не вычисляет его из `vocab.ts`): каждому значению соответствует ровно одна подпись, лишних нет; значения из словаря, которого нет в каталоге, — ошибка с именем значения (не исключение при отрисовке). Добавление значения в §0 без строки здесь и подписи в `glossary.md` — нарушение C-I18-1.

### 0b.2. Ярлык статуса задачи — порядок приоритета (первое выполненное условие)

Вход `statusLabel`: `phase`, `availability`, `block_reason`, `execution_state` **текущей попытки** (`none`, если попыток нет), `review_complete`, `evidence_complete`.

1. `availability=unknown` **или** `execution_state=unknown` → «Состояние неизвестно». Ярлык «В работе» при неизвестном состоянии запрещён (ТЗ R06, R17: потеря связи не показывается как актуальное наблюдение).
2. `execution_state=lost` → «Связь потеряна». Время последнего подтверждённого состояния показывает карточка/баннер потери связи (P4-02, R06-10), не ярлык: у `statusLabel` времени на входе нет.
3. `availability=paused` → подпись причины `paused_by_owner` или `paused_unverified` (§0a.3 гарантирует причину); без причины — «Приостановлена».
4. `availability=blocked` → «Заблокировано».
5. `phase=review` и `block_reason=acceptance_pending` → «Проверка не выполнена».
6. `availability=waiting_decision` → «Ожидает решения».
7. `availability=needs_context` → «Нужен контекст».
8. `execution_state=running` → «В работе».
9. `phase=review` → «Готов к приёмке», если `review_complete ∧ evidence_complete`, иначе «Проверка не выполнена».
10. Иначе — подпись `phase`.

Причина блокировки (`block_reason`) показывается рядом с ярлыком всегда; состояние попытки (`execution_state`) — отдельным значком (глоссарий §1), ярлык его не заменяет. Тест — таблица пар «вход → ожидаемая подпись» литералами по каждому пункту, включая `availability=unknown`+`running` → «Состояние неизвестно», `paused`+`running` → подпись паузы, `blocked`+`running` → «Заблокировано».

### 0b.3. Признаки `review_complete` и `evidence_complete`

Это **не колонки** и не поля схемы. Их вычисляет модуль `quality` и отдаёт в проекции карточки; UI их сам не выводит.
- `review_complete` — **последняя** запись независимой проверки (`review.verify`, P7-06) по **текущей попытке/ревизии** задачи имеет `result=pass` и выдана субъектом, **не равным автору** (по `identity`, ADR-0006 §4). Запись по прежней попытке не считается: после `review.reject` и новой попытки признак `false`, пока нет нового `pass`. Это **не** запись приёмки (`acceptance`): приёмка переводит задачу в `accepted`, признак нужен до неё; определять через приёмку — круг.
- `evidence_complete` — по **каждому** обязательному критерию задачи есть `evidence` уровня `verified_by_run` с `result=pass` и `applicability=current` (P7-05). **Единый предикат**: `quality` экспортирует один `evidence_complete(task)`, им пользуются и ярлык, и **ворота приёмки P7-06** — второго определения «достаточно доказательств» нет. **У задачи без обязательных критериев `evidence_complete=false`**, а P7-06 отказывает кодом `acceptance_requires_criteria` с русской причиной «У задачи нет обязательных критериев приёмки»; для родителя интеграционная проверка (A30) — обязательный критерий (инвариант 9: пустая истина не доказательство).
- **Пока P7-05/P7-06 не приняты, проекция отдаёт оба признака `false`** (карточка review показывает «Проверка не выполнена», «Готов к приёмке» невозможен); временные булевы входы `statusLabel` — именно эти два признака, переименования не требуется. Замена: проекция карточки от `quality` (P7-05 даёт `evidence_complete`, P7-06 — `review_complete`); сигнатура `statusLabel` не меняется.

Замечание к п.10 §0b.2: при `availability=runnable` состояния попытки `failed_agent`, `failed_infra`, `awaiting_input`, `stop_requested`, `stopped` ярлык не меняют (подпись этапа); они видны **отдельным значком попытки** (глоссарий §1), его наличие проверяет P4-04 (R17: ошибки и ожидание видны отдельно).

## 1. Ядро кластера и узлы (модуль `federation`)

| Таблица | Ключевые колонки | Инварианты |
|---|---|---|
| `meta` | `key PK, value` — `schema_version`, `instance_uuid`, `cluster_id`, `node_id`, `role`, `persist_gen` (счётчик поколения; зеркало в `bb.storage.kv`, ADR-0002 §5), `backup_*`, `restored_from`, `key_state` (`ok|key_missing`), **`journal_verified_seq:<origin_node_id>`** (точка проверки журнала: `{seq, hash}`; пишет монитор P3D-07 через `saveJournalCheckpoints`, T160) | `instance_uuid` создаётся один раз |
| `cluster` | `cluster_id PK`, `epoch INTEGER` (текущая эпоха управления), `controller_node_id`, `state` (`active|transferring|frozen`) | один активный controller на `cluster_id`; `epoch` растёт строго монотонно |
| `epoch_history` | `epoch PK`, `controller_node_id`, `started_at`, `reason`, `revoked_prev` | запись добавляется, не меняется |
| `cluster_node` | `node_id PK` (наш UUID), `cluster_id`, `role` (`controller|participant`), `key_fingerprint`, `identity_pubkey`, `instance_uuid`, `endpoint` (без секретов), `protocol_min/max`, `imperium_version`, `bb_version`, `sdk_version`, `admission` (`pending|admitted|draining|revoked|quarantined`), `scopes_json`, `last_seen_ts`, `link_state` (`up|degraded|down|unknown`), `credential_ref` | `UNIQUE(cluster_id, key_fingerprint)` где `admission IN ('admitted','draining')`; URL и `serverId` не ключи (S-01) |
| `node_capability_snapshot` | `id PK`, `node_id`, `version INTEGER`, `taken_at`, `fresh_until`, `payload_json`, `payload_hash` | последний по `version` — актуальный; хранится история |
| `lease` | `node_id PK`, `lease_id`, `epoch`, `granted_at`, `ttl_ms`, `renewed_seq` | на controller: выдача; на participant: полученный lease и локальный монотонный отсчёт (не хранится как абсолютное время) |
| `project` | `id PK`, `name`, `kind` | логический проект организации |
| `project_binding` | `id PK`, `project_id`, `node_id`, `bb_project_id`, `source_ref` (remote URL нормализованный), `base_commit`, `git_transport` (`shared_remote|bundle|patch`, протокол §8.2), `repo_identity_hash`, `state` | `UNIQUE(node_id, bb_project_id)`; несколько привязок на проект разрешены только после проверки `repo_identity_hash` и доступного `base_commit` |

## 2. Требования, кампании, задачи (модули `planning`, `domain`)

| Таблица | Ключевые колонки | Инварианты |
|---|---|---|
| `campaign` | `id`, `project_id?`, `title`, `goal`, `lead_profile_id`, `state` (`draft|active|paused|completed|cancelled`), `contract_rev_id`, `limits_json` | после `completed` новые назначения запрещены (R13) |
| `coordinator_session` | `id`, `campaign_id`, `generation INTEGER`, `thread_node_id`, `thread_id`, `state` (`active|retired|failed`), `retired_reason` | `UNIQUE(campaign_id) WHERE state='active'`; новый активный требует `generation = max+1` (R10) |
| `product_contract_revision` | `id`, `campaign_id`, `rev_no`, `purpose`, `scope_json`, `exclusions_json`, `acceptance_json`, `status` (`draft|accepted|superseded`), `accepted_by_decision_id` | неизменяемы после `accepted` |
| `requirement` | `id`, `campaign_id`, `code` (например `R18`), `text`, `status` (`active|withdrawn`), `contract_rev_id` | «не удалять обязательные требования» (R09): удаление только `withdrawn` + `Decision` |
| `requirement_link` | `requirement_id`, `task_id?`, `evidence_id?`, `kind` | много-ко-многим |
| `change_request` | `id`, `campaign_id`, `source_command_id`, `kind` (`discussion|proposal|directive`), `state` (`received|analyzing|awaiting_decision|applied|rejected|clarifying`), `impact_json`, `decision_id?`, `applied_contract_rev_id?` | различает обсуждение/предложение/приказ (R08, A10) |
| `task` | `id`, `campaign_id`, `project_id`, `parent_id?`, `title`, `phase`, `availability` (§0), `block_reason` (§0), `current_assignment_id?`, `current_attempt_id?`, `priority`, `plan_rev` | подзадачи (`parent_id`) ≠ зависимости; `current_attempt_id` один (R03) |
| `task_dependency` | `task_id`, `depends_on_task_id`, `kind` | цикл отклоняется доменной функцией до записи; SQL-ограничения от цикла нет (A15) |
| `plan_revision` | `id`, `campaign_id`, `rev_no`, `change_request_id?`, `diff_json` | версия плана с ссылкой на изменение ТЗ |
| `decision` | `id`, `campaign_id`, `kind`, `subject_json`, `basis`, `authorized_by` (`user|policy:<id>`), `affected_json`, `decided_at` | журнал решений (R03, R17) |
| `question` | `id`, `campaign_id`, `addressee`, `text`, `options_json`, `recommendation`, `blocks_json` (задачи), `status` (`open`, `answered`, `expired`, `superseded`; `superseded` — вопрос снят системой, потому что причина устранилась, T380 S-03), `expires_policy` | **без** автосогласия по таймауту для опасных (R17) |

## 3. Назначения и исполнение (модули `orchestration`, `federation`)

```sql
assignment(
  id TEXT PK, task_id, profile_revision_id, assignee_node_id, assignee_host_id,   -- host NULL допустим только при server-placed (ADR-0004 §3)
  context_bundle_id, authority_json, offline_policy_json, budget_json,
  state TEXT,            -- offered|accepted|active|completed|withdrawn|superseded
  retry_on_absence INTEGER,  -- см. ADR-0005
  side_effecting INTEGER,    -- пишущее поручение
  epoch INTEGER, rev INTEGER);
handoff(
  id, task_id, from_assignment_id, to_assignment_id, reason, task_rev, result_ref,
  context_bundle_id, expected_outputs_json, acceptance_conditions_json,
  state TEXT  -- awaiting_acceptance|accepted|unavailable|failed
  );
execution_attempt(
  id TEXT PK, task_id, assignment_id, attempt_no INTEGER, node_id, host_id,
  thread_node_id, thread_id,            -- NULL до bound
  provider_id, model, reasoning_level,   -- фактически запрошенные явно (ADR-0004)
  environment_json, base_commit, head_commit,
  fence_epoch INTEGER, fence_attempt INTEGER,   -- кортеж, сравнение по числам (M-01); epoch попытки = fence_epoch (M-08)
  effective_config_id,
  execution_state TEXT,   -- словарь §0 (none|queued|dispatching|running|awaiting_input|stop_requested|stopped|finished|failed_agent|failed_infra|lost|unknown|superseded)
  late INTEGER DEFAULT 0, -- результат пришёл после смены владельца
  UNIQUE(task_id, attempt_no));
remote_dispatch(
  dispatch_id TEXT PK,                   -- UUIDv7
  cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash,
  side TEXT,   -- controller|executor
  state TEXT,  -- intent|delivered|registered|spawning|bound|unknown|absent_confirmed|rejected|duplicate_fenced|terminal
  thread_node_id, thread_id, last_error_code, settled_at, rev);
```
Инварианты: частичный уникальный индекс `assignment(task_id) WHERE state IN ('offered','accepted','active')` — у задачи один живой владелец; `remote_dispatch(attempt_id, side)` уникален; `dispatch_id` уникален по кластеру.

## 4. Профили и конфигурация (модули `organization`, `capabilities`, `mcp`) — подробности `../agent-profiles/schema.md`

`agent_profile`, `agent_profile_revision` (неизменяема после `published`), `team`, `team_membership`, `skill_binding`, `mcp_connection`, `mcp_binding`, `tool_grant`, `effective_agent_config` (снимок + hash + `requested_json` + `observed_json` + `diff_json`), `permission_grant`, `special_assignment` (диагностический пакет Ассасинорум).

## 5. Контекст, артефакты, знания (модуль `context`)

| Таблица | Колонки | Заметки |
|---|---|---|
| `context_bundle` | `id`, `task_id`, `assignment_id?`, `contract_rev_id`, `manifest_hash`, `size_bytes`, `state` (`current|stale`) | `stale` при смене контракта (R14, A11) |
| `context_bundle_item` | `bundle_id`, `kind` (`brief|requirement|contract|decision|artifact|file|doc`), `source_uri`, `version`, `commit`, `hash` (три необязательные колонки; по виду источника заполняется нужная), `scope`, `author`, `access`, `included` (`inline|by_ref`) | что включено/по ссылке/устарело — видно в UI поручения |
| `artifact` | `id`, `project_id`, `task_id?`, `owner_node_id`, `kind`, `revision`, `sha256`, `size`, `author`, `scope`, `pinned_by_release` | тела — вне БД |
| `artifact_availability` | `artifact_id`, `node_id`, `state` (`absent|downloading|present|corrupt`), `verified_at` | кэш по (scope, hash); чужой проект по одному hash не читает |
| `knowledge_item` | `id`, `scope`, `kind`, `statement`, `status` (`proposed|verified|stale|revoked`), `current_rev`, `valid_until?`, `sdk_scope?`, `revoked_at` | ADR-0012 §4 (R15) |
| `knowledge_revision` | `id`, `item_id`, `rev_no`, `statement`, `source`, `source_version`, `observed_at`, `status`, `author`, `change_reason` | неизменяема; история ревизий |
| `knowledge_link` | `item_id`, `task_id?`, `requirement_id?`, `context_bundle_id?`, `kind` | ссылки из задач |
| `context_measure` | `id`, `attempt_id`, `bundle_id`, `items_inline`, `items_by_ref`, `bytes_inline`, `instruction_chars`, `tool_schema_bytes`, `dedupe_hits`, `usage_json` (снимок `threads.context`), `rotation_of?`, `at` | измерение, ротация (ADR-0012 §3) |

## 6. Качество и выпуск (модуль `quality`)

`criterion` (критерии как данные, версия, `changed_by` ≠ автор задачи), `evidence` (`task_id`, `level`, `applicability` (`current|needs_review|reaffirmed|superseded`), `applicability_reason`, `superseded_by`, `covers_paths_json`, `env_fingerprint`, `requirement_ids_json`, `contract_rev_id`, `source_commit`, `test_version`, `artifact_hash`, `node_id`, `thread_node_id`, `thread_id` (пара, не `thread_ref`), `profile_rev_ids`, `effective_config_hash`, `environment_json`, `command`, `started_at`, `finished_at`, `result` ∈ `pass|fail|not_run|blocked|inconclusive`, `log_ref`, `executor`, `limits`), `acceptance` (`task_id`, `by_identity`, `result`, **CHECK** `by_identity <> task author identity` проверяется доменом, не только SQL), `release_candidate` (`version`, `commit`, `artifacts_json`, `matrix_json`, `state`), `release_candidate_evidence`.

## 7. Журнал, outbox, inbox (модуль `storage`)

```sql
event(                      -- journal: добавляется, не меняется
  seq INTEGER PRIMARY KEY AUTOINCREMENT,           -- локальный порядок
  id TEXT UNIQUE, origin_node_id TEXT, origin_seq INTEGER, source_ts INTEGER, received_ts INTEGER,
  confidence TEXT,   -- observed|reported|reconciled|inferred|coalesced
  prev_hash TEXT, hash TEXT,   -- хэш-цепочка журнала (Q-12, принято для v1): hash = SHA-256(canonical({prev_hash, id, origin_node_id, origin_seq, action, entity_refs, payload})); цепочка **по источнику** (origin_node_id), prev_hash = hash предыдущей записи этого источника, у первой — фиксированная константа; проверка — при старте и по расписанию, расхождение → health `down` для журнала и событие `journal.tamper_suspected`
  -- **canonical (T141, M-1):** JSON по RFC 8785 (JCS): ключи по кодовым единицам UTF-16, без пробелов, числа и строки — сериализация ECMAScript; допустимы только простые объекты (прототип `Object.prototype` или `null`), массивы, строки, конечные числа, `true|false|null` (`Date`, `Map`, `Set`, экземпляры классов — ошибка записи); `undefined` у **ключа объекта** пропускается (семантика JSON/JCS для отсутствующего члена; `{a:undefined,b:1}` → `{"b":1}`), `undefined` в массиве и на верхнем уровне — `payload_not_canonical` (T160, N-2: правится код `hash-chain.ts`, схема остаётся); отсутствующий `payload` → `null`; вход SHA-256 — UTF-8; константа первой записи — 64 символа `0`; `entity_refs` — массив `{type, id, rev}` (`type`, `id` — непустые строки, `rev` — целое ≥ 0)
  actor_json, action, reason, permission_json, command_id, correlation_id, causation_id,
  entity_refs_json,  -- [{type,id,rev}]
  result TEXT, payload_json,
  UNIQUE(origin_node_id, origin_seq));

command_log(command_id TEXT PK, actor_json, name, expected_rev, outcome_json, created_at);  -- дедуп команд (R08, A09)

outbox(
  id TEXT PK, kind TEXT, target_node_id TEXT, effect_class TEXT,   -- read|idempotent|mutating
  payload_json, dedupe_key TEXT UNIQUE, correlation_id, causation_id,
  fence_epoch INTEGER, fence_attempt INTEGER, state TEXT,  -- pending|inflight|done|unknown|failed|cancelled
  attempts INTEGER, next_at INTEGER, last_error, created_at, completed_at);

inbox(
  id TEXT PK, source TEXT,             -- 'bb' | 'node:<id>'
  source_key TEXT,                     -- node:<origin_node_id>:<origin_seq> | bb:<kind>:<threadId>:<observedRev> (правило observedRev — C-PORTS-1 1.1, `contracts.md`)
  payload_json, received_ts, processed_at, result,
  UNIQUE(source, source_key));
```
**`node_key` (T257, F-5; миграция `0101`, P31-01).** Открытые ключи **своего** узла (приватного материала нет, ADR-0008 §2, D6; в экспорт как секрет не входит):
```
node_key(
  fingerprint TEXT NOT NULL PRIMARY KEY CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),  -- SHA-256 hex, нижний регистр
  node_id TEXT NOT NULL CHECK (length(node_id) = 36 AND node_id NOT GLOB '*[^0-9a-f-]*'),    -- UUIDv4 (ADR-0008 §2)
  public_key TEXT NOT NULL CHECK (length(public_key) = 64 AND public_key NOT GLOB '*[^0-9a-f]*'),    -- Ed25519, 32 байта hex
  state TEXT NOT NULL CHECK (state IN ('active','retired')),
  created_at INTEGER NOT NULL, retired_at INTEGER NULL,
  created_by TEXT NOT NULL);                           -- аудит
CREATE UNIQUE INDEX node_key_active ON node_key(node_id) WHERE state = 'active';
```
Строка `retired` не активируется повторно. Ключ создаётся только при полном отсутствии признаков прежней идентичности (ни одной строки `node_key`, `meta.role='standalone'`, нет своей строки `cluster_node`) либо у standalone без членства (ADR-0002 §5).
**`adapter_capability` (T229, ревью P3C-05 R-02/R-04; миграция `0010`, карточка P3A-09).** Результат безопасного зонда и приёма событий; одна строка на (узел, поверхность):
```
adapter_capability(
  node_id TEXT NOT NULL CHECK (length(node_id) > 0),
  surface TEXT NOT NULL CHECK (length(surface) > 0),   -- B1…B22 | U1…U6 | B5/<имя события>
  available INTEGER NULL CHECK (available IN (0,1)),   -- NULL = «зондом не проверяется»
  detail TEXT NOT NULL CHECK (detail IN ('found','found_partial','absent','accepted','host_rejected','probe_failed','not_probed','client_reported')),
  probed_at INTEGER NOT NULL, sdk_version TEXT NULL,
  PRIMARY KEY (node_id, surface));
```
Единая схема поверхностей: `B1…B22`, `U1…U6` (ADR-0004 §3) и **`B5/<имя события>`** (адаптер событий P3C-03 пишет по строке на каждое из 16 имён: принято хостом или отказ). Формат `surface` проверяет одна `CapabilityRowSchema` (`src/core/ports/capability-row.ts`, P3C-05c; C-PORTS-1 1.4); `available` схема принимает как `0`/`1` (строка БД) или булево и возвращает булево/`null`, иные значения отвергаются; P3C-03 использует её же вместо собственного `CapabilityRecord`. **Закрытый перечень `detail` (T325, п.5):** `found` — поверхность найдена (`available=1`); `found_partial` — найдена частично (`available=1`, часть членов отсутствует); `absent` — отсутствует (`0`); `accepted` — хост принял имя события (`B5/<имя>`, `1`); `host_rejected` — хост отказал в имени (`0`); `probe_failed` — проверка не удалась исключением (`NULL`); `not_probed` — зондом не проверяется (`NULL`); `client_reported` — строка `U1…U6`, отчёт клиента (P4-01b; `0`/`1`). **`detail` обязателен (T380, ревью P3A-09 R-01):** столбец `NOT NULL` с `CHECK` на восемь кодов в DDL (миграция замораживается замком); поверхность, которую зонд не проверяет, пишется как **`available = NULL`, `detail = 'not_probed'`**; код записывает **писатель** (зонд P3C-05b, адаптер событий P3C-03b, клиентский отчёт P4-01b) в `CapabilityRow`, а `storage` ничего не выводит: NULL в `detail` и коды вне перечня невозможны (прямая вставка → `SqlConstraintError`), правила «NULL читается по `available`» нет. Соответствие: `B5/<имя>` — `accepted` (`1`) или `host_rejected` (`0`); `U1…U6` — `client_reported`. `CHECK (length(node_id) > 0)` и `CHECK (length(surface) > 0)` — часть DDL. **Чтение недопустимой строки:** `listCapability(reader, nodeId)` возвращает `{rows, invalid}` — строки, не прошедшие `CapabilityRowSchema` (например, `B5/<имя>` старого события, убранного новой версией плагина), **пропускаются и считаются** в `invalid`; сырой `ZodError` наружу не выходит; вызывающий (композиция) пишет в журнал хоста счётчик `capability_row_invalid`; пропущенная поверхность для правил блокировки — отсутствующая строка (fail-closed по P3C-05). **Политика `detail` одна для всех писателей:** короткий код из закрытого перечня (`host_rejected`, `absent`, `probe_failed`, …) — **текст отказа хоста и `originalDetail` не записываются** (могут нести данные). **Владелец записи:** `recordCapability(tx, row)` и чтение `listCapability(reader, nodeId)` — модуль `storage` (P3A-09); композиция P3C-06 даёт адаптерам функцию записи; `node_id`, `probed_at`, `sdk_version` ставит композиция. Запись — `INSERT … ON CONFLICT(node_id, surface) DO UPDATE` (строка зонда перезаписывается: это состояние, а не журнал).
**Допустимые операторы записи и дедупликация (T106, N-01; проверяемые условия).**
- **`event` (журнал).** Триггер `event_no_replace` (`RAISE(ABORT)`) **отвергает любую вставку с существующими `seq`, `id` или парой `(origin_node_id, origin_seq)`**, включая `INSERT OR IGNORE`, `INSERT OR REPLACE` и `ON CONFLICT … DO NOTHING/UPDATE` (они падают с `SqlConstraintError: event is append-only`); `UPDATE`, `DELETE`, `REPLACE` запрещены триггерами. Дедупликация события — **`SELECT` по паре `(origin_node_id, origin_seq)` и затем `INSERT` в одной единице работы** (порт: `findEventByOrigin` + `append`, P3A-05); найдено — возвращается существующий `id`, вставки нет. Конфликтная вставка, дошедшая до схемы, — сигнал ошибки кода, а не штатный дубль: `RAISE(IGNORE)` не используется, чтобы повтор не скрывал дефект.
- **`inbox` (дедупликация входящих, ТЗ R18).** Таблица изменяемая (`processed_at`, `result`): допустимо **`INSERT … ON CONFLICT(source, source_key) DO NOTHING`** (или `INSERT OR IGNORE`); `changes = 0` означает «уже получено» — повторная обработка не запускается. `DELETE` — только очистка (retention). **Объём и срок хранения `bb:` (T229, R-04):** в `inbox` попадают только события **тредов Империума** (фильтр адаптера, P3C-03b); обработанные строки (`processed_at IS NOT NULL`) старше `retention.inbox_days` (по умолчанию 14) удаляются очисткой P8-09; необработанные не удаляются.
- **`outbox`.** `INSERT … ON CONFLICT(dedupe_key) DO NOTHING` допустим (`changes = 0` — намерение уже записано); смена `state` — условным `UPDATE … WHERE state=?` (единственный драйвер, ADR-0003 §2). **Повтор `dedupe_key` (T192, решение по P3A-06):** тот же ключ с тем же намерением (`kind`, `effect_class`, `target_node_id`, канонический `payload`) → `duplicate=true`; **иной `kind`, класс эффекта, узел или содержимое → отказ `dedupe_conflict`, единица работы откатывается** (молча «уже записано» скрыло бы ошибку вызывающего, в том числе подмену `mutating` на `read` под одним ключом). Другие `id`, `createdAt`, `correlationId`, `causationId`, `next_at`, порядок ключей `payload` повтором не считаются различием. **Требование к вызывающим:** содержимое намерения выводится только из данных команды (идентификатор, время и случайные значения — в столбцах, не в `payload`); повтор команды перехватывается на `command_log` (`findCommand`) **до** `enqueue`, поэтому конфликт возможен только при недетерминированном построении намерения — это ошибка вызывающего, а не штатный повтор. `markUnknown` допустим **только для `mutating`**: иной класс → `effect_class_mismatch` (состояние строки не меняется).
- **`command_log`.** `INSERT … ON CONFLICT(command_id) DO NOTHING`, затем `SELECT` исхода. **Время (T203, F-10):** `created_at`/`updated_at` — время **сервера** (`now` ядра), `issued_at` клиента хранится только в `outcome_json` и на порядок не влияет; детерминированный `rejected` пишется с `event_id = null`.
- **Что гарантирует схема, а что порт.** Схема: уникальность, триггеры неизменяемости журнала, ограничения словарей — действуют при любом порте и любом операторе. Порт и ядро: выбор допустимого оператора (SELECT→INSERT для `event`, `ON CONFLICT DO NOTHING` для `inbox`/`outbox`/`command_log`), атомарность в единице работы и отказ записи после завершения транзакции, в режиме чтения и в безопасном режиме. Тесты P3A-05: дубль пары → `SELECT` находит существующий `id`, второй строки нет, исключения нет; прямой `INSERT OR IGNORE` дубля пары → `SqlConstraintError` (литерал); повторное входящее событие → `changes = 0`, обработчик не вызывается второй раз.

`attention_queue` — **проекция** `observability`, пересобираемая из журнала; не источник истины.

## 7a. Подтверждение владельца, health, комиссар (ADR-0011, ADR-0012)
`owner_credential` (`id`, `kind` ∈ `passphrase_scrypt|webauthn`, `public_key`, `kdf_params` (соль, N, r, p), `created_at`, `revoked_at`; **приватных значений нет**), `approval` (`command_id PK`, `env_mode`, `payload_hash`, `nonce UNIQUE`, `not_after`, `proof_kind`, `outcome`, `created_at`), `host_environment` (`node_id`, `host_id`, `provider`, `env_mode` ∈ `P|G` (ось файлов/данных), `isolation` ∈ `gateway_only|enforced` (ось процесса/сети; независима), `topology_checked`, `method`, `evidence_level`, `at` — результат preflight режима среды, ADR-0011 §2.1), `approval_lockout` (`until`, `failures`), `health_check` (`name PK`, `state`, `since`, `detail_json`, `observed_at`), `health_event` (переходы), `commissar_intervention` (`id`, `rule`, `reason`, `observed_json`, `action`, `result`, `task_id`, `attempt_id`, `at`), `retry_policy` (`scope`, `max_attempts`, `backoff_json`, `same_failure_limit`). **`retry_policy` (T237):** значения по умолчанию — константы ядра (ADR-0003 §2, «Политика диспетчера»), строка таблицы переопределяет `max_attempts`/`backoff_json` по `scope`; `same_failure_limit` читает надзор (P6B), не диспетчер. **`meta` (T301, M-09):** `owner_recovery_hash` (sha256 кода восстановления), `owner_recovery_pending` (публичный ключ, параметры KDF, `hash` нового кода, `effective_at`; секретов нет), `owner_proof_enabled_since` (момент включения флага, S3-01). **`approval_lockout` (T336, S3-02):** `key TEXT NOT NULL PRIMARY KEY` (`<credential_id>|<via>` для подписей и `unlock|<credential_id>` для кодов), `failures INTEGER NOT NULL`, `locked_until INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`; пишется вне единицы команды (ADR-0006 §2). **Служебные ключи сверки `meta` (T343, R-09):** `dispatch_first_miss:<dispatch_id>` (момент первого «не найден», пишет сверка; удаляется при `bound` и `done`), `dispatch_retried:<dispatch_id>` (значение — `outbox.attempts` на момент `release` для повтора; пишет сверка при освобождении; удаляется при `bound`/терминальном состоянии), `send_first_miss:<intent_id>`, `send_retried:<intent_id>` (то же для `send`). Секретов нет.

## 8. Upstream (модуль `upstreams`)

`upstream_component` (`source_url`, `subdir`, `baseline_commit`, `license_spdx`, `license_file_hash`, `imported_paths_json`, `variant` ∈ `builtin|fork|mechanism|clean_room`, `local_patches_ref`), `upstream_candidate` (обнаруженный коммит), `upstream_decision` (`not_applicable|deferred|ported`, `analysis_json`, `decided_by`, `accepted_in_release`).

### 8а. Ограничения и индексы схемы `0001` (решение T087; литералы для теста)

**Ограничения сверх DDL разделов:** `project_binding.git_transport` — `NULL` допустим (локальная привязка без транспорта), иначе `shared_remote|bundle|patch`; `requirement` — **частичный** уникальный индекс `UNIQUE(campaign_id, code) WHERE status='active'` (после `withdrawn` код можно завести заново); `UNIQUE(campaign_id, generation)` у `coordinator_session` и CHECK пары `availability/block_reason` (§0a.3) — принять.

**Индексы (имена `sqlite_master`, закрепляются литералом в тесте; сверх PK и `UNIQUE`/частичных уникальных индексов разделов):**

| Индекс | Определение | Для чего |
|---|---|---|
| `outbox_due` | `outbox(state, next_at)` | выборка `pending` с `next_at ≤ now` диспетчером (ADR-0003 «Последствия») |
| `outbox_target` | `outbox(target_node_id, state, next_at)` | доставка по узлам (P31-06) |
| `inbox_pending` | `inbox(received_ts) WHERE processed_at IS NULL` | необработанные входящие |
| `event_correlation` | `event(correlation_id)` | трассировка по `correlation_id` (R17) |
| `task_board` | `task(campaign_id, phase, availability)` | доска и планировщик (P4-04, P6B-01) |
| `task_parent` | `task(parent_id)` | подзадачи |
| `task_dependency_reverse` | `task_dependency(depends_on_task_id)` | пересчёт готовности при закрытии зависимости |
| `assignment_task` | `assignment(task_id, state)` | поиск назначений задачи |
| `attempt_open` | `execution_attempt(execution_state) WHERE execution_state NOT IN ('stopped','finished','failed_agent','failed_infra','superseded')` | сверка при старте (ADR-0003 §3 п.4) |
| `attempt_thread` | `execution_attempt(thread_node_id, thread_id) WHERE thread_id IS NOT NULL` | маршрутизация событий треда |
| `dispatch_open` | `remote_dispatch(state) WHERE state NOT IN ('terminal','rejected','duplicate_fenced')` | сверка реестра (ADR-0005 §2) |
| `dispatch_thread` | `remote_dispatch(thread_node_id, thread_id) WHERE thread_id IS NOT NULL` | `thread.created` до ответа `spawn` (ADR-0005 §1 п.6) |
| `requirement_link_task` | `requirement_link(task_id)` | требования задачи |
| `requirement_link_req` | `requirement_link(requirement_id)` | задачи требования |
| `evidence_task` | `evidence(task_id)` | `evidence_complete` (P7-05) |

Уникальные индексы разделов (`remote_dispatch(attempt_id, side)`, `outbox.dedupe_key`, `inbox(source, source_key)`, `event(origin_node_id, origin_seq)`, `execution_attempt(task_id, attempt_no)`, частичные у `assignment`, `coordinator_session`, `cluster_node`, `requirement`, `approval.nonce`) не повторяются. Новый индекс до выпуска — правка этого списка и `0001`; после выпуска — новый номер диапазона `0010–0099` (ADR-0002 §3).

## 9. Миграция первой версии

Версия схемы 1 — единая начальная группа `additive` (логический номер `0001`; добавочные миграции пакетов — в диапазонах ADR-0002 §3; колонка вне этой схемы добавляется **запросом к архитектору**) (все таблицы выше создаются). таблицы знаний (`knowledge_item/revision/link`) создаются пустыми (операции и индекс — ADR-0012 §4; сложный UI знаний не обязателен в первом релизе). Идентичность `guild`/`bb-plugin-guild` в новой установке не предполагается (ТЗ R01): если при установке найдены данные с прежним ID, выполняется **отдельная** явная операция миграции, не подстановка ID.
