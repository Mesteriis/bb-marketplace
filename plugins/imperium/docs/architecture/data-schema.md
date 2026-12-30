# Схема данных v1

Статус: предложено · Требования: R03, R09, R11, R14–R19, R25–R29 · Владелец контракта C-STO-1: `storage`; владельцы таблиц — указанные модули · Решение о хранении: ADR-0002.

Соглашения:
- Идентификаторы: `id TEXT PRIMARY KEY` — ULID (сортируются по времени, генерирует порт `Ids`). Кластерно-уникальные ID (`dispatch_id`, `command_id`, `correlation_id`) — UUIDv7. ID BB-объектов (тред, проект) **никогда** не хранятся без `node_id`: колонка-пара `*_node_id` + `*_local_id` (внутренне `BBRef`, ТЗ R25).
- T736-03. В рабочем пути application порт Ids для task.id, execution_attempt.id, assignment.id и event.id (включая возвращаемый event_id) выдаёт [ULID](https://github.com/ulid/spec) в 26 прописных знаках Crockford Base32. Старшие 48 бит — UTC мс, младшие 80 — новые независимые байты системного криптографического генератора на каждое выделение, даже в одну мс. Время наблюдаемо, порядок внутри мс не гарантируется. Запрещены монотонный инкремент суффикса, seq, счётчик, Math.random и подстановка времени вместо случайности. Право доступа проверяется отдельно от знания ID. Порядок журнала по origin_seq.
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

### 0.1. Причины решений надзора S1–S8 (`decide`, PR-05a; ADR-0012 §2)

Причина действия в выходе `decide` — код из закрытого перечня: значение `task.block_reason` из таблицы выше, одна из семи причин надзора либо одна из трёх причин тика (обе таблицы ниже). Семь причин надзора — **отдельный перечень**: в `task.block_reason` они не пишутся, в множества §0a.3 и в словарь подписей §0b.1 не входят (24 причины блокировки остаются как есть). Решения: владелец В1 (`tool_busy`, `rate_limited`), имена остальных подтверждены координатором (T1149); S4 — литерал карточки PR-05a.

| Причина | Правило | Когда выдаётся |
|---|---|---|
| `finished_without_result` | S1; S8 при подтверждённом «исполнитель не работает» | попытка `finished` или `idle` без результата дольше T; продолжение (`retry`) |
| `max_continuations` | S1; S8 при подтверждённом «исполнитель не работает» | исчерпан предел продолжений; `escalate` |
| `handoff_unaccepted` | S3 | передача результата не принята дольше T; `nudge_recipient` |
| `max_nudges` | S3 | исчерпан предел напоминаний; `propose_replacement` |
| `same_failure_limit` | S4 | один и тот же `error_fingerprint` повторился до предела; `escalate` |
| `tool_busy` | S8 | тишина объяснена: идёт сборка, тест или иной инструмент; `wait_until` |
| `rate_limited` | S8 | тишина объяснена: `turn.failed` по ограничению частоты; `wait_until` |

Причины из `task.block_reason`, которыми пользуются правила: S2 — `no_executor`; S5 — `acceptance_pending`; S6 — `unknown_attempt_state`; S7 — `budget_exceeded`; S8 — `unknown_attempt_state` (запрос статуса, ожидание ответа и эскалация по истечении срока без фактов), `approval_required` (ждёт разрешённого), `node_unreachable` (host недоступен). `unknown_attempt_state` не применяется к объяснённой тишине: при идущей сборке и при ограничении частоты состояние попытки известно. Значения фактов проверки S8 на входе (`explained.by`) — `tool_busy`, `approval_required`, `rate_limited`, `node_unreachable`; причина `wait_until` равна значению факта. `rate_limited` выдаётся и правилом S1: завершённая без результата попытка при ограничении частоты ждёт, а не продолжается.

**Причины тика планировщика (`decide` со `signal.kind="tick"`, PR-05b; T1151-2 M2).** Ещё один отдельный закрытый перечень; в `task.block_reason` не пишется, потому что задача в очереди остаётся `runnable`.

| Причина | Когда выдаётся | Источник |
|---|---|---|
| `selected` | задача выбрана в обычном порядке: приоритет, затем `(создана, id)`; действия `create_assignment` и `reserve_slot` | PR-05b, проверка (4); имя выбрано архитектором |
| `selected_fair` | задача выбрана по правилу справедливости между кампаниями (ПТУ-7) | P6B-01, проверка (3) и дополнительная проверка R11-17 («выбор по справедливости» виден в карточке); имя выбрано архитектором |
| `limit_reached` | задача готова, но лимит параллельности исчерпан; `wait_until` до освобождения слота | PR-05b, проверка (3), литерал карточки |

Невозможность выбора по остальным причинам тик выражает кодами `task.block_reason`: своими, которые считает по фактам входа (`dependency_open`, `no_executor`, `node_unreachable`, `node_incompatible`, `context_missing`), причиной паузы задачи либо кампании (`paused_by_owner`, `paused_unverified`) и любой другой записанной причиной словаря — как она записана (PR-05b, таблица исходов; D406). `limit_reached` выдаётся и тогда, когда у задачи есть только занятые исполнители: ёмкость узла — тоже лимит.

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
Проверяет модуль `planning` (пересчёт доступности) — P6B-01 (тест «пересчёт не меняет `paused`») и `application` — P3B-04 (пауза), P3B-04c (возобновление).

**Узел назначения без допуска при снятии паузы (решение архитектора по поручению владельца, D318).** Если у задачи есть назначение и `cluster_node.admission` узла назначения равно `pending` или `revoked`, пересчёт при снятии паузы считает действующей причину `no_executor`: пауза снимается, задача получает `availability=blocked`, `block_reason=no_executor` — если по старшинству п. 2 её не вытесняет более старшая причина. Основание: отзыв узла — штатное состояние (`cluster/protocol.md` §3 п. 7–8), а не неполнота фактов; исполнителя у такой задачи нет, действие владельца — назначить вручную (глоссарий §3). Словарь причин не меняется. Отказ `snapshot_unavailable` здесь не применяется: он оставлял бы тупик — паузу не снять, а задачу на паузе не переназначить. Нет строки узла назначения — по-прежнему `snapshot_unavailable` (оборванная обязательная связь). `quarantined` — по-прежнему `node_quarantined`, `draining` — `node_draining`. Литералы — карточка P3B-04c.

**Когда зависимость закрыта (решение архитектора, T1186; вопрос QA T1184).** Зависимость вида `blocks` закрыта, когда результат цели принят: цель в фазе `accepted` либо в `archived`, куда она перешла из `accepted`. Основание: приёмка необратима (§0a.1: из `accepted` только в `archived`), а архивация принятой задачи — уборка с доски, она не отменяет приёмку (глоссарий §1.1). Фаза `archived` сама об успехе не говорит: в неё переходят и из `inbox`, `analysis`, `ready`. Поэтому для архивной цели смотрится событие её перехода фазы: `from="accepted"` — закрыта, иная фаза — `dependency_open`, события нет — факт не доказан (`snapshot_unavailable` при снятии паузы). Цель в `cancelled` зависимость не закрывает. Правило одно для снятия паузы (P3B-04f) и для планировщика (P6B-01): слова «все зависимости `accepted`» в их карточках читаются так.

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
| 6 | `review→work` | возврат на доработку оформляется **новой попыткой/этапом**, а не циклом зависимостей (ТЗ стр. 105). Без прошлой попытки и действующего назначения либо при несогласованной ссылке current_assignment_id → `attempt_not_creatable`, без изменения фазы и указателя | `application` (операции задач) | P3B-04 |
| 7 | `work→ready` | переназначение/недоступный исполнитель (ADR-0003 §6); текущее назначение снято; **для пишущей задачи со снятой, но не доказанно остановленной попыткой — только по №3**, иначе следующий запуск не создаст новую попытку | `orchestration` | P3D-04 |
| 8 | паузы `paused_*` | только командой §5б; пересчёт паузу не снимает (§0a.3) | `application`, `planning` | P3B-04, P3B-04c, P6B-01 |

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
8. `phase=review` → «Готов к приёмке», если `review_complete ∧ evidence_complete`, иначе «Проверка не выполнена»; если `review_complete` прочитать не удалось — «Состояние неизвестно» (D1099). `phase=accepted` → «Принято». В этих двух этапах подпись решает этап и при `execution_state=running`: сданная задача держит попытку работающей до приёмки (D1104).
9. `execution_state=running` → «В работе».
10. Иначе — подпись `phase`.

Причина блокировки (`block_reason`) показывается рядом с ярлыком всегда; состояние попытки (`execution_state`) — отдельным значком (глоссарий §1), ярлык его не заменяет. Тест — таблица пар «вход → ожидаемая подпись» литералами по каждому пункту, включая `availability=unknown`+`running` → «Состояние неизвестно», `paused`+`running` → подпись паузы, `blocked`+`running` → «Заблокировано», `review`+`running` → «Проверка не выполнена» или «Готов к приёмке».

### 0b.3. Признаки `review_complete` и `evidence_complete`

Это **не колонки** и не поля схемы. Их вычисляет модуль `quality` и отдаёт в проекции карточки; UI их сам не выводит.
- `review_complete` — **последняя** запись независимой проверки (`review.verify`, P7-06) по **текущей попытке/ревизии** задачи имеет `result=pass` и выдана субъектом, **не равным автору** (по `identity`, ADR-0006 §4). Запись по прежней попытке не считается: после `review.reject` и новой попытки признак `false`, пока нет нового `pass`. Это **не** запись приёмки (`acceptance`): приёмка переводит задачу в `accepted`, признак нужен до неё; определять через приёмку — круг.
- `evidence_complete` — по **каждому** обязательному критерию задачи есть `evidence` уровня `verified_by_run` с `result=pass` и `applicability=current` (P7-05). **Единый предикат**: `quality` экспортирует один `evidence_complete(task)`, им пользуются и ярлык, и **ворота приёмки P7-06** — второго определения «достаточно доказательств» нет. **У задачи без обязательных критериев `evidence_complete=false`**, а P7-06 отказывает кодом `acceptance_requires_criteria` с русской причиной «У задачи нет обязательных критериев приёмки»; для родителя интеграционная проверка (A30) — обязательный критерий (инвариант 9: пустая истина не доказательство).
- **T1008, согласованность входа P7-06.** В той же Tx после нормализации полного снимка, до вызова единого предиката C-QUALITY-1, P7-06 в `quality/acceptance.ts` проверяет весь набор для проекции и приёмки. Для родителя одна интеграционная проверка определяется связкой task_id, candidate_sha, обязательный integrationCriterion (id, версия и текст). Если среди живых, не замещённых `verified_by_run/current` этой проверки одновременно есть pass и fail, снимок недоступен до явного разрешения противоречия. Разные id доказательств, время, порядок и новый pass сами ничего не снимают. Поставщик передаёт все действующие записи. Снятие — явное документированное замещение с `superseded_by` на действительную замену, с сохранением истории. После снятия заново проверить весь набор. Единственный fail даёт обычную неполноту качества. Сам `evidence_complete` не меняется.
- **`gates_passed` (ADR-0014, решение владельца D66) — третье условие выдачи на ревью, не часть `evidence_complete`.** Последняя запись `quality_gate_run` по **текущей** попытке (при действующей ссылке допуска максимальный применимый `task_seq` пары attempt_id и input_id при актуальном входе и разрешённом вопросе политики, ADR-0014c §2) имеет **`blocking = 0`** (в режиме `observe` это не требует `status = 'passed'`, остальные режимы блокируют `red`, `insufficient`, `tool_error`, `stale` обязательного профиля — таблица ADR-0014 §11.2) **и** её `candidate_commit` равен `execution_attempt.head_commit` текущей попытки (поле домена из последнего `result.report`; чтения Git внутри предиката нет). Запись по прежней попытке или с иным `candidate_commit` не считается: новый коммит после `passed` → `review_requires_gates`. Предикат экспортирует тот же модуль `quality` (единственное определение), его проверяет `review.request` (P7-06, код отказа `review_requires_gates`) и ярлык «Готово к ревью». Приёмка (`acceptance`) по-прежнему требует `review_complete` и `evidence_complete`; правило допуска к приёмке не расширено. Пока P7-10 не принята, `gates_passed` не проверяется (`review.request` работает как до решения D66), проекция признака — `false` с подписью «Ворота качества не выполнены». Для обеих ветвей выдачи и ярлыка обязателен общий допуск ADR-0014c §2.2. При failed новый запрос → core_unavailable даже при blocking=0.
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
| `project_binding` | `id PK`, `project_id`, `node_id`, `bb_project_id`, `source_ref` (remote URL нормализованный), `base_commit`, `git_transport` (`shared_remote|bundle|patch`, протокол §8.2), `repo_identity_hash`, `state` | `UNIQUE(node_id, bb_project_id)`; несколько привязок на проект разрешены только после проверки `repo_identity_hash` и доступного `base_commit`. **Уточнения (D358, вводит P3B-09).** `state`: `active|unbound`; снятие привязки строку не удаляет, повторная привязка той же пары возвращает её в `active`; недоступность проекта в BB — отдельная колонка `ref_state`. `repo_identity_hash` (определение утверждено владельцем, D369) — 64 шестнадцатеричных знака: SHA-256 от строки из трёх частей с переводом строки после каждой — `imperium-repo-identity-v1`, формат объектов (`sha1` либо `sha256`), идентификаторы корневых коммитов, достижимых из опорного коммита, в нижнем регистре по возрастанию, каждый на своей строке. Опорный коммит первой привязки проекта — её текущий коммит; у следующих привязок корни считаются от `base_commit` якоря проекта, а не от их текущего коммита. Литерал: один корень из сорока знаков `1`, формат `sha1` → `81c77a46869b0d48c3b4b433588549185b2e51a8e8b69bf3288c7ffb208ae3f5`. Репозиторий без коммитов и с неполной историей идентичности не имеет. Адрес в отпечаток не входит: форк с общей историей — тот же репозиторий (решение владельца D369). Якорь проекта — отпечаток и `base_commit` первой привязки; каждая следующая строка привязки проекта повторяет ту же пару, поэтому якорь — единственная различная пара `(repo_identity_hash, base_commit)` строк проекта в любом состоянии, включая `unbound`; пар больше одной либо значение пусто — проект без доказанного якоря, привязка отклоняется (P3B-09, D510). Якорь не меняется при снятии и повторной привязке. `source_ref` хранится без имени пользователя, пароля, параметров запроса и фрагмента. `base_commit` — опорный коммит проекта: у первой привязки это текущий коммит репозитория в момент привязки, следующие строки повторяют его; доступность проверяется для `base_commit` якоря проекта: он обязан быть предком текущего коммита привязываемого репозитория либо совпадать с ним — одного наличия объекта мало (D362). Значения пишет только операция `project.bind` по фактам, собранным сервером; из тела запроса они не берутся |

## 2. Требования, кампании, задачи (модули `planning`, `domain`)

| Таблица | Ключевые колонки | Инварианты |
|---|---|---|
| `campaign` | `id`, `project_id?`, `title`, `goal`, `lead_profile_id`, `state` (`draft|active|paused|completed|cancelled`), `contract_rev_id`, `limits_json` | после `completed` новые назначения запрещены (R13) |
| `coordinator_session` | `id`, `campaign_id`, `generation INTEGER`, `thread_node_id`, `thread_id`, `state` (`active|retired|failed`), `retired_reason` | `UNIQUE(campaign_id) WHERE state='active'`; новый активный требует `generation = max+1` (R10) |
| `product_contract_revision` | `id`, `campaign_id`, `rev_no`, `purpose`, `scope_json`, `exclusions_json`, `acceptance_json`, `status` (`draft|accepted|superseded`), `accepted_by_decision_id` | неизменяемы после `accepted` |
| `requirement` | `id`, `campaign_id`, `code` (например `R18`), `text`, `status` (`active|withdrawn`), `contract_rev_id` | «не удалять обязательные требования» (R09): удаление только `withdrawn` + `Decision` |
| `requirement_link` | `requirement_id`, `task_id?`, `evidence_id?`, `kind` | много-ко-многим |
| `change_request` | `id`, `campaign_id`, `source_command_id`, `kind` (`discussion|proposal|directive`), `state` (`received|analyzing|awaiting_decision|applied|rejected|clarifying`), `impact_json`, `decision_id?`, `applied_contract_rev_id?` | различает обсуждение/предложение/приказ (R08, A10) |
| `task` | `id`, `campaign_id`, `project_id`, `parent_id?`, `title`, `phase`, `availability` (§0), `block_reason` (§0), `current_assignment_id?`, `current_attempt_id?`, `priority` (целое, умолчание 0; **больше число — раньше в очереди**, D406), `plan_rev` | подзадачи (`parent_id`) ≠ зависимости; `current_attempt_id` один (R03) |
| `task_dependency` | `task_id`, `depends_on_task_id`, `kind` (`blocks` — блокирует и участвует в проверке цикла; `discovered_from` — происхождение находки, не блокирует; C-DOM-1 Q8) | цикл отклоняется доменной функцией до записи; SQL-ограничения от цикла нет (A15); граф области читается и пишется в одной единице под общей версией графа `meta.task_graph_rev:<campaign_id>` (C-DOM-1 Q9; колонки и миграции нет, T398; **`<campaign_id>` — `[A-Za-z0-9_-]`, 1…128 байт**, иначе `invalid_argument/meta_task_graph_key`; версия пишется **только** `compareAndSetMeta` с шагом `next = expected + 1`, `putMeta` ключа отвергается — P3A-07e). Владелец команды открывает внешнюю единицу с `BEGIN IMMEDIATE` до первого чтения, `recordTaskDependencies` проверяет режим переданного `Tx` (PR-02b, C-DOM-1 Q9) |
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

**`executor_identity`, миграция `0341` (P3D-11, D370).** Реестр постоянных идентификаторов исполнителей: `actor_id TEXT NOT NULL PRIMARY KEY` (`exec:…`; приставки `attempt:` и `thread:` заняты производными и в связь не идут), `key_kind` (`node_provider_model`), `subject_key TEXT NOT NULL UNIQUE` — канонический JSON тройки `[узел, провайдер, модель]` без приведения написания, `created_at`, `updated_at`, `created_by`. Строки только добавляются: правка, удаление и замещение отвергаются триггерами. Связь попытки с исполнителем — событие `executor.assigned` той же транзакции, что и попытка; тогда же попытка получает `provider_id` и `model` из опубликованной ревизии профиля назначения. Транспорт отдаёт идентификатор инструменту, только когда провайдер канала равен провайдеру попытки и по её записи запуска есть `dispatch.model_verified` (BB ведёт тред с запрошенной моделью; какой моделью отвечал провайдер, плагин не видит).

## 4. Профили и конфигурация (модули `organization`, `capabilities`, `mcp`) — подробности `../agent-profiles/schema.md`

`agent_profile`, `agent_profile_revision` (неизменяема после `published`), `team`, `team_membership`, `skill_binding`, `mcp_connection`, `mcp_binding`, `tool_grant`, `effective_agent_config` (снимок + hash + `requested_json` + `observed_json` + `diff_json`), `permission_grant`, `special_assignment` (диагностический пакет Ассасинорум).

**`tool_grant_stale`, миграция `0321` (P6A-05, D493).** Отметка устаревшего права: `grant_id TEXT NOT NULL PRIMARY KEY`, `reason` (`changed` — закрепление поставщика изменилось, `removed` — объект исчез из полного снимка), `observed_hash`, `at`, колонки аудита. Право `stale`, когда строка есть; `tool_grant` не меняется; строка не удаляется — снятие только новой ревизией профиля с новыми правами. Запись — `src/core/mcp/lifecycle.ts`, с событием `mcp.grant.stale` в той же транзакции.

**`mcp_target_allow`, миграция `0322` (P6A-05b, D500).** Перечень подтверждённых владельцем назначений MCP: `node_id`, `binding_id`, `descriptor_hash`, `approved_by`, `revoked_at`; действующая запись пары «узел, хэш» одна. Пишет только `src/core/mcp/target.ts` из обработчиков `mcp.bind` и `mcp.revoke`, с событием в той же транзакции.

**`agent_profile_revision`, миграция `0301` (P6A-01, решение T1135; сверено с `d06965f21`).** Таблица не меняется: черновик хранится в ней со `state='draft'` и вычисленным `content_hash` (хеш пишется при каждом сохранении, `NOT NULL` из `0001` соблюдён); отдельной таблицы черновиков и пересборки нет. Миграция добавочная и состоит только из шести триггеров `BEFORE … RAISE(ABORT)` с именами `agent_profile_revision_{valid_insert,valid_update,sealed_update,sealed_delete,sealed_replace,sealed_takeover}`: (1) `state` вне `draft|validated|published|archived` либо `content_hash` не из 64 строчных шестнадцатеричных знаков — отказ при вставке и изменении, сообщение `invalid profile revision state or content_hash` (замена проверок `CHECK`, которые без пересборки таблицы не добавить); (2) строка в состоянии `published` или `archived` не изменяется и не удаляется; разрешён единственный переход `published → archived`, при котором меняются только `state` и `updated_at`; (3) вставка или изменение, занимающее место такой строки по `id`, паре `(profile_id, rev_no)` или `rowid`, отклоняется до замены — `INSERT OR REPLACE` триггер удаления не вызывает (как `event_no_replace` в `0001`); сообщение для (2) и (3) — `published profile revision is immutable`. Черновик и проверенную ревизию менять и удалять можно. Колонок и таблиц миграция не добавляет, литералы колонок P3A не затронуты.

**`agent_role`, `agent_profile_revision_source`, миграция `0325` (P6A-10b).** Только новые таблицы. `agent_role` — `id`, `name`, `name_key` (имя после обрезки пробелов в нижнем регистре, уникален), `department`, `permissions_json` (массив действий в порядке владельца), `rev`, аудит; в срезе роль создаётся и не правится. Роль — источник наполнения ревизии, а не прав при исполнении: права читаются из опубликованной ревизии. `agent_profile_revision_source` — `revision_id` (ключ), `role_id`, `tools_json`, `host_id`, аудит: из чего собрана ревизия; по этой строке публикация пересобирает тело и сравнивает его с черновиком.

## 5. Контекст, артефакты, знания (модуль `context`)

| Таблица | Колонки | Заметки |
|---|---|---|
| `context_bundle` | `id`, `task_id`, `assignment_id?`, `contract_rev_id`, `manifest_hash`, `size_bytes`, `state` (`current|stale`) | `stale` при смене контракта (R14, A11). `size_bytes` — размер inline-части пакета (в домене `inlineBytes`): сумма `size_bytes` пунктов с `included=inline`. Проект пакета — проект задачи (`task.project_id`), отдельной колонки нет. Перечень исключённого при сборке не хранится |
| `context_bundle_item` | `id`, `bundle_id`, `kind` (`brief|requirement|contract|decision|artifact|file|doc`), `source_uri`, `version`, `commit`, `hash`, `scope`, `author`, `access`, `included` (`inline|by_ref`) | таблица из `0001`; **не используется**: писателя не было, с миграции `0402` пункты хранит `context_bundle_entry`. Остаётся в схеме без изменений (README §2.4а); удаление — только отдельной `breaking`-миграцией, в планах её нет |
| `context_bundle_entry` (миграция `0402`, P7-01b; решение T1131) | `id` (суррогатный ключ строки), `bundle_id`, `source_id` (идентичность источника; в домене — `item.id`), `kind` (`brief|requirement|contract|decision|artifact|file|doc|summary`), `category` (`rules|knowledge|profile|task`), `source_uri`, `version`, `commit`, `hash` (три необязательные колонки; по виду источника заполняется нужная), `revision` (целое от 1 либо пусто), `scope`, `author`, `access`, `size_bytes` (целое от 0), `knowledge_status` (`proposed|verified|stale|revoked` либо пусто), `summarizes` (`source_id` пункта того же пакета; заполнена тогда и только тогда, когда `kind=summary`), `included` (`inline|by_ref`) | что включено/по ссылке/устарело — видно в UI поручения. Правило: всё, что входит в `manifest_hash`, хранится, иначе хэш по сохранённым строкам не пересчитать. Пара `(bundle_id, source_id)` уникальна. Резюме указывает на пункт того же пакета, и этот пункт не резюме (проверяет P7-01 при сборке). Чтение сверяет пересчитанный хэш с `context_bundle.manifest_hash` |
| `artifact` | `id`, `project_id`, `task_id?`, `owner_node_id`, `kind`, `revision`, `sha256`, `size`, `media_type`, `access`, `author`, `scope`, `pinned_by_release` | ключ — `id`; до P7-02b вторая запись с тем же `id` и другим содержимым — `AlreadyExists`; тела — вне БД. С миграции `0401` (**P7-02b**, не P7-02) таблица **не используется**: строки скопированы в `artifact_revision`, сама таблица остаётся без изменений (README §2.4а) |
| `artifact_availability` | `artifact_id`, `node_id`, `state` (`absent|downloading|present|corrupt`), `verified_at`, `generation TEXT` (допускает NULL, по умолчанию NULL с 0400) | ключ — `(artifact_id, node_id)`. Поколение — локальный идентификатор опубликованного тела по C-ART-1 §3.1 п.3, без отдельного индекса и UNIQUE. Уникальность имени в корне обеспечивает публикация. С миграции `0401` таблица **не используется**: строки скопированы в `artifact_revision_availability` |
| `artifact_revision` (миграция `0401`, P7-02b) | колонки `artifact` | **ключ — `(id, revision)`** (решение T619, R11-19); ревизии одного `id` неизменяемы и нумеруются 1, 2, 3 без пропусков; закрепление и очистка — по конкретной ревизии; тела — вне БД. Создаётся добавочной миграцией и заполняется копированием строк `artifact` |
| `artifact_revision_availability` (миграция `0401`, P7-02b) | `artifact_id`, `revision`, `node_id`, `state` (`absent|downloading|present|corrupt`), `verified_at`, `generation` | **ключ — `(artifact_id, revision, node_id)`**. При копировании из `artifact_availability` сохраняется `generation`, `revision` берётся из строки `artifact`. Кэш по (scope, hash). Чужой проект по одному hash не читает |
| `knowledge_item` | `id`, `scope`, `kind`, `statement`, `status` (`proposed|verified|stale|revoked`), `current_rev`, `valid_until?`, `sdk_scope?`, `revoked_at` | ADR-0012 §4 (R15) |
| `knowledge_mandate` | `item_id PK`, `rev_no`, `set_by` | Миграция `0403` (P7-04b, D513). Знание обязательно, пока запись есть, `rev_no` равен `knowledge_item.current_rev` и статус `verified`; новая ревизия обязательной сама не становится. Пишет только обработчик `knowledge.mandate` (владелец с A2). `knowledge_item.scope` для знаний проекта — `project:<идентификатор проекта>` |
| `knowledge_revision` | `id`, `item_id`, `rev_no`, `statement`, `source`, `source_version`, `observed_at`, `status`, `author`, `change_reason` | неизменяема; история ревизий |
| `knowledge_link` | `item_id`, `task_id?`, `requirement_id?`, `context_bundle_id?`, `kind` | ссылки из задач |
| `context_measure` | `id`, `attempt_id`, `bundle_id`, `items_inline`, `items_by_ref`, `bytes_inline`, `instruction_chars`, `tool_schema_bytes`, `dedupe_hits`, `usage_json` (снимок журнала BB v1), `rotation_of?`, `at` | измерение, ротация (ADR-0012 §3) |

Империум сохраняет расход попытки под ключом `usage:v1:<attemptId>`. Один снимок v1 содержит последние показания журнала BB,
границы измеренных ходов, круг карточки и байты подготовленного поручения в UTF-8. Запись пакета ведётся отдельно от показаний.
У главного треда своя запись `pipeline:usage:main:<runId>:<threadId>` в `meta`. Граница расхода главного треда и попыток —
время завершения заявки. После полного чтения архива снимок хранит отметку с этой границей, чтобы пропускать тред при обходе.

## 6. Качество и выпуск (модуль `quality`)

`criterion` (критерии как данные, версия, `changed_by` ≠ автор задачи), `evidence` (`task_id`, `level`, `applicability` (`current|needs_review|reaffirmed|superseded`), `applicability_reason`, `superseded_by`, `covers_paths_json`, `env_fingerprint`, `requirement_ids_json`, `contract_rev_id`, `source_commit`, `test_version`, `artifact_hash`, `node_id`, `thread_node_id`, `thread_id` (пара, не `thread_ref`), `profile_rev_ids`, `effective_config_hash`, `environment_json`, `command`, `started_at`, `finished_at`, `result` ∈ `pass|fail|not_run|blocked|inconclusive`, `log_ref`, `executor`, `limits`), `acceptance` (`task_id`, `by_identity`, `result`, **CHECK** `by_identity <> task author identity` проверяется доменом, не только SQL), `release_candidate` (`version`, `commit`, `artifacts_json`, `matrix_json`, `state`), `release_candidate_evidence`.

Проверка независимым кодом (P7-14, миграция `0406`; строки только добавляются): `criterion_check` (`criterion_id`, `criterion_version`, `path`, `expect_kind` ∈ `exists|sha256|contains`, `expect_value`), `check_run` (`run_id`, `task_id`, `attempt_id`, `run_no` — растёт в задаче, `command_id`, `candidate` — только у полного запуска, `simulated`, `complete`, `version_sources_json` — откуда взяты версии окружения), `check_result` (`run_id`, `criterion_id`, `criterion_version`, `criterion_text`, `result`, `reason`, `evidence_id`, `size_bytes`, `sha256`).

Ссылка на запуск проверки (P7-06, миграция `0407`; строки только добавляются): `check_run_basis` (`subject_kind` — `review|acceptance`, `subject_id` — `command_id` подтверждения `review.verify` либо идентификатор строки `acceptance`, `run_id`, `run_no`; ключ — вид и запись). Подтверждение называет полный запуск, последний на момент команды, и действует, пока он остаётся последним у текущей попытки; приёмка называет запуск, по которому принята.

**Ворота качества (ADR-0014; миграции `0440–0449`, владелец P7-10).**
```
quality_policy(
  project_id TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),        -- `policy_sha256`: SHA-256 от хэшей файлов A и B (ADR-0014 §4.2)
  files_json TEXT NOT NULL,                                  -- [{path, sha256, revision}] — файл A (плагин) и файл B (`.bb/imperium-quality.json`, ревизия B отдельно от schema_version)
  revision INTEGER NOT NULL CHECK (revision >= 0),          -- ревизия файла A (0, если файла A нет); ревизия файла B — в `files_json`
  base_commit TEXT NOT NULL,                                 -- откуда прочитана
  mode TEXT NOT NULL CHECK (mode IN ('observe','no-regression','strict')),
  body_json TEXT NOT NULL,                                   -- принятая политика после отбрасывания полей (ledger, changeGuard)
  dropped_json TEXT NOT NULL,                                -- какие поля отброшены (видны владельцу вопросом, ADR-0014 §11.16)
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, sha256))
quality_gate_run(
  id TEXT PRIMARY KEY,                                       -- ULID
  project_id TEXT NOT NULL, task_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
  task_seq INTEGER NOT NULL CHECK (task_seq >= 1),
  deferred INTEGER NOT NULL CHECK (deferred IN (0,1)),
  run_no INTEGER NOT NULL CHECK (run_no >= 1),               -- номер проверки в пределах (attempt_id, input_id)
  input_id TEXT NOT NULL CHECK (length(input_id) = 64),      -- идентичность входа (ADR-0014 §3.3)
  decision_id TEXT NOT NULL CHECK (length(decision_id) = 64),-- идентичность вердикта
  policy_sha256 TEXT NOT NULL, policy_revision TEXT NOT NULL,
  base_commit TEXT NOT NULL, candidate_commit TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('core','host')), -- host только при недоступности ядра
  snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256) = 64),
  env_fingerprint TEXT NOT NULL, env_plan_json TEXT NOT NULL, budget_sha256 TEXT NOT NULL,
  core_version TEXT NOT NULL, rules_version TEXT NOT NULL,   -- воспроизводимость (ADR-0002 §9, ADR-0003 §9)
  base_measure_json TEXT NOT NULL,                          -- канонический GateFacts.base_measure с собственной rules_version или JSON null (включая host без замера), ADR-0014 §3.1а
  status TEXT NOT NULL CHECK (status IN ('passed','red','insufficient','stale','tool_error')),
  blocking INTEGER NOT NULL CHECK (blocking IN (0,1)),
  check_logs_json TEXT NULL, check_logs_sha256 TEXT NULL,    -- журналы запуска команд хостом по check_id, стороне и порядку (ADR-0014b §1.3)
  isolation_json TEXT NULL,                                  -- признаки изоляции по отдельности (§11.20 Н10)
  owner_rerun INTEGER NOT NULL DEFAULT 0 CHECK (owner_rerun IN (0,1)), -- дополнительный проход владельца (§3.3)
  mode TEXT NOT NULL CHECK (mode IN ('observe','no-regression','strict')),
  reasons_json TEXT NOT NULL, finding_ids_json TEXT NOT NULL, findings_json TEXT NOT NULL, gaps_json TEXT NOT NULL,
  error_fingerprint TEXT NULL,                               -- только при red
  created_at INTEGER NOT NULL,
  UNIQUE (task_id, task_seq),
  UNIQUE (attempt_id, input_id, run_no),
  FOREIGN KEY (project_id, policy_sha256) REFERENCES quality_policy(project_id, sha256))
```
**`quality_rule_proposal` (решение D104 В6, ADR-0014 §11.22; P7-17):**
```sql
CREATE TABLE quality_rule_proposal (
  id TEXT PRIMARY KEY,                                       -- ULID
  project_id TEXT NOT NULL, review_ref TEXT NOT NULL,         -- замечание ревью (ссылка, не текст)
  kind TEXT NOT NULL CHECK (kind IN ('policy','manual_review')),
  field TEXT NULL CHECK (field IN ('profiles.static.maxComplexity','profiles.performance.p95MaxMs')),
  old_value INTEGER NULL, new_value INTEGER NULL,             -- p95: old_us/new_us (мкс), сложность: баллы, manual_review: оба NULL
  diff_text TEXT NULL, examples_json TEXT NOT NULL,           -- точный diff PR-12 в единицах политики, manual_review: diff_text NULL
  status TEXT NOT NULL CHECK (status IN ('proposed','confirmed','rejected')),
  proposed_by TEXT NOT NULL, decided_by TEXT NULL, owner_proof_ref TEXT NULL, env_label TEXT NULL,
  reject_reason TEXT NULL, created_at INTEGER NOT NULL, decided_at INTEGER NULL,
  CHECK ((kind='policy') = (field IS NOT NULL)))
```
Предложение **не меняет** политику: правило вступает в силу коммитом владельца на доверенную базу (новая строка `quality_policy`).

**Прогноз времени (D112/D116, ADR-0015, логические номера `0097–0099`).** Пределы `task_estimate`, которые проверяет операция, а не таблица (D346): `note` — не длиннее 4096 знаков (единицы UTF-16); номер раунда в `stages_json` — от 1 до 100. Поднять можно, опустить нельзя.

**Данные, на которые опираются карточки прав после T1297 (D681).** Новых таблиц этот абзац не вводит; он называет форму и правила чтения уже существующих полей. (1) `assignment.authority_json` — закрытая форма (P6A-12, D447): пустой объект либо `{ review_tasks, granted_by_command }`; `review_tasks` — непустой список идентификаторов задач без повторов, `granted_by_command` — идентификатор команды `task.assign`, которой перечень выдан; второй ключ пишет только обработчик. Перечень признаётся при чтении, только если по этому идентификатору находятся строка `command_log` с именем `task.assign` и исходом `ok` и событие этого исхода с тем же назначением и тем же перечнем; иначе целей нет. Планировщик и передача перечня не пишут. (2) Данные события команды `task.assign` несут `review_tasks`, когда перечень выдан. (3) `agent_profile_revision`: права исполнителя читаются только из строки в состоянии `published`, тело которой сходится с `content_hash` и чей `profile_id` в теле равен столбцу; вид профиля — `agent_profile.kind`. (4) `coordinator_session`: уникален активный сеанс кампании, а не треда — один тред может держать активные сеансы двух кампаний; для границы субъекта это конфликт оснований, команда отклоняется (P3B-11). (5) `command_log`: отказ доказательства владельца и отказ `basis_conflict` не сохраняются (P3B-05d; D444, D446); отказ `identity_not_permanent` сохраняется. (6) Реестр постоянных идентификаторов исполнителей `executor_identity` и его строку этого документа вносит P3D-11 (D595).

**Этапы проекта (P3B-14, D499; номер миграции из диапазона `0010–0096` назначает владелец диапазона).** `project_stage` — справочник этапов проекта: `id`, `project_id`, `phase` (одна из шести фаз доски), `name`, `position`, `state` ∈ `active|archived`, `rev`; действующие названия уникальны в паре «проект, фаза». `task_stage` — этап задачи: `task_id` (ключ), `stage_id`. Таблица `task` не меняется. Название этапа читается, только когда фаза этапа равна текущей фазе задачи.

**Сеанс оценки и вид работы (D372, D374; номера миграций из диапазона `0010–0096` назначает владелец диапазона).** `estimate_session` (вводит P3B-07d): идентификатор, задача, назначение с его `rev` и `epoch` на момент запроса, `actor_id` исполнителя из реестра идентификаторов (P3D-11), провайдер и модель ревизии профиля назначения на момент запроса (D449), тред оценки, состояние `pending|open|closed`, причина закрытия `estimated|expired|attempt_started|assignment_changed|thread_unavailable`, срок, аудит; не больше одной строки на назначение, строки не удаляются. `task.work_type` и справочник `work_type` (вводит P3B-10): у задачи — ключ значения справочника либо пусто; в справочнике — ключ (1–64 знака из строчных латинских букв, цифр, `_` и `-`), название (1–100 знаков), состояние `active|archived`, `rev`, аудит; версия справочника — целое от 0, растёт с каждым изменением.
```sql
CREATE TABLE task_estimate (                                 -- append-only, P3B-07
  task_id TEXT NOT NULL, rev INTEGER NOT NULL CHECK (rev >= 1),
  min_s INTEGER NOT NULL, likely_s INTEGER NOT NULL, max_s INTEGER NOT NULL,
  given_by_kind TEXT NOT NULL CHECK (given_by_kind IN ('owner','executor')),
  given_by_actor TEXT NOT NULL, given_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
  plan_rev INTEGER NOT NULL, attempt_id TEXT NULL, work_type TEXT NULL, stages_json TEXT NOT NULL,
  hard_bounds INTEGER NOT NULL CHECK (hard_bounds IN (0,1)), note TEXT NULL,
  PRIMARY KEY (task_id, rev),
  CHECK (min_s >= 1 AND min_s <= likely_s AND likely_s <= max_s AND max_s <= 31536000))
CREATE TABLE task_actual_duration (                          -- КЭШ из журнала event, пересобираем (P3D-09b)
  task_id TEXT NOT NULL, plan_rev INTEGER NOT NULL, attempt_id TEXT NOT NULL, stage TEXT NOT NULL,
  project_id TEXT NOT NULL, size_bucket INTEGER NULL, profile_id TEXT NULL, work_type TEXT NULL,
  active_ms INTEGER NOT NULL, computed_from_seq INTEGER NOT NULL, input_hash TEXT NOT NULL,
  PRIMARY KEY (task_id, plan_rev, attempt_id, stage))
CREATE TABLE forecast_cache (                                -- КЭШ результата, ключ — SHA-256 канонических входов (P3B-08)
  key TEXT PRIMARY KEY CHECK (length(key) = 64), scope TEXT NOT NULL CHECK (scope IN ('task','goal','campaign')),
  scope_id TEXT NOT NULL, result_json TEXT NOT NULL, computed_at INTEGER NOT NULL)
```
Оценка и событие task.estimated атомарны. Время в мс UTC, stages_json — список пар [стадия,раунд] без повторов по ADR-0015 §2.1, rev сквозная по task_id, замещение только внутри plan_rev и того же списка, ключ прогноза включает область, id цели, as_of_ms, версии и границы доставки по ADR-0015 §2–4. В журнале сохраняются воспроизводимые контрольные срезы. Кэши `task_actual_duration` и `forecast_cache` можно удалить целиком без потери данных (восстанавливаются из журнала и оценок). Интервал активной работы — время попытки в `execution_state=running` по событиям диспетчера; второго хранилища интервалов нет. Данные покрытия хода и разрывы — payload событий §2.2 ADR-0015, ключ стадии в кэше включает номер раунда. При incomplete нет строки длительности. Версии маршрута, допуска истории, координаты и условия сценария входят в закреплённый вход контрольной точки.

**`quality_gate_bypass` (решение D87-3, ADR-0014c §2.2; append-only):**
```sql
CREATE TABLE quality_gate_bypass (
  id TEXT PRIMARY KEY,                                       -- ULID
  project_id TEXT NOT NULL, task_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES quality_gate_run(id),     -- конкретная строка прогона (ADR-0014c §2.2)
  run_no INTEGER NOT NULL,
  input_id TEXT NOT NULL CHECK (length(input_id) = 64), decision_id TEXT NOT NULL CHECK (length(decision_id) = 64),
  candidate_commit TEXT NOT NULL,
  reason_code TEXT NOT NULL CHECK (reason_code IN ('gates_unavailable','gates_repeated_failure')),
  reason_text TEXT NOT NULL CHECK (length(reason_text) BETWEEN 1 AND 500),
  owner_actor TEXT NOT NULL, owner_proof_ref TEXT NOT NULL, env_label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  generation INTEGER NOT NULL CHECK (generation >= 1),
  UNIQUE (run_id, generation))
```
Проверка и запись в BEGIN IMMEDIATE по ADR-0014c §2.2. Оба основания выдачи требуют общего допуска. Обход привязан к последней применимой строке пары attempt_id и input_id, текущей голове и generation. Он не меняет blocking.

**Состояние допуска (P7-10, ADR-0014c §2).** Входная policy_revision в прогоне — текст A/B из files_json (A revision=1, B отсутствует → "1/0"). Проверить согласованность с quality_policy.revision (A). Для default observe записать принятую политику умолчания с files_json=[] и "0/0". При первом отказе импорта только gate.import_failed без фиктивной строки и FK. При недоступном ядре после успешного импорта source=host и действительный FK. Событие отказа импорта запрещает допуск по прошлому результату до свежей проверки.

- quality_gate_state по attempt_id хранит rev для CAS, текущий input_id, head, фазу, ссылку на последний run или отказ импорта, question_id, запрет несверенного эффекта и единственное следующее действие. Выбор вопроса и конкурирующие операции меняют одну ревизию. generation начинается с 1 и возрастает при смене входа или головы. При gate.snapshot_failed сохранить ссылку на событие и запрет прежнего допуска, input_id до полного снимка допускает null. Хранить wait_core и состояние сверки. Для каждой пары (attempt_id,input_id) хранить ссылку на последнюю применимую строку, исключая отозванные, и остаток действия. При смене generation перепроверять основание по §2.1. При событии gate_effect_pending запрет по ключу процесса сохранять до доказанной сверки даже после отмены. До появления input_id хранить action_id права чтения и фазу возврата без quality_gate_intent. При recheck сохранять ссылку на факты. Фазы и блокировки независимы по ADR-0014c §2.3. По ADR-0014c §2.3 хранить refresh и остаток ожидания по паре, отложенное основание без question_id, ссылку на поручение review_pending со статусом pending/issued/revoked и привязкой T28. При T44 сохранять отдельно от ссылки импорта приостановленное действие, факты или поручение и отметку о смене головы T56. Для S1 хранить вид требования work либо policy_fix, исходные head и input_id, ссылку на отклонение и вопрос S7 при наличии. Для policy_fix брать run_id из gate.policy_blocked даже при source=host. Хранить по (attempt_id,run_id,номер выдачи) id продолжения, generation, состояние pending/issued/consumed/revoked, ссылку на отчёт и расход. Только одно живое право на результат. Для T47 обе причины изменения хранить в событии gate.policy_blocked, отдельно от пустого списка находок хоста.
- quality_gate_intent по run_id хранит command_id или ключ действия, attempt_id, input_id, снимок плана, ссылку на предшествующий результат, состояние, дедлайн и ключ outbox. Уникальны ключ действия и активное намерение попытки. Для ожидания закрыть намерение строкой deferred и сохранить ссылку на продолжение в состоянии. Сохранять manual_id либо null и связь с предыдущим намерением при пересъёме базы.
- quality_gate_manual по (attempt_id,input_id) хранит question_id, резерв held/spent и ссылку на намерение. Исполнение ожидающего резерва обновляет ссылку атомарно. До отправки отозвать только намерение, резерв оставить held с историей, при возврате ключа не создавать второй. Идентификатор manual_id неизменен. У stale всегда owner_rerun=0, факт старта и доказательство отзыва учитывать отдельно у резерва (§2.3).
- Журнал фактических процессов на узле уникален по (run_id,check_id,side,ordinal), хранит порядок, fence, дедлайн, состояние и ссылки §1.3. isolation_json — массив по тем же ключам. Утрата доказательств → сверка §2.1. Для измерений и прогрева до подтверждения сохранить ссылку и хэш отдельного факта §2.1 с phase, index, sample_us и нормализованным отпечатком. При потере журнала действуют три SQL NULL по ADR-0014c §2.3. Состояния узла и история fence по E01–E18 обязательны. Для состоявшегося запуска write_outside_tree по D159 — enforced на Linux, unverified на Mac независимо от сети. Порядок резервирования до resolve и проекции отказов до spawn определены в ADR-0014c §2.3. Пустые массивы только без зарезервированных шагов. Невосстановимый журнал → SQL NULL во всех трёх полях.
- quality_gate_effect на controller хранит project_id, task_id, исходный attempt_id, ключ процесса (уникален), node_id, fence, срок, состояние, ссылки R14, ревизию и ожидающее действие. Уникальна открытая строка по (project_id,task_id) во всех попытках. Отмена не удаляет её. Историю выдач fence сохранять, при доказанном отсутствии старта переиспользовать строку только под новым fence. Для закрытой попытки разрешена только служебная сверка запрета по ADR-0014c §2.3. В журнале узла сохранять применённое правило ОС и доказательство отдельно от GateFacts. Для E18 старый ключ закрыт, следующий ordinal резервируется в сохранённом намерении. Отозванная доставка без запуска не меняет индекс измерения.

В транзакции выделять task_seq по ADR-0014c §2.1. Уникальный частичный индекс на (attempt_id,input_id) при owner_rerun=1 дополняет уникальный ключ активного намерения ручного запуска по той же паре. Только принятое событие guidance хранит границу task_seq, предшествующие строки исключить до выбора двух исходов. Индексы: `quality_gate_run(task_id, task_seq)`, `quality_gate_run(attempt_id)`. Инварианты: `status='red'` ⇒ `error_fingerprint IS NOT NULL`; **«два одинаковых провала подряд»** — последние два `red` одной цепочки попыток задачи с равным `error_fingerprint`, **промежуточные `insufficient`/`stale`/`tool_error` цепочку не рвут**, а `passed` или `red` с другим отпечатком рвут; запись не изменяется (append-only, как `evidence`: пересчёт — новая строка); запись после ожидания хоста — через шлюз текущей работы (P3D-02b). Секретов и сырых логов команд в строках нет (результаты — артефактами по ссылке, R14). Счётчик «два одинаковых провала подряд» проверяется по двум последним passed/red цепочки задачи после guidance без фильтра отпечатка до LIMIT 2. Для основания первая строка обязана иметь текущий рассматриваемый run_id (ADR-0014c §2.3), отдельной таблицы нет.

## 7. Журнал, outbox, inbox (модуль `storage`)

```sql
event(                      -- journal: добавляется, не меняется
  seq INTEGER PRIMARY KEY AUTOINCREMENT,           -- локальный порядок
  id TEXT UNIQUE, origin_node_id TEXT, origin_seq INTEGER, source_ts INTEGER, received_ts INTEGER,
  confidence TEXT,   -- observed|reported|reconciled|inferred|coalesced
  prev_hash TEXT, hash TEXT,   -- хэш-цепочка журнала (Q-12, принято для v1): hash = SHA-256(canonical(объект формата строки)), формат — колонка `hash_format` (P3A-05c, ниже); цепочка **по источнику** (origin_node_id), prev_hash = hash предыдущей записи этого источника, у первой — фиксированная константа; проверка — при старте и по расписанию, расхождение → health `down` для журнала и событие `journal.tamper_suspected`
  -- **canonical (T141, M-1):** JSON по RFC 8785 (JCS): ключи по кодовым единицам UTF-16, без пробелов, числа и строки — сериализация ECMAScript; допустимы только простые объекты (прототип `Object.prototype` или `null`), массивы, строки, конечные числа, `true|false|null` (`Date`, `Map`, `Set`, экземпляры классов — ошибка записи); `undefined` у **ключа объекта** пропускается (семантика JSON/JCS для отсутствующего члена; `{a:undefined,b:1}` → `{"b":1}`), `undefined` в массиве и на верхнем уровне — `payload_not_canonical` (T160, N-2: правится код `hash-chain.ts`, схема остаётся); отсутствующий `payload` → `null`; вход SHA-256 — UTF-8; константа первой записи — 64 символа `0`; `entity_refs` — массив `{type, id, rev}` (`type`, `id` — непустые строки, `rev` — целое ≥ 0)
  actor_json, action, reason, permission_json, command_id, correlation_id, causation_id,
  entity_refs_json,  -- [{type,id,rev}]
  result TEXT, payload_json,
  hash_format INTEGER NOT NULL DEFAULT 1,   -- миграция 0012 (P3A-05c): формула `hash` этой строки; добавлена ADD COLUMN и потому в базе стоит после колонок аудита
  -- **формат 1** (строки до P3A-05c; не переписываются): {prev_hash, id, origin_node_id, origin_seq, action, entity_refs, payload}.
  -- **формат 2** (запись пишет только его): те же семь и hash_format = 2, actor, reason, permission, command_id, correlation_id, causation_id, result, confidence, source_ts. actor и permission — разобранные actor_json и permission_json; отсутствующее значение — null; текст берётся таким, каким его вернёт база (одиночный суррогат — U+FFFD).
  -- **не входят:** seq (локальный порядок, у каждого узла свой), received_ts (часы получателя), created_at, updated_at, created_by (служебные, производные от покрытого).
  -- проверка считает строку формулой её формата; неизвестный hash_format — запись испорчена. Сцепление по prev_hash от формата не зависит, но номер формата по источнику не убывает (D814): строка формата 1 после строки формата 2 — запись испорчена, в том числе в хвосте; у каждого origin_node_id счёт свой. Получатель записи другого узла считает хэш формулой её формата, незнакомый формат — отказ приёма; конверт передачи обязан нести номер формата.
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
Единая схема поверхностей: `B1…B22`, `U1…U6` (ADR-0004 §3) и **`B5/<имя события>`** (адаптер событий P3C-03 пишет по строке на каждое из 16 имён: принято хостом или отказ). Формат `surface` проверяет одна `CapabilityRowSchema` (`src/core/ports/capability-row.ts`, P3C-05c; C-PORTS-1 1.4); `available` схема принимает как `0`/`1` (строка БД) или булево и возвращает булево/`null`, иные значения отвергаются; P3C-03 использует её же вместо собственного `CapabilityRecord`. **Закрытый перечень `detail` (T325, п.5):** `found` — поверхность найдена (`available=1`); `found_partial` — найдена частично (`available=1`, часть членов отсутствует); `absent` — отсутствует (`0`); `accepted` — хост принял имя события (`B5/<имя>`, `1`); `host_rejected` — хост отказал в имени (`0`); `probe_failed` — проверка не удалась исключением или отказом/таймаутом живого чтения (**`0`**, T428 R-04: сбой не доказывает отсутствия, но блокировка читает его как отсутствие; от `absent` отличается только `detail`); `not_probed` — зондом не проверяется (`NULL`); `client_reported` — строка `U1…U6`, отчёт клиента (P4-01b; `0`/`1`). **`detail` обязателен (T380, ревью P3A-09 R-01):** столбец `NOT NULL` с `CHECK` на восемь кодов в DDL (миграция замораживается замком); поверхность, которую зонд не проверяет, пишется как **`available = NULL`, `detail = 'not_probed'`**; код записывает **писатель** (зонд P3C-05b, адаптер событий P3C-03b, клиентский отчёт P4-01b) в `CapabilityRow`, а `storage` ничего не выводит: NULL в `detail` и коды вне перечня невозможны (прямая вставка → `SqlConstraintError`), правила «NULL читается по `available`» нет. Соответствие: `B5/<имя>` — `accepted` (`1`) или `host_rejected` (`0`); `U1…U6` — `client_reported`. `CHECK (length(node_id) > 0)` и `CHECK (length(surface) > 0)` — часть DDL. **Чтение недопустимой строки:** `listCapability(reader, nodeId)` возвращает `{rows, invalid}` — строки, не прошедшие `CapabilityRowSchema` (например, `B5/<имя>` старого события, убранного новой версией плагина), **пропускаются и считаются** в `invalid`; сырой `ZodError` наружу не выходит; вызывающий (композиция) пишет в журнал хоста счётчик `capability_row_invalid`; пропущенная поверхность для правил блокировки — отсутствующая строка (fail-closed по P3C-05). **Правило отказа по умолчанию (T427 D-01, уточнено по ревью T428):** поверхность **доказана** только при `available = 1`; **любое другое** — `0`, `NULL` (`not_probed`), отсутствующая или недопустимая строка — **не даёт права на действие**. Причина различается по `detail`, а не по `available`: доказанное отсутствие (`absent`/`host_rejected`) → прежние ключи `blocked.*_missing` (`ADR-0004` §3.1); всё остальное (`probe_failed`, `not_probed` у **требуемой функцией** поверхности, нет строки, строка недопустима) → единственный ключ `blocked.capability_unknown` (T483; имена вердикта `absent`/`unknown` внутренние, ключами не являются). Поверхности, которые не требует ни одна функция зонда (B10, B17), `NULL` не блокирует. `probe_failed` пишется как `available = 0` (так в коде и в перечне выше), `NULL` — только `not_probed`, и NULL **не читается** как «не блокировать». **Отказ зонда отражается в БД (T428 R-02):** при отказе зонда по каждой зондируемой поверхности пишется строка `available = 0, detail = 'probe_failed'` с новым `probed_at`; строки прошлого успешного зонда со старым `available = 1` не остаются. Правило — чистая функция `surfaceVerdict(row|null) → "proven"|"absent"|"unknown"` в `src/core/capabilities/` (P3C-05b); `blockedFeatures` блокирует всё, что не `proven`. **Политика `detail` одна для всех писателей:** короткий код из закрытого перечня (`host_rejected`, `absent`, `probe_failed`, …) — **текст отказа хоста и `originalDetail` не записываются** (могут нести данные). **Владелец записи:** `recordCapability(tx, row)` и чтение `listCapability(reader, nodeId)` — модуль `storage` (P3A-09); композиция P3C-06 даёт адаптерам функцию записи; `node_id`, `probed_at`, `sdk_version` ставит композиция. Запись — `INSERT … ON CONFLICT(node_id, surface) DO UPDATE` (строка зонда перезаписывается: это состояние, а не журнал).
**Допустимые операторы записи и дедупликация (T106, N-01; проверяемые условия).**
- **`event` (журнал).** Триггер `event_no_replace` (`RAISE(ABORT)`) **отвергает любую вставку с существующими `seq`, `id` или парой `(origin_node_id, origin_seq)`**, включая `INSERT OR IGNORE`, `INSERT OR REPLACE` и `ON CONFLICT … DO NOTHING/UPDATE` (они падают с `SqlConstraintError: event is append-only`); `UPDATE`, `DELETE`, `REPLACE` запрещены триггерами. Дедупликация события — **`SELECT` по паре `(origin_node_id, origin_seq)` и затем `INSERT` в одной единице работы** (порт: `findEventByOrigin` + `append`, P3A-05); найдено — возвращается существующий `id`, вставки нет. Конфликтная вставка, дошедшая до схемы, — сигнал ошибки кода, а не штатный дубль: `RAISE(IGNORE)` не используется, чтобы повтор не скрывал дефект.
- **`inbox` (дедупликация входящих, ТЗ R18).** Таблица изменяемая (`processed_at`, `result`): допустимо **`INSERT … ON CONFLICT(source, source_key) DO NOTHING`** (или `INSERT OR IGNORE`); `changes = 0` означает «уже получено» — повторная обработка не запускается. `DELETE` — только очистка (retention). **Объём и срок хранения `bb:` (T229, R-04):** в `inbox` попадают только события **тредов Империума** (фильтр адаптера, P3C-03b); обработанные строки (`processed_at IS NOT NULL`) старше `retention.inbox_days` (по умолчанию 14) удаляются очисткой P8-09; необработанные не удаляются.
- **`outbox`.** `INSERT … ON CONFLICT(dedupe_key) DO NOTHING` допустим (`changes = 0` — намерение уже записано); смена `state` — условным `UPDATE … WHERE state=?` (единственный драйвер, ADR-0003 §2). **Повтор `dedupe_key` (T192, решение по P3A-06):** тот же ключ с тем же намерением (`kind`, `effect_class`, `target_node_id`, канонический `payload`) → `duplicate=true`; **иной `kind`, класс эффекта, узел или содержимое → отказ `dedupe_conflict`, единица работы откатывается** (молча «уже записано» скрыло бы ошибку вызывающего, в том числе подмену `mutating` на `read` под одним ключом). Другие `id`, `createdAt`, `correlationId`, `causationId`, `next_at`, порядок ключей `payload` повтором не считаются различием. **Требование к вызывающим:** содержимое намерения выводится только из данных команды (идентификатор, время и случайные значения — в столбцах, не в `payload`); повтор команды перехватывается на `command_log` (`findCommand`) **до** `enqueue`, поэтому конфликт возможен только при недетерминированном построении намерения — это ошибка вызывающего, а не штатный повтор. `markUnknown` допустим **только для `mutating`**: иной класс → `effect_class_mismatch` (состояние строки не меняется).
- **`command_log`.** `INSERT … ON CONFLICT(command_id) DO NOTHING`, затем `SELECT` исхода. **Время (T203, F-10):** `created_at`/`updated_at` — время **сервера** (`now` ядра), `issued_at` клиента хранится только в `outcome_json` и на порядок не влияет; детерминированный `rejected` пишется с `event_id = null`.
- **Что гарантирует схема, а что порт.** Схема: уникальность, триггеры неизменяемости журнала, ограничения словарей — действуют при любом порте и любом операторе. Порт и ядро: выбор допустимого оператора (SELECT→INSERT для `event`, `ON CONFLICT DO NOTHING` для `inbox`/`outbox`/`command_log`), атомарность в единице работы и отказ записи после завершения транзакции, в режиме чтения и в безопасном режиме. Тесты P3A-05: дубль пары → `SELECT` находит существующий `id`, второй строки нет, исключения нет; прямой `INSERT OR IGNORE` дубля пары → `SqlConstraintError` (литерал); повторное входящее событие → `changes = 0`, обработчик не вызывается второй раз.

`attention_queue` — **проекция** `observability`, пересобираемая из журнала; не источник истины.

## 7a. Подтверждение владельца, health, комиссар (ADR-0011, ADR-0012)
`owner_credential` (`id`, `kind` ∈ `passphrase_scrypt|webauthn`, `public_key`, `kdf_params` (соль, N, r, p), `created_at`, `revoked_at`; **приватных значений нет**), `approval` (`command_id PK`, `env_mode`, `payload_hash`, `nonce UNIQUE`, `not_after`, `proof_kind`, `outcome`, `created_at`), `host_environment` (`node_id`, `host_id`, `provider`, `env_mode` ∈ `P|G` (ось файлов/данных), `isolation` ∈ `gateway_only|enforced` (ось процесса/сети; независима), `topology_checked`, `method`, `evidence_level`, `at` — результат preflight режима среды, ADR-0011 §2.1), `approval_lockout` (`until`, `failures`), `health_check` (`name PK`, `state`, `since`, `detail_json`, `observed_at`), `health_event` (переходы), `commissar_intervention` (`id`, `rule`, `reason`, `observed_json`, `action`, `result`, `task_id`, `attempt_id`, `at`), `retry_policy` (`scope`, `max_attempts`, `backoff_json`, `same_failure_limit`). **`retry_policy` (T237):** значения по умолчанию — константы ядра (ADR-0003 §2, «Политика диспетчера»), строка таблицы переопределяет `max_attempts`/`backoff_json` по `scope`; `same_failure_limit` читает надзор (P6B), не диспетчер. **Пределы надзора (T1151 M3; решения владельца В2, В4; миграция `0340`, P6B-06):** к таблице добавляются колонки `max_continuations`, `max_nudges`, `max_status_requests`, `no_executor_window_ms` (целые от 1 либо `NULL`; проверка — триггерами, `same_failure_limit` проверяется ими же). Надзор читает строку `scope = 'supervision'`; `NULL` или отсутствие строки — умолчания 3, 2, 1 и 3 600 000, для `same_failure_limit` — 2. До `0340` настраивается только `same_failure_limit`. **`meta` (T301, M-09):** `owner_recovery_hash` (sha256 кода восстановления), `owner_recovery_pending` (публичный ключ, параметры KDF, `hash` нового кода, `effective_at`; секретов нет), `owner_proof_enabled_since` (момент включения флага, S3-01). **`approval_lockout` (T336, S3-02):** `key TEXT NOT NULL PRIMARY KEY` (`<credential_id>|<via>` для подписей и `unlock|<credential_id>` для кодов), `failures INTEGER NOT NULL`, `locked_until INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`; пишется вне единицы команды (ADR-0006 §2). **Служебные ключи сверки `meta` (T343, R-09):** `dispatch_first_miss:<dispatch_id>` (момент первого «не найден», пишет сверка; удаляется при `bound` и `done`), `dispatch_retried:<dispatch_id>` (значение — `outbox.attempts` на момент `release` для повтора; пишет сверка при освобождении; удаляется при `bound`/терминальном состоянии), `send_first_miss:<intent_id>`, `send_retried:<intent_id>` (то же для `send`). Секретов нет. **`task_graph_rev:<campaign_id>` (T398, PR-02b):** версия графа зависимостей кампании — каноническое неотрицательное десятичное целое; нет ключа = `"0"`; увеличивается условным `UPDATE … WHERE value = ?` в той же единице работы, что и запись ребра; пишет только `recordTaskDependencies`.

## 8. Upstream (модуль `upstreams`)

`upstream_component` (`source_url`, `subdir`, `baseline_commit`, `license_spdx`, `license_file_hash`, `imported_paths_json`, `variant` ∈ `builtin|fork|mechanism|clean_room`, `local_patches_ref`), `upstream_candidate` (обнаруженный коммит), `upstream_decision` (`not_applicable|deferred|ported`, `analysis_json`, `decided_by`, `accepted_in_release`).

**Правила чтения и записи (P8-05, P8-05b, P8-05c; D495).** Строка `upstream_component` равна записи файла реестра выпуска: её приводит к файлу загрузка реестра, базовый коммит решением не сдвигается. Решение неизменяемо; отмена — новая строка `deferred` со ссылкой `analysis_json.revokes`, поэтому действующее решение кандидата читается только функцией `activeDecision` — подсчёт `deferred` по колонке принял бы отмену за отсрочку. Лицензия коммита кандидата и признак миграции в `upstream_candidate` не хранятся: перед решением `ported` их читают у источника, в журнал они попадают в событии команды.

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
