# План P3C. Адаптер BB, зонд возможностей, живые контрактные тесты

Статус: проект на ревью. Этап ТЗ: P3. Общие соглашения — `README.md` §2. Задачи `P3C-NN`.
Основание: ADR-0004 (перечень поверхностей B1–B22, U1–U6, контрактные тесты §5), ADR-0005 §1, §2а, T009 `sdk-probe-results.md`, `bb-extensions.md` (E1–E6), контракт C-BBA-1.
Область записи: `plugins/imperium/src/adapters/bb/**`, `plugins/imperium/src/core/ports/**`, `plugins/imperium/src/core/capabilities/adapter-capability.ts`, `plugins/imperium/tests/support/fake-bb.ts`, `plugins/imperium/tests/live/adapter/**`, `plugins/imperium/docs/compatibility.md`, `plugins/imperium/src/composition/adapter-bb.ts`, `server.ts` — только строка регистрации у владельца файла (README §2.3).
Версия SDK для компиляции: `@get-bb/plugin-sdk` 0.6.255 (хост BB 0.52.0, `T009` §3.3 п.1; решение D7: `engines.bb` не ниже 0.52.0, SDK 0.6.255 проверен запуском; Q-11 закрыт).
**Нумерация тестов.** Контрактные тесты ADR-0004 (`A-1…A-5`, `H-1`, `H-2`, `M-1`, `B-1`, `B-2`, `D-1`, `S-1`, `N-1`, `G-1`, `ADR4:TL-1`, `R-1`, `C-1`, `P-1`, `P-2`, `U-1…U-5`) пишутся с префиксом `ADR4:`, чтобы не путать со сценариями `A01…A84`; тесты ADR-0011 §5 называются `ADR11:ASR-T1…ASR-T10` (коллизия `T-1` снята в архитектуре: у ADR-0004 `ADR4:TL-1`).

## P3C-01. Порты адаптера и двойник `fake-bb`

- **Результат:** порты ядра (`ThreadsPort`, `ProjectsPort`, `HostsPort`, `ProvidersPort`, `SkillsPort`, `McpRuntimePort`, `SecretsPort`, `ClockPort`, `HttpIngressPort`, `AgentToolsPort`, `CliPort`, `EventsPort`), тип `AdapterError` (поле `reason`, ADR-0004 §2а.3), **уникальные имена мутирующих методов** (ADR-0007 §3 п.4 (i)): `ThreadsPort.spawnThread`, `ThreadsPort.sendToThread`, `FederationOut.sendToNode` (голые `spawn`/`send` методами порта не называются), тестовый двойник со внедрением отказов.
- **Файлы:** `src/core/ports/*.ts`; `tests/support/fake-bb.ts` (+ `fake-bb.test.ts`), `tests/support/ports-contract.test.ts`. Порты хранения (`SqlPort`, `KvPort`) уже в P3A.
- **Вход:** ADR-0004 §1–§2; образец `plugins/firstmate-crew/server/bb-ports.ts` (по смыслу, не копирование — `donors.md`).
- **Выход:** C-BBA-1 версия 1; закрытый список кодов `AdapterError`: `AdapterUnsupported`, `AdapterTimeout`, `AdapterRejected`, `AdapterUnavailable`, `AdapterUnknownOutcome`; `Result<T,AdapterError>`; двойник умеет: пагинацию `threads.list` (страницы по 50), потерю ответа `spawn`, дубликаты и пропажу событий, «фантомный» тред `created+deleted`, смену часов. **Форма `ThreadsPort` и `AdapterError` — ADR-0004 §2а** (словарь статусов, `sendToThread` с `delivery`, `listThreadEvents` с `text`/`detail` и `nextAfterSeq`, `listQueuedMessages`, `archiveThread`, `stopThread`, метаданные `absent/dispatch/mirror/invalid`); `adapterErrorForTimeout` в `ports` **не живёт** (правило адаптера, P3C-02); остальные порты минимальны и расширяются по расписанию `contracts.md` (P3C-03…06, P6A-07, P31-06).
- **Зависит от:** P3A-02, P3A-03.
- **Проверки:** (1) Порт не отдаёт сырой DTO BB: набор ключей возвращаемого объекта равен полям доменного типа (литеральный список). (2) Двойник: `spawn` с настроенным «потерять ответ» создаёт тред и обрывает вызов ошибкой уровня SDK (`FakeBbConnectionLost`); последующий `list` видит тред; превращение в `AdapterUnknownOutcome` — P3C-02 (7). (3) Снято: правило таймаута (`AdapterUnknownOutcome` вместо `AdapterTimeout`) — адаптер, P3C-02 (7) (ADR-0004 §2а.5). (4) Тест архитектуры P3A-02 проходит с новыми каталогами. (5) Статусы: `ThreadStatusSchema` принимает ровно `["active","error","idle","pending","starting","stopping","unknown"]` (литерал); значения `failed` нет (ADR-0004 §2а.1). (6) `fake-bb` типизирован `satisfies Pick<PluginBbSdk["threads"], …>` против SDK 0.6.255 **без приведений `as unknown as`, `as any`, `<T>x` и `as <Тип SDK>` на целом объекте** (охрана по AST ловит `AnyKeyword` и `TypeAssertion`) (проверка: в файле двойника нет таких приведений, охрана по построению: любое `as`, кроме `as const`, и любое `<T>x` — нарушение; P3C-01b; значения вне enum SDK не выдаются); формы `get`, `send`, `stop`, страниц событий — как в SDK; допущения помечены `ASSUMPTION` со ссылкой на P3C-07 (§2а.6). (7) Метаданные: разбор сырого ввода хоста (`ImperiumMetadataFromHostSchema`) — корректные → `dispatch`, нет → `absent`, `kind="mirror"` без ключей dispatch и с `providerId=imperium-mirror` → `mirror`, `kind="mirror"` с ключами dispatch → `invalid`, мусор → `invalid` с `raw` (без исключения). **(7а) Идемпотентность:** `ThreadSnapshotSchema.parse(s)` равен `s` для каждого из четырёх состояний `imperium` (литералы); сырой ввод хоста снимок отвергает; точный список экспортов `ports` закреплён литералом (включая `threadStatusFromHost`, `ImperiumMetadataFromHostSchema`, `AbortSignalLike`); `const s: AbortSignalLike = new AbortController().signal` компилируется. (8а) `ThreadEnvironment` — литеральное объединение ADR-0004 §2а.2: `{type:"project-default"}`, `{type:"reuse",environmentId}`, `{type:"host",hostId,workspace:…}` присваиваемы; `{type:"worktree"}`, `{type:"provider",…}` — `@ts-expect-error`; вход `ImperiumMetadataFromHostSchema` — `{pluginMetadata, providerId}`. (8) Ошибка отказа хода доходит до ядра: `ThreadEvent.detail`/`failedTurn` на двойнике. **Негативные:** `@get-bb/*` в `src/core/ports` — нарушение; в `src/core/ports` нет функций, кроме перечисленных в C-PORTS-1 (чистые конструкторы и отображения по литеральным таблицам; точный список экспортов, проверка по ключам, не регулярным выражением по тексту).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/ports tests/support`
- **Ворота:** G1.
- **Интеграция:** после P3A-02b; от `fake-bb` зависят тесты P3D, P6B, P5.
- **Закрывает:** R02-01, R02-04, R06-03 (передача оригинала ошибки).

**P3C-01b** (попутная, T098; отдельной карточки нет): закрыты замечания низкой серьёзности QA-T091-01…05 к P3C-01 — пустой и пробельный `environmentId` у `reuse` отклоняется, `personal` строгий; не-объект в `pluginMetadata` → `invalid`, а не `absent`; `beforeCreation:false` не теряется; `ThreadEvent.detail` — `string | null`; охрана приведений типов в двойнике — по конструкции, признак тестового файла совпадает с правилом теста границ (ADR-0007). Commit `31e664de`; контракт C-PORTS-1 1.0 без смены версии.

## P3C-02. Адаптер потоков: `spawnThread`, `get`, `list`, `events`, `sendToThread`, `stop`, метаданные

- **Результат:** `ThreadsPort` (`spawnThread`, `sendToThread`, …) поверх `bb.sdk.threads.*` (B1–B4); хостовые вызовы `….threads.spawn|send` — только в `src/adapters/bb/threads.ts` и `src/adapters/bb/threads.test.ts`.
- **Файлы:** `src/adapters/bb/threads.ts` (**единственная реализация `ThreadsPort`; единственный файл, где разрешён вызов хостовых `bb.sdk.threads.spawn`/`send`** — точный путь исключения в тесте границ P3A-02, проверка (6); любой другой файл и обходы `["spawn"]`/`{ spawn }` — нарушение), `src/adapters/bb/dto-mapping.ts` + тесты на двойнике SDK. Файл не переименовывается и не разбивается на каталог `threads/` без изменения карточки P3A-02 и ADR-0007 §3.4.
- **Вход:** ADR-0004 §2, B1–B4; ADR-0005 §1 п.4, §2; T009 п.2, п.3.
- **Выход:** `spawnThread` (хостовой `threads.spawn`) всегда передаёт `providerId`, `model` и `environment` (по умолчанию `{type:"project-default"}`); заголовок треда начинается с «[Империум] »; `pluginMetadata.imperium{clusterId,dispatchId,assignmentId,attemptId,epoch,fence,payloadHash}`; `agentContextSeed` не передаётся (поле только у `threads.fork`); ошибка 400 → `AdapterRejected`; `502 dispatch_hook_failed` → `AdapterRejected` с признаком `before_creation=true`.
- **Зависит от:** P3C-01, P3A-02b, P3A-02c, P3A-01b.
- **Проверки:** (1) Хостовой вызов `threads.spawn` на двойнике получает ровно объект `{projectId:"p1",prompt:"…",providerId:"claude-code",model:"claude-sonnet-5-5",environment:{type:"project-default"},title:"[Империум] …",pluginMetadata:{imperium:{…}}}` — сравнение с литералом. (2) Источник модели — `threads.defaultExecutionOptions` или событие `client/turn/requested` (строка треда модели не несёт, ADR-0004 §2а.2); наблюдаемая модель — `ThreadSnapshot.model`; сверка с запрошенной — P3D-02 (отдельного поля `modelObserved` в порте нет). (3) `spawn` без `environment` невозможен: функция не принимает пустое значение (тип) — и тест на `HTTP 400 invalid_request` от двойника сохраняет `original_detail`. (4) `threads.list` с `includeHidden:true` и фильтром `originPluginId` собирает все 3 страницы по 50 (всего 120) и возвращает 120. (5) `stop` на двойнике, который не подтверждает, возвращает `stopping`, а не `confirmed`. (6) `sendToThread` отправляет текст, в котором **ровно один** маркер `⟦imperium:msg:<id>⟧`; маркер строит вызывающий (`orchestration` из `outbox.id`, ADR-0004 §2а.2); текст без маркера или с двумя и более → `AdapterRejected reason=invalid_request`, `beforeCreation=true`, хост не вызывается; режим хоста — `queue-if-active` (на `idle` → `delivery:"sent"`, на `active` → `"queued"`). (7) На двойнике: потеря ответа `spawn` → `AdapterUnknownOutcome`; зависание после создания + таймаут адаптера → `AdapterUnknownOutcome` (не `AdapterTimeout`); `502 dispatch_hook_failed` → `AdapterRejected`, `beforeCreation=true`, `reason=dispatch_hook_failed`, `originalDetail` = тело 502; `HTTP 400` → `reason=invalid_request`; таймаут `getThread` → `AdapterTimeout`. (8) Каждый результат `getThread`/`listThreads`/`spawnThread` проходит `ThreadSnapshotSchema.parse` **и повторный разбор равен результату** (все четыре состояния `imperium`), набор ключей — литеральный список; неизвестный статус хоста → `unknown`, без исключения; `error`+`failedTurn` → `ThreadSnapshot.failedTurn`. (9) Сверка `send`: `sendToThread` возвращает `delivery`; маркер находится в `ThreadEvent.text` на второй странице событий (`nextAfterSeq`) и в `listQueuedMessages`; правило единого драйвера для `stopThread`/`archiveThread` охраняет тест границ (P3A-02d, ADR-0007 §3.4(i)); адаптер его не проверяет. (10) `spawnThread` с парой `nodeId+hostId` передаёт в `threads.spawn` `environment:{type:"host", hostId:"h7", workspace:{type:"managed-worktree", baseBranch:{kind:"named", name:"main"}}}` (литерал на двойнике); при `host_id=NULL` — `{type:"project-default"}`. **Условия T107 (ADR-0004 §2а.5а):** (11) после `AdapterUnknownOutcome` хостовых вызовов нет: медленный `get` предпроверки + короткий таймаут → `spawnCalls = 0`, отказ определённый (`beforeCreation=true`); отмена до `spawn` — хост не вызывается; (12) `getPluginMetadata` → 404 у одного треда списка **с подтверждением `getThread`→404** → `listThreads` успешен, результат — литерал без этой строки; при успешном `getThread` строка остаётся при успешном перечитывании метаданных, **повторный 404 при живом треде → отказ всего списка `AdapterUnavailable`**; `route_not_found` → `AdapterUnsupported`, не пустой успешный список; **иная ошибка чтения метаданных → отказ всего `listThreads`** (`AdapterUnavailable`/`AdapterTimeout`), состояние `invalid` для сбоя чтения не используется (условия T113, ADR-0004 §2а.5а — реализует P3C-02b); в снимке списка `model=null`, `failedTurn=null`. **Негативные:** `parentThreadId` принимается только для треда того же сервера (иначе `AdapterRejected local_parent_only`, инвариант 5).
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/threads src/adapters/bb/dto-mapping`
- **Ворота:** G1; живая проверка `ADR4:A-1`, `ADR4:A-3`, `ADR4:A-5` — P3C-07.
- **Интеграция:** после P3C-01.
- **Закрывает:** R11-02 (запуск), R18-05 (часть), R08-07 (часть), R11-22 (часть: хостовые вызовы только в `threads.ts`).

## P3C-02b. Доработка адаптера потоков: чтения, метаданные, бюджет времени

- **Результат:** адаптер потоков выполняет условия T113 (ADR-0004 §2а.5а): чтения прекращаются после результата, остаток бюджета изменяющего вызова не меньше литерала, 404 метаданных подтверждается `getThread`, сбой чтения метаданных не выдаётся за `invalid`, коды отказа — по перечню. Ревью P3C-02 (T105, T111: N1–N5).
- **Файлы:** `src/adapters/bb/{threads.ts,dto-mapping.ts}` + тесты (те же файлы, что у P3C-02); JSDoc портов (`listThreads`, `ThreadSnapshot.model`, `sendToThread`) — владелец портов P3C-01.
- **Вход:** ADR-0004 §2а.5а; ревью T105, T111.
- **Выход:** C-PORTS-1 1.0 без смены формы. Литерал `MIN_MUTATING_REMAINING_MS = 1000`.
- **Зависит от:** P3C-02.
- **Проверки (литералы на двойнике):** условия 1–5 ADR-0004 §2а.5а: (1) хост, игнорирующий сигнал: после результата и ожидания новых хостовых вызовов 0 (`spawn`, `listThreads`, `getThread`); (2) остаток бюджета меньше `MIN_MUTATING_REMAINING_MS` → `AdapterTimeout`, `beforeCreation=true`, `spawnCalls=0`; больше — вызов выполняется; (3) 404 метаданных + успешный `getThread` → строка остаётся при успешном перечитывании (**повторный 404 → отказ всего списка `AdapterUnavailable`**); 404 у обоих → исключена; `route_not_found` → `AdapterUnsupported`; (4) сбой не-404 → весь `listThreads` отказывает литеральным кодом, `invalid` не создаётся; (5) таблица кодов отказа — по одному тесту на код.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/threads src/adapters/bb/dto-mapping`
- **Ворота:** G1; живые проверки (прерывание по `signal`, форма 404 метаданных, остаток бюджета A-2) — P3C-07.
- **Интеграция:** сразу после P3C-02; принять **до P3D-03** (первый потребитель `listThreads` для сверки и стража дубликатов); пункт (1) для `spawn` — до P3D-01.
- **Закрывает:** R18-05 (часть), R11-12 (часть).

## P3C-02c. Доработка адаптера потоков: тесты прекращения чтений, JSDoc, `route_not_found`

- **Результат:** закрыты замечания ревью P3C-02b (T121: S1, M2–M4) и остаток ревью P3C-02 (T105 R3–R5, T111 N9): тест «начатые чтения прерываются», JSDoc портов, `beforeCreation` у `route_not_found` изменяющего вызова, чистка тестов. **Одна карточка** (все правки — файлы пакета P3C, изменения комментариев и тестов; форма C-PORTS-1 не меняется); срок — до P3D-03.
- **Файлы:** `src/adapters/bb/{threads.test.ts,dto-mapping.ts,dto-mapping.test.ts}` (код `threads.ts` не меняется; тесты D-1, D-3); JSDoc (только комментарии, без изменения форм) в `src/core/ports/threads.ts` (владелец портов P3C-01 — тот же пакет P3C).
- **Вход:** ревью T121 (S1, M2–M4), T105 (R3, R4, R5), T111 (N9); ADR-0004 §2а.5а.
- **Выход:** C-PORTS-1 1.0 без смены формы.
- **Зависит от:** P3C-02b.
- **Проверки (литералы):** (1) **S1:** `getThread`: `getPluginMetadata` бросает не-404, `defaultExecutionOptions` висит и запоминает `signal`; после возврата отказа запомненный `signal.aborted === true`; то же для `getThreadMetadata` (`get` бросает, `getPluginMetadata` висит); мутация «убрать `controller.abort()` в `finally`» (`threads.ts:137`) краснит тест (**не эквивалентна**, вывод отчёта автора исправить). (2) **M3:** `route_not_found` изменяющего вызова → `AdapterUnsupported` с `beforeCreation=true` (литерал; решение — ADR-0004 §2а.5а п.5). (3) **M4:** название теста «провайдер и 501 хоста» соответствует проверке (501 через порт) либо сужено; неиспользуемые переменные `twoThreads` убраны; первый тест N1 использует общий помощник. (4) **JSDoc (M2, R3, R5, N9):** `spawnThread` — «с предпроверками (родитель/владелец) остаток бюджета после них должен быть ≥ `MIN_MUTATING_REMAINING_MS`, иначе `AdapterTimeout` до создания»; `listThreads` — «в снимке списка `model=null`, `failedTurn=null`, подробности — `getThread`»; `ThreadSnapshot.model` — источник (`defaultExecutionOptions`/`client/turn/requested`); `sendToThread` — предусловие «ровно один маркер» и режим `queue-if-active`. (5a) **D-1 (QA T120):** тест «подтверждающий `getThread` не стартует при отмене»: после отмены/завершения (проверка `proceed` перед подтверждающим `get`, `threads.ts`) новых вызовов `get` нет; мутация «удалить `proceed` перед подтверждающим `get`» краснит тест. (5b) **D-3 (QA T120):** **код не меняется** — требование arch-fix-26 уточнено: отказ всего списка только при **устойчивом** 404 метаданных (повторное чтение тоже 404) и неподтверждённом удалении; если повторное чтение метаданных успешно, строка остаётся независимо от `deletedAt` (снимок несёт `deletedAt` как есть, решение за потребителем сверки P3D-03); тест QA (404 один раз, повтор успешен, `get` с `deletedAt≠null` → строка остаётся) закрепляется литералом. (5) **R4:** тест (2) P3C-02 различает источник модели (литерал).
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/threads src/adapters/bb/dto-mapping`
- **Ворота:** G1.
- **Интеграция:** сразу после P3C-02b; принять **до P3D-03**.
- **Закрывает:** R18-05 (часть), R11-12 (часть).

## P3C-02d. Доработка адаптера потоков: HTTP 501 изменяющего вызова, источник `deletedAt`

- **Результат:** закрыты замечания ревью P3C-02c (T157: R157-01…R157-04).
- **Файлы:** `src/adapters/bb/{dto-mapping.ts,dto-mapping.test.ts,threads.test.ts}`.
- **Вход:** ADR-0004 §2а.5а п.3, п.5; ревью T157.
- **Выход:** C-PORTS-1 1.0 без смены формы.
- **Зависит от:** P3C-02c.
- **Проверки (литералы):** (1) **R157-01:** `classifyHostError(501, {mutating:true, op:"spawn"|"thread"})` → `AdapterUnsupported` с `beforeCreation=true` (как `route_not_found`); чтение — без поля; `spawnThread` через порт — то же. (2) **R157-02:** источник `deletedAt` — строка списка: строка `deletedAt=null`, `get` `deletedAt≠null`, перечитывание успешно → снимок `deletedAt=null`. (3) **R157-03:** тест M3 «send»: убрать пустую проверку либо считать вызовы внутри подмены и ожидать литерал `1`. (4) **R157-04:** помощник `twoThreads` возвращает только `{ port }`, без неиспользуемых `fake`, `a`, `b` и параметра `get`; «создать двойник» отдельно от «засеять треды», без значений-заглушек `""`. (5) В ADR §2а.5а п.5: `AdapterRejected` у изменяющего вызова означает «до действия» независимо от поля `beforeCreation` (4xx определённый отказ); решение — документ T160.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/threads src/adapters/bb/dto-mapping`
- **Ворота:** G1.
- **Интеграция:** после P3C-02c; принять **до P3D-01** (R157-01), (2) — до P3D-03.
- **Закрывает:** R18-05 (часть).

## P3C-03. Адаптер событий и необязательный хук

- **Результат:** подписка на события BB, запись в `inbox`, хук `message.dispatch` отключён по умолчанию.
- **Файлы:** `src/adapters/bb/events.ts`, `src/adapters/bb/dispatch-hook.ts` + тесты.
- **Вход:** ADR-0004 B5, B6; ADR-0003 §3; T009 п.3–п.4, п.8.
- **Выход:** обработчик пишет строку `inbox` с ключом `bb:<kind>:<threadId>:<observedRev>` и возвращается; доменной логики нет; имена событий, которые хост не принял, пропускаются с записью в `adapter_capability`, не падением; хук регистрируется только при флаге `enableDispatchHook=true`, решение всегда `{action:"proceed"|"wait"|"reject"}` и обработчик **никогда не бросает** (при ошибке — `proceed` и запись в журнал): неверная форма решения ломает все `spawn` (T009 п.3). **Дополняет `EventsPort` (C-PORTS-1 → 1.1)**, вводит фейк событий в `tests/support` (расписание в `contracts.md`).
- **Зависит от:** P3C-01, P3A-06.
- **Проверки:** (1) Два одинаковых события `thread.created` для `thr_1` с `observedRev=3` → одна строка `inbox`. (2) При старте регистрация всех имён списка ADR-0004 B5 вызывается ДО запуска сверки (порядок записан двойником). (3) Хук по умолчанию не зарегистрирован: у двойника ноль регистраций. (4) Включённый хук при исключении внутри логики возвращает литерал `{action:"proceed"}`, не исключение. (5) Событие после перезагрузки плагина не воспроизводится двойником — тест фиксирует, что `inbox` не пополнился и что пропуск закрывает сверка (P3D-01). **Негативные:** обработчик, обращающийся к `threads.spawn`, невозможен (тест архитектуры P3A-02, п.6).
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/events src/adapters/bb/dispatch-hook`
- **Ворота:** G1; живые `ADR4:A-4`, `ADR4:H-1` — P3C-07.
- **Интеграция:** после P3C-02.
- **Закрывает:** R18-09, R03-05 (события удаления), R08-09.

## P3C-03b. Доработка адаптера событий: фильтр тредов Империума и ключи

- **Результат:** закрыты решения T229 по ревью P3C-03 (T215 R-03, R-04, R-05, R-06); срок — **до P3D-01**.
- **Файлы:** `src/adapters/bb/events.ts`, `src/core/ports/events.ts` (только комментарий правила), тесты.
- **Вход:** `contracts.md` C-PORTS-1 1.1 (правило `observedRev`); `data-schema.md` §7 (`inbox`, `adapter_capability`); ревью T215.
- **Выход:** C-PORTS-1 1.1 без смены формы.
- **Зависит от:** P3C-03, P3A-09.
- **Проверки (литералы):** (1) **R-04, фильтр:** композиция передаёт предикат `isImperiumThread(threadId)` (тред известен `execution_attempt.thread_ref`, либо несёт метку `imperium`, `ADR-0004 §2а.4`, либо его родитель/владелец жизненного цикла — тред Империума); событие `thread.created` треда без метки и вне `execution_attempt` → строка `inbox` не создана, счётчик пропусков +1; тред Империума → строка создана. `experimental_thread.events` принимается только для треда с активной попыткой. (2) **R-03:** два `interaction.pending` одного треда с разными `interaction.id` при равном `thread.updatedAt` → 2 строки; две отмены `settled/cancelled` с разными `entry.id` → 2 строки; ключ `cancelled:<entry.id>:<entry.updatedAt>` литерал; без `interaction.id`/`entry` событие пропущено (журнал). (3) **R-05:** название теста (5): «закрытие пропуска сверкой — P3D-01 и живой ADR4:A-4, здесь не проверяется». (4) **R-06:** `CapabilityRecord` заменён `CapabilityRow`, поверхность `B5/<имя>`, `detail` — код (`host_rejected`), текст хоста не записывается; сбой `recordCapability` не прерывает регистрацию 16 имён и запуск сверки.
- **Решения T257 (T215 G-1/G-2, QA T214):** (G-1) `observe` тотальна: `outcome` без строкового представления (`Object.create(null)`) → событие пропущено с записью в журнал, исключение хосту не уходит (тест-литерал, `String(outcome)` в `try`). (G-2) ключ `turn.failed` — `<requestId>:<attemptNumber>`; при отсутствии или недопустимом `attemptNumber` (не целое ≥ 1) — запасной ключ `<requestId>` и строка журнала «attemptNumber missing»; тест: `{requestId:"r1"}` без `attemptNumber` → строка `inbox` с ключом `bb:turn.failed:<threadId>:r1`; `r1:1`, `r1:2`, `r2:2` различны; `a:1`+`2` и `a`+`1` не склеиваются.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/events`
- **Ворота:** G1.
- **Интеграция:** после P3C-03; до P3D-01; параметр `retention.inbox_days` — P8-09.
- **Закрывает:** R18-09 (часть).

## P3C-04. Адаптер хранения, секретов и каталога артефактов

- **Результат:** реализации `SqlPort`, `KvPort`, `SecretsPort`, `ArtifactDirPort` поверх `bb.storage.database()`/`migrate`/`kv`/`experimental_directory()` и настроек `secret:true`.
- **Файлы:** `src/adapters/bb/{storage.ts (с `createHostKv`),storage-start.ts,secrets.ts,artifact-dir.ts}`, `src/composition/storage.ts` (только проводка; ветвление «результат раннера → безопасный режим → `UnitOfWork`» — в `storage-start.ts`, ADR-0007 §3 п.9; T182) + тесты.
- **Вход:** ADR-0002 §1, §8; ADR-0004 B7–B10; решение D6 (Q-04: ключ узла — файл `0600` в `experimental_directory()`).
- **Выход:** единственный доступ к БД — `bb.storage.database()`; `ArtifactStoreUnavailable`, если `experimental_directory` отсутствует; секреты читаются только адаптером и не попадают в ответы RPC. **Дополняет `SecretsPort` (`writeSecret`, `readNodeKey`, `writeNodeKey`) и вводит `ArtifactDirPort` (C-PORTS-1 → 1.2); `ClockPort` не меняется (адаптер часов — P3D-01, T182 S-06)**, фейки (фейк `ArtifactDirPort` — каталог во временной папке и режим «недоступен», `tests/support`).
- **Зависит от:** P3C-01, P3A-04, P3A-04b.
- **Проверки:** (1) Адаптер не экспортирует хэндл БД наружу (тип и тест). (2) При `typeof bb.storage.experimental_directory !== "function"` — ошибка `ArtifactStoreUnavailable`, остальные функции работают. (3) Значение `secret:true` настройки в ответах `rpc` отсутствует (поиск литерала в сериализованном ответе → 0 вхождений). (4) Файл ключа создаётся с режимом `0600` в каталоге `files/` (Q-04) — проверка прав на временном каталоге. **Негативные:** запрос ключа при `key_state='key_missing'` → отказ.
- **Проверки по ревью P3A-04 (T106, N-06, R-06(б)), на двойнике хоста:** (5) `appliedCount()` равен числу строк `_bb_migrations` (одна на оператор); (6) `SQLITE_READONLY` → `SqlReadOnlyError`, `PRAGMA query_only` включается на время `read` и выключается после; запись в режиме чтения и **в безопасном режиме** отклоняется, в том числе утёкшим читателем после `read` (читатель закрывается по выходе); (7) `SQLITE_CONSTRAINT_TRIGGER` (`RAISE(ABORT)`) → `SqlConstraintError`; журнал `event` неизменяем (UPDATE/DELETE/REPLACE/конфликтная вставка отклоняются, дедупликация — `SELECT`→`INSERT`, `data-schema.md` §7); (8) `migrate` отвергает изменённый оператор → `MigrationHostRejected("modified")`, упавший оператор → `"failed"`; порядок операторов миграции сохраняется; незавершённая миграция (операторов применено больше, чем записано версией) обнаруживается: известный префикс — версия достраивается, неизвестные операторы — безопасный режим `schema_too_new`. **`src/composition/storage.ts`** (владелец P3C-04): связка «результат раннера → безопасный режим → `UnitOfWork`»; проверки: (9) `ready` → единица работы пишет; (10) `schema_too_new` и `backup_required` → записи `safe_mode`, чтение работает; (11) миграции выполняются до регистрации обработчиков и ready (ADR-0003 §3 п.1–5); (12) файл без хост-кода (ADR-0007 п.3). Не нарушает `ThreadsPort`/C-PORTS-1.
- **Контрактный набор (T123, R-1/R-2):** адаптер запускает `tests/support/sql-port-contract.ts` на двойнике хоста; **отказ оператора из нескольких инструкций набором не требуется** (его обеспечивает ядро, `verifyMigrationLock`, хост такой оператор принимает); обязательно: автооткат SQLite (`INSERT OR ROLLBACK` и т. п.) сохраняет исходную ошибку, запись после перехваченного автоотката не фиксируется (`TxAbortedError`), отказ `COMMIT` откатывает транзакцию и даёт `TxAbortedError` (T301, D-02); прогон — на двойнике с той же версией `better-sqlite3`, что у сервера BB (13.0.3; фейковый хост SDK).
- **Контрактный набор на двойнике (T182, отклонение 5):** на фейковом хосте SDK либо на двойнике с настоящей `runPluginStorageMigrations` SDK при удержании всех нативных объектов (ADR-0002 §5а); прогон на `better-sqlite3` 13.0.3 — после подъёма версии интегратором, пункт открыт (ADR4:M-2(e)).
- **Проверка (3), уточнение (T182, S-03):** отсутствие значения секрета проверяется в `status()` адаптера и в отказах при сбое хоста; на ответе `rpc` — в задаче, регистрирующей RPC статуса секретов (P3D-01).
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/storage src/adapters/bb/secrets src/adapters/bb/artifact-dir`
- **Ворота:** G1; живые `ADR4:M-1`, `ADR4:B-1`, `ADR4:B-2`, `ADR4:D-1`, `ADR4:S-1` — P3C-07.
- **Интеграция:** после P3C-01, P3A-04.
- **Закрывает:** R19-01, R20-06 (часть), R25-06 (часть).

## P3C-04b. Доработка адаптера хранения по ревью P3C-04

- **Результат:** закрыты решения T182 по ревью T175 (S-04, S-05 фейк, S-08, M-02, M-04, M-06, M-07).
- **Файлы:** `src/adapters/bb/{storage-start.ts,storage.ts,secrets.ts,artifact-dir.ts}`, `src/core/ports/errors.ts` (список причин), `tests/support/fake-artifact-dir.ts` + тесты.
- **Вход:** ADR-0003 §3 п.1 (T182), ADR-0004 §2а.3 (T182); ревью T175.
- **Выход:** C-PORTS-1 1.2 (`reason`: `artifact_store_unavailable`, `key_missing`, `key_file_mode`).
- **Зависит от:** P3C-04, P3A-04c.
- **Проверки (литералы):** (1) **S-08:** исключение раннера (в т. ч. `SqliteError`) и `migration_failed`/`migration_modified` → `startStorage` возвращает отказ `migration_failed`, `UnitOfWork` не создан, обработчики не зарегистрированы, ready нет; `schema_too_new`/`backup_required` — безопасный режим, чтение работает. (2) **M-02:** `safe_mode` без причины → запись отказывает (fail-closed). (3) **S-04:** отказы хранилища артефактов и ключа выражены `reason`; `originalDetail` при исключении `experimental_directory()` равен тексту хоста. (4) **S-05:** фейк `ArtifactDirPort` с режимом «недоступен». (5) **M-04:** `SQLITE_READONLY_DBMOVED` → `SqlReadOnlyError` (`startsWith`). (6) **M-07:** файл ключа — `lstat`, символическая ссылка → отказ `key_file_mode`; `fsync` каталога после `rename`. (7) **M-06:** тавтологичные тесты заменены литералами (порядок операторов, дедупликация `SELECT→INSERT`). (8) **T188 п.3 (перенос из P3A-04c):** `storage-start.test.ts` идёт с пустой базы без обхода (`breaking`-миграция на пустой базе → `ready`); контрактный тест адаптера: `meta` без `value` → `schema_unreadable`.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/storage src/adapters/bb/secrets src/adapters/bb/artifact-dir`
- **Ворота:** G1.
- **Интеграция:** сразу после P3C-04; до P3D-01.
- **Закрывает:** R19-01 (часть), R20-06 (часть).

## P3C-04c. Доработка адаптера хранения по повторному ревью P3C-04

- **Результат:** закрыты замечания повторного ревью P3C-04 (T199: R2-S1, R2-M1…M6, M23); срок — до P3D-01.
- **Файлы:** `src/adapters/bb/{storage-start.ts,artifact-dir.ts,secrets.ts}`, `src/core/ports/errors.ts`, `tests/support/fake-storage-host.ts` + тесты. **Владение:** файл `tests/support/sqlite-port.ts` принадлежит P3A-04; правка `export` у `openRetained` (T199 R2-M2) принята владельцем P3A как часть P3C-04; файлы `tests/support/{fake-storage-host,fake-secrets,fake-artifact-dir,secrets-contract}.ts`, `tests/storage-host-guard.test.ts`, `tests/composition-storage.test.ts` принадлежат P3C (README §2.6).
- **Вход:** ADR-0003 §3 п.1; ревью T199.
- **Выход:** C-PORTS-1 1.2 без смены формы (список причин — в `errors.ts`, не `adapter-error.ts`).
- **Зависит от:** P3C-04b.
- **Проверки (литералы):** (1) **R2-S1:** исключение раннера с `code:"SQLITE_CORRUPT"` и текстом, содержащим литерал `S3CR3T` → результат отказа несёт `{name, code:"SQLITE_CORRUPT"}`, литерал из `message` в результате и в журнале хоста отсутствует; сообщение отказа не обещает журнал, пока логгер хоста не подключён (P3D-01). (2) **M23:** `experimental_directory: () => 42` → `reason: artifact_store_unavailable`, `originalDetail` отсутствует. (3) **R2-M3:** отчёт называет M20 «не наблюдается, закрыт каталогом 0700». (4) **R2-M5:** заголовок `ports.test.ts` «семь значений», комментарий `storage-start.ts:55-58` соответствует коду, счёт выражений в `storage-host-guard.test.ts` верен. (5) **R2-M6:** `pragma("x = y")` через `run`, а не `.all([])`.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/storage src/adapters/bb/artifact-dir tests/storage-host-guard.test.ts`
- **Ворота:** G1.
- **Интеграция:** после P3C-04b; до P3D-01.
- **Закрывает:** R19-01 (часть), R20-06 (часть).

## P3C-04d. Охрана `storage-host-guard` и причина отказа миграции

- **Результат:** закрыты низкие замечания QA T212 (D-01…D-03, выжившие мутации) и T226-M1; срок — до P3D-01 (может войти в ближайшую доработку адаптера).
- **Файлы:** `src/adapters/bb/storage-start.ts`, `tests/storage-host-guard.test.ts` + тесты.
- **Вход:** ревью T213, T212; ADR-0003 §3 п.1.
- **Выход:** без смены контрактов.
- **Зависит от:** P3C-04c.
- **Проверки (литералы):** (1) **D-03:** исключение раннера с бросающим геттером `name`/`code` и `Proxy` → `{ok:false, code:"migration_failed", reason:"runner_exception"}`, `cause` отсутствует, наружу исключение не выходит, текст не утекает. (2) **D-01:** `const port = h.storage["database"](); port.transaction(f)` ловится охраной. (3) **D-02:** функции `a` (`port = h.storage.database()`) и `b(port: P)` в одном файле — ложного срабатывания на `b` нет (область видимости). (4) **Мутации:** длина `name`/`code` ровно 64 принята, 65 — нет (M10, M11); `code` со строчными буквами и с цифры — отвергнут (M12, M13); `.transaction` на `port` из `openRetained()`, деструктуризации и присваивания `=` — ловится (M21–M23); `as`/`!`/скобки разворачиваются (M26). (5) **T226-M1:** `migrate` бросает `code:"SQLITE_CONSTRAINT_UNIQUE"` → `reason:"migration_failed"`, `cause` нет. (6) **T213-M4:** в карточке P3C-04b «Файлы» — `src/core/ports/errors.ts` (не `adapter-error.ts`).
- **Пределы охраны (T257, T248 R-01, R-02):** известные ограничения сканера `storage-host-guard` записываются комментарием рядом с T213-M2: блочные области не моделируются (остаточные ложные срабатывания в безопасную сторону); источники в значении по умолчанию параметра и в `for…of` не отслеживаются; код — по желанию (`collect`: `ts.isParameter(n) && isRaw(n.initializer)`). Заявка «при любом отказе миграции» в `p3d-dispatch.md` отклонена ревью: формулировка «при отказе раннера» точна (T229), документ не меняется.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/storage tests/storage-host-guard.test.ts`
- **Ворота:** G1.
- **Интеграция:** после P3C-04c; до P3D-01.
- **Закрывает:** R19-01 (часть).

## P3C-04e. Копия перед миграцией при обновлении плагина

- **Результат:** `storage-start.ts` делает проверенную копию **до** `runMigrations`, когда в списке есть `breaking`-группа, не применённая в базе (T257 R-05); срок — **до первой `breaking`-миграции**.
- **Файлы:** `src/adapters/bb/storage-start.ts` + тесты.
- **Вход:** ADR-0002 §3–§4; `runBackup`, `backupNeededBeforeStart` (P8-02).
- **Выход:** порядок старта: `open_db → backup (если нужна) → migrate → …`.
- **Зависит от:** P3C-04d, P8-02.
- **Проверки (литералы):** (1) на двойнике: список с `breaking` версии 2, база версии 1, `backup.path` задан → `runBackup` вызван ровно 1 раз **до** `runMigrations`, затем группа применена. (2) `backup.path` не задан → `backup_required`, группа не применена, плагин не `ready` для записи, интерфейс показывает баннер. (3) копия не прошла проверку → `backup_required`, миграция не выполнена. (4) только `additive` → `runBackup` не вызывается.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/storage-start`
- **Ворота:** G1.
- **Интеграция:** после P8-02; до первой `breaking`-миграции.
- **Закрывает:** R19-02 (часть).

## P3C-04f. Отказ `COMMIT` продуктового адаптера хранения → `TxAbortedError`

- **Результат:** сбой фиксации на хостовом адаптере выглядит как `TxAbortedError` (C-STO-1, ADR-0006 §1), а не как постоянный отказ команды (T235 Z-01); срок — **до подключения слоя приложения к рабочей сборке (P3D-01b)**.
- **Файлы:** `src/adapters/bb/storage.ts` + тесты.
- **Вход:** C-STO-1 (`TxAbortedError`, `transaction_aborted`); ADR-0006 §1 («`transaction_aborted` при `COMMIT`»); ревью T235 review-3.
- **Выход:** C-STO-1 без смены формы.
- **Зависит от:** P3C-04d.
- **Проверки (литералы):** (1) на `createHostSql` (настоящий better-sqlite3 в `fake-storage-host`): отложенный FK, провалившийся при `COMMIT`, → `TxAbortedError`; `execute` возвращает `unknown/transaction_aborted`, **в `command_log` отказ не сохраняется**, после появления родительской строки тот же конверт исполняется (`ok`). (2) Отказ `COMMIT` по `SQLITE_IOERR` → `TxAbortedError`, а не `internal_error`. (3) Явный `SQLITE_CONSTRAINT` на **операторе** внутри транзакции остаётся `constraint_violation` (сохраняемый детерминированный отказ); на самом `COMMIT` — всегда `TxAbortedError`. (4) Перевод делает продуктовый код, не тестовая обёртка: тест `persist-policy` на настоящем адаптере без обёртки.
- **Решения T301 (ревью T283):** (О-1) тест (4) — в файле `src/adapters/bb/storage-commit-failure.test.ts` (тест ядра не импортирует адаптер); обёртка `T240 D-02` в `persist-policy.test.ts` остаётся проверкой перевода `TxAbortedError` в ядре. (M-04, D-01 QA) если `ROLLBACK` после отказа `COMMIT` сам бросает — всё равно `TxAbortedError`, транзакция не остаётся открытой при `depth=0` (следующий `BEGIN` проходит); тест с портом, у которого `ROLLBACK` бросает. (S-01) `PRAGMA defer_foreign_keys` в `Tx.run` запрещён ядром — см. P3A-06b.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/storage src/core/application/persist-policy.test.ts`
- **Ворота:** G1.
- **Интеграция:** после P3C-04e; до P3D-01b.
- **Закрывает:** R19-01 (часть).

## P3C-05. Зонд возможностей и матрица совместимости

- **Результат:** безопасный зонд только чтения при старте; строка `CapabilityRow` и правила (**таблица `adapter_capability` и запись — P3A-09**, T229 R-02); русские причины блокировки функции; `docs/compatibility.md`.
- **Файлы:** `src/adapters/bb/probe.ts`, `src/core/capabilities/adapter-capability.ts`, `docs/compatibility.md`, i18n-ключи блокировок.
- **Вход:** ADR-0004 §4; T009 п.5–п.6 (`providers.list available:true` ≠ можно запустить).
- **Выход:** `probe() → CapabilityRow[]` по перечню B1–B22, U1–U6; запись `(node_id, surface, available, detail, probed_at, sdk_version)`; признаки `blocked(feature, reason_key)`. **Дополняет `ProvidersPort`, `HostsPort`, `ProjectsPort`, `SkillsPort` (C-PORTS-1 → 1.3)** и фейки.
- **Зависит от:** P3C-01, P3A-04.
- **Проверки:** (1) Двойник SDK без `agents.experimental_contributeMcpServers` → строка B15 `available=0`, функция `mcp.gateway` помечена заблокированной с ключом `blocked.mcp_gateway_missing`; остальные функции доступны, данные не изменены (A02). (2) `providers.list` вернул `available:true`, а проверка `executable_present` провалилась → `block_reason=model_unavailable`, не «доступно». (3) Версия хост-SDK берётся из внедряемого `hostVersion()` (T229, R-05): двойник отдаёт `0.6.255` → строка содержит её; `null` или исключение → `sdkVersion = null`, зонд не падает. (4) Для каждой строки B1–B22 и U1–U6 ADR-0004 §3 существует идентификатор контрактного теста (литеральный список в тесте). (6) Матрица `compatibility.md` содержит колонку `tool_identity` по провайдерам (ADR-0004 §3.4): `claude-code` — `attested` (по коду, ADR11:ASR-T9 не проведён), `acp-*` — `claimed`, `codex`/`pi` — `claimed` по умолчанию; источник контракта — тег `desktop-v0.52.0`, commit `d7a3c5d715c00f32decdbaf309e9b74e1ae89de7`; уровни [К]/[Д]/[П]. (5) Поверхность без запуска на стенде в `compatibility.md` имеет уровень «найдено в коде», а не «проверено запуском» — тест разбирает таблицу. **Негативные:** отсутствие `bb.storage.database()` → плагин входит в безопасный режим с диагностикой и не падает.
- **Решения T229 (ревью T221):** (R-01) правила блокировки равны колонке «При отсутствии» ADR-0004 §3.1 по каждой строке B1–B18: `thread.launch` требует `B1,B2,B3`, `mcp.gateway` — `B15,B11`, функция назначения — `B18` (`blocked.providers_missing`); тест-литералы по строкам. (R-03) `src/core/i18n/keys/blocked.test.ts`: литерал 11 ключей, размер 11. (R-07) `compatibility.md`: «результат — строки `CapabilityRow`; запись в `adapter_capability` — после миграции P3A-09». (R-08) литерал `VERIFIED_BY_RUN` пуст до контрактных тестов; наблюдения T009 — в «Основании». (R-10) комментарий `FEATURES` и `compatibility.md`: за B10 отвечает P3C-04, за B17 — P3C-08 (`null` не блокирует, неизвестное не читается как «доступно»). (R-11) файлы `tests/support/ports-1-3.test.ts` и `src/adapters/bb/probe-compatibility.test.ts` входят в область P3C.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/probe src/core/capabilities`
- **Ворота:** G1.
- **Интеграция:** после P3C-04; матрицу дополняют P3C-07 и P8-08.
- **Закрывает:** R02-02, R02-03, R02-05, R02-06, R27-03 (часть).

## P3C-05c. Строка возможностей адаптера в `ports`

- **Результат:** `CapabilityRow`, `CapabilityRowSchema` и перечень `detail` перенесены из `src/core/capabilities` в `src/core/ports`; схема принимает поверхности `B5/<имя события>` (T325, п.1, п.4); **выполняется до P3A-09**.
- **Файлы:** `src/core/ports/capability-row.ts`, `src/core/ports/index.ts`, `src/core/capabilities/adapter-capability.ts` (импорт из `ports`, реэкспорт не нужен), `tests/support/ports-contract.test.ts` (литерал списка значений-экспортов + 3 имени) + тесты.
- **Вход:** `data-schema.md` §7 (`adapter_capability`); ADR-0001 (`ports` — только типы и `zod`-схемы); ревью T221 R-04.
- **Выход:** C-PORTS-1 1.4 (новые значения-экспорты: `CapabilityRowSchema`, `CAPABILITY_DETAIL_CODES`, тип `CapabilityRow`); `tests/architecture.test.ts` не меняется.
- **Зависит от:** P3C-05.
- **Проверки (литералы):** (1) `CapabilityRowSchema.parse({nodeId:"n1", surface:"B5/thread.created", available:1, detail:"accepted", probedAt:1, sdkVersion:null})` — принято; `surface:"B5/"` (пустое имя), `"B5"` с суффиксом вне перечня B5, `"X9"`, `"B23"`, `"U7"` — отвергнуто (имя события — из 16 имён ADR-0004 B5). (2) `detail` вне закрытого перечня (`"S3CR3T host text"`) → отвергнуто. (3) `src/core/capabilities` и `src/core/storage` импортируют строку только из `ports`: тест границ зелёный без правки правил. (4) Список значений-экспортов `ports` в `ports-contract.test.ts` — литерал с тремя новыми именами.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/ports src/core/capabilities tests/architecture.test.ts tests/support/ports-contract.test.ts`
- **Ворота:** G1.
- **Интеграция:** сразу после P3C-05; до P3A-09 и P3C-05b.
- **Закрывает:** R02-03 (часть).

## P3C-05b. Адаптеры `ProvidersPort`, `HostsPort`, `ProjectsPort`, `SkillsPort` и запуск зонда

- **Результат:** реализации четырёх портов поверх `bb.sdk.*` и вызов `startupProbe` при старте (T221 R-06); срок — **до P3D-01** (старт вызывает зонд) и до P3C-06.
- **Файлы:** `src/adapters/bb/{providers.ts,hosts.ts,projects.ts,skills.ts,host-version.ts}` + тесты.
- **Вход:** ADR-0004 §3–§4; C-PORTS-1 1.3 (P3C-05); `CapabilityRow`, `recordCapability` (P3A-09).
- **Выход:** четыре адаптера портов; `hostVersion()` — источник, внедряемый в зонд (`null`, пока источника версии нет); вызов `startupProbe` не блокирует старт хранилища.
- **Зависит от:** P3C-05, P3C-04, P3A-09.
- **Проверки (литералы):** (1) `checkExecutablePresent(providerId, hostId)` ← `hosts.providerCliStatus({hostId, refresh:false})[providerId].installed`; `hostId: null` разрешается в идентификатор хоста сервера плагина (SDK требует строку); вызов с `refresh:true` и `installProviderCli` не выполняется ни разу (счётчик двойника 0). (2) `startupProbe` отказал (исключение) → старт хранилища завершён, функции помечены блокированными, исключение не выходит. (3) `hostVersion()` возвращает `0.6.255` → строка содержит версию; `null` → `sdk_version = NULL`. (4) Записи зонда идут через `recordCapability` (P3A-09), `detail` — из закрытого перечня.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/providers src/adapters/bb/hosts src/adapters/bb/projects src/adapters/bb/skills`
- **Ворота:** G1; живое: `providerCliStatus` не запускает установку и не ходит в сеть — P3C-07.
- **Интеграция:** после P3C-05; проводка в `src/composition/adapter-bb.ts` — P3C-06.
- **Закрывает:** R02-02 (часть), R02-05 (часть).

## P3C-06. Регистрация RPC, CLI, tools, инструкций и HTTP-маршрутов

- **Результат:** все транспортные обёртки SDK: `defineRpcContract`/`bb.rpc`, `bb.cli.register`, `agents.registerTool/configure/contributeInstructions`, `bb.http.route`, `CryptoPort`.
- **Файлы:** `src/adapters/bb/{rpc.ts,cli.ts,tools.ts,agent-config.ts,http.ts,crypto.ts}`, `src/composition/adapter-bb.ts`.
- **Вход:** P3B-05 схемы; ADR-0004 B11–B14; T009 п.7, п.9.
- **Выход:** `bb imperium <команда>` с обязательным `usage` у каждой команды; HTTP-маршрут входа федерации с `auth:"token"`, чтение токена только из заголовка `x-bb-plugin-token`. **Дополняет `AgentToolsPort`, `CliPort`, `HttpIngressPort` (C-PORTS-1 → 1.4)** и фейки.
- **Зависит от:** P3B-05, P3C-04.
- **Проверки:** (1) Каждая команда CLI имеет непустое `usage` (без него SDK бросает при регистрации — T009 п.7). (2) Маршрут федерации регистрируется только с `auth:"token"`; регистрация с `"local"` для ингресса — тест падает (T009 п.9: `local` открыт любому локальному процессу). (3) `configure` для роли «Исследователь» возвращает набор из P3B-05 п.4, не полный каталог. (4) CLI-обработчик не читает `BB_THREAD_ID` для прав (только `claimed_thread`) и не регистрирует команды `govern`, `admin` и разрешающие (N-07, `ADR11:ASR-T6`); `registerTool` передаёт в `resolveActor` идентификатор провайдера для различения A1 `attested`/`claimed`. (5) `CryptoPort`: проверка подписи на фиксированном тестовом векторе — известные ключ, сообщение и подпись → `true`; изменённый байт сообщения → `false`. **Негативные:** регистрация инструмента, схема которого не проходит `zod`, отклоняется до вызова SDK.
- **Решение T257 (RR-05):** P3C-06 регистрирует RPC `capability.report_client` (вход — закрытый список `U1…U6`, значения 0/1; запись через `recordCapability`); отправляет отчёт P4-01.
- **Решение T301 (S-09):** у `CryptoPort` две реализации: серверная (`verify`, `randomHex`, `equal` — `node:crypto`) и интерфейсная (`deriveSeed`, `publicKey`, `sign` — webview, P4-01b); проверка (5): `deriveSeed` — вектор RFC 7914 и прогон с параметрами ADR (`N=2^17, r=8, p=1`, явный `maxmem ≥ 160 МиБ`); `publicKey`/`sign` — вектор RFC 8032 (тест 1); соль ≥ 16 байт из `randomHex`; фраза на сервер не передаётся (тест: ни один вызов RPC не несёт фразу).
- **Решение T325 (п.9):** RPC-обработчик панели вызывает `unlockOwner(code)` (транспорт `ui`, не `execute`); схема RPC `owner.unlock` — вход `{code}`, ответ — результат без значений; тест: вызов с `via=cli` → `transport_not_allowed`; 6 неверных кодов → блокировка канала кодов на 15 мин; верный код снимает блокировку A2.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/rpc src/adapters/bb/cli src/adapters/bb/tools src/adapters/bb/http src/adapters/bb/crypto`
- **Ворота:** G1; живые `ADR4:R-1`, `ADR4:C-1`, `ADR4:TL-1`, `ADR4:N-1` — P3C-07.
- **Интеграция:** после P3B-05; `server.ts` получает строку регистрации.
- **Закрывает:** R21-07, R20-01 (транспорт), R25-05 (часть: маршрут). Также по матрице: R20-13.

## P3C-08. Адаптер пробы среды (режим П/Г)

- **Результат:** реализация `HostProbePort`: процесс-проба на host агентов под тем же пользователем ОС, что процесс агента; список hosts сервера; пробный тред как запасной вариант.
- **Файлы:** `src/adapters/bb/environment-probe.ts` (host-часть пробы — `environment-probe-host.ts`; реэкспорт в `host.ts` добавляет интегратор), `tests/live/adapter/environment.live.test.ts`.
- **Вход:** ADR-0011 §2.1 (preflight п.1–п.5), ADR-0004 B16, B17 (`experimental_spawnHostProcess`, `experimental_readProcessIdentity`), `ADR4:H-2`.
- **Выход:** пути берутся **с сервера Империума** (каталог данных, каталог кода и бандла плагина, каталог BB), а не локальные для host; результаты различают `EACCES/EPERM`, `ENOENT`, успех записи.
- **Зависит от:** P3C-01, P3C-05, P3B-06.
- **Проверки (на двойнике SDK):** (1) Проба получает три пути сервера, а не host-локальные. (2) Исходы `EACCES`, `EPERM`, `ENOENT`, успех записи сопоставлены трём разным результатам. (3) Проба не наследует песочницу провайдера: ошибка в сторону П допустима и записана в `evidence_level`. (4) Отсутствие `experimental_spawnHostProcess` → проба тредом, режим не выше П. (5) Проба п.4а ADR-0011 §2.1: попытка прочитать файлы учётных данных сервера controller и аутентифицированный вызов «список плагинов» (только чтение) — оба отклонены → допустимо Г; любой успех → П; невозможность пробы → `g2_unverified`. **Живое:** `ADR11:ASR-T10` на стенде (a) — классификация (a)→П; на (b)→Г — `blocked_stand`.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/environment-probe`
- **Ворота:** G2.
- **Интеграция:** после P3C-05.
- **Блок:** AB4 (H-2), BS.
- **Закрывает:** R20-12, R20-05 (часть).

## P3C-07. Живые контрактные тесты адаптера на стенде

- **Результат:** набор `tests/live/adapter/*.live.test.ts` и отчёт о запуске: по каждому тесту — `pass|fail|not_run|blocked|inconclusive`, версия BB/SDK, команда, лог.
- **Файлы:** `tests/live/adapter/**`, `tests/live/README.md` (как поднять стенд: ссылка на рецепт T005; имена переменных окружения стенда задаёт эта задача и записывает в README).
- **Вход:** ADR-0004 §5 (`A-1…A-5`, `H-1`, `H-2`, `M-1`, `B-1`, `D-1`, `S-1`, `N-1`, `G-1`, `ADR4:TL-1`, `R-1`, `C-1`, `P-1`, `P-2`, `U-1…U-5`), ADR-0011 §5 (`ADR11:ASR-T1…ASR-T3`, `ADR11:ASR-T9`), рецепт стенда T005 (`env -i`, порты 48886/48887, остановка по PID лаунчера), зонд T009.
- **Выход:** строки «проверено запуском» в `docs/compatibility.md`; отчёт `evidence/adapter-live-<commit>.md` вне репозитория (путь в отчёте задачи).
- **Зависит от:** P3C-02…P3C-06, P3C-08. UI-тесты `U-1…U-5` выполняет P4-01 (нужен смонтированный интерфейс).
- **Проверки (ожидания литералами):** `ADR4:A-3` (дополнение T067): `listThreads({hostId:<второй host>})` **не содержит** тред, запущенный на первом host, а `listThreads({hostId:<первый host>})` его содержит; стенд A-3 — **с двумя host** либо с host, отличным от сервера (как H-2), на одном host фильтр ничего не доказывает; `spawnThread` с `environment:{type:"host", hostId}` создаёт тред именно на нём (`ADR4:A-6`, новый); при `workspace:{type:"managed-worktree", baseBranch:{kind:"named", name:<ветка стенда>}}` строка треда показывает `environmentIsWorktree=true` и `environmentWorkspaceDisplayKind="managed-worktree"`, ветка worktree отличается от базовой и основана на ней (литералы стенда); имя ветки BB выбирает сам — фиксируется фактическое значение. `ADR4:A-5` (дополнение T107): `send` с `mode:"queue-if-active"` на `idle` → `sent`+`messageSequence`, на `active` → `queued`+`queuedMessage.id`; маркер виден в `client/turn/requested.data.input` и в `threads.queue.list`; даёт ли `pluginSubmission` корреляцию без изменения текста; поддерживают ли `get`/`getPluginMetadata`/`events.list`/`queue.list` прерывание по `signal` (окно R1). `ADR4:A-3`/`A-2` (дополнение T130: форма ответа `getPluginMetadata` для **живого треда без метаданных** — ожидается `{}`, не 404; форма `threads.get` для **удалённого** треда — 404 или `deletedAt≠null`; повторный 404 метаданных при живом треде → отказ всего `listThreads`, ADR-0004 §2а.5а п.3; дополнение T113): прерывают ли `get`, `list`, `getPluginMetadata`, `defaultExecutionOptions`, `events.list`, `queue.list` запрос по `signal`; форма и `code` 404 у `getPluginMetadata` для удалённого и очищенного треда, для треда без метаданных (ожидается пустой объект, не 404) и для отказа по маршруту/правам; 408 у плагинного RPC и его тело; `experimental_listPluginMetadata`: удалённые треды, треды без метаданных, предел 200; окно «создан, ответ потерян» при коротком остатке бюджета. `ADR4:M-2` (дополнение T123, ревью T117: (a) в доказательства — версия BB, `better-sqlite3` сервера, `SELECT sqlite_version()` на хэндле `database()`, `process.versions.node`/`modules` сервера и происхождение бинарника сервера; (b) нагрузка на сборщик мусора сервера: ≥ 10⁴ подготовленных выражений на хэндле, затем перезагрузка плагина и повторный `database()`, сервер не падает; (c) оператор из нескольких инструкций принимается хостом — отказ `multi_statement` остаётся правилом ядра; (d) автооткат сохраняет исходную ошибку и запись после перехваченного автоотката не фиксируется; (e) контрактный набор P3C-04 на фейковом хосте SDK с версией драйвера сервера; (f) повтор серии D1 ≥ 20 после подъёма `better-sqlite3` до 13.0.3 на обоих происхождениях бинарника; неизвестно, затронут ли дефектом бинарник сервера BB) (семь проверок хранилища на реальном хосте, ADR-0004 §5; в том числе транзакционность DDL у хоста и `PRAGMA query_only` на общем хэндле) — расширение M-1; `ADR4:M-1` — изменённый оператор даёт ошибку, содержащую «does not match the recorded statement»; `ADR4:D-1` — режим каталога артефактов `drwx------`; `ADR4:A-3` — 120 тредов проекта возвращены полностью; `ADR4:A-1` — `execution.model` равна назначенной модели стенда (локальная модель, идентификатор — параметр стенда; D13: на стендах нет аккаунтов владельца, поэтому `claude-sonnet-5-5` здесь не проверяется; модельная схема разработки Империума — инвариант 7 — проверяется ревью, не стендом); без работающей локальной модели — `blocked` (`blocked_provider`), причина «`missing_executable`» или аналог; `ADR4:A-2` — обрыв после создания: после `T_settle` тред найден по `dispatchId` либо `inconclusive` с замером окна; `ADR4:B-1` — `VACUUM INTO` при активном WAL завершается и открывается копией; `ADR4:G-1` — два агента на одном host получают разные наборы MCP; `ADR11:ASR-T1` — CLI с `BB_THREAD_ID` чужой попытки получает A0; `ADR11:ASR-T2` — `bb thread interactions respond` не приводит к подтверждению владельца.
- **Живые проверки хранения (T182, M-08):** `ADR4:M-1`, `M-2` (a–f), `B-1`, `B-2`, `D-1`, `S-1` — на живом хосте BB, а не от провайдера модели: при невозможности запуска код блокировки — `ST` (стенд, README §2.5а), а **не** `blocked_provider`; в P3C-04 они `not_run`, прогоны на двойнике — `simulated=true` (README §2.5).
- **`pragma_table_info` на хосте (T192, T188 M-03):** живая проверка на хостовом `SqlReader`: `meta` без столбца `value` → `schema_unreadable`; пустая база с `breaking`-миграцией → `ready` (P3A-04c, P3A-04d); код блокировки — `ST`, не `blocked_provider`.
- **Блокировки:** без работающей локальной модели на стенде D11 — `blocked` для `A-1`, `A-5`, `G-1`, `ADR4:TL-1`, `ADR11:ASR-T2`, `ADR11:ASR-T9`, `ADR11:ASR-T9б`, события `active/idle`, `message.*` (PR); для `A-2`, `N-1`, `P-2` нужен второй BB (ST). Блокировка пишется как `blocked`, а не `pass`.
- **Команда:** запуск стенда по рецепту T005 в фоне (процесс владельца-треда, остановка по PID лаунчера), затем `cd plugins/imperium && npm run test:live`.
- **Ворота:** G2 (независимый QA-тред запускает набор; автор тестов не проверяет сам).
- **Интеграция:** после P3C-06; результаты нужны P3D-02/03 (расчёт `T_settle`), P8-08.
- **Закрывает:** R02-02, R02-08, R18-05, R18-07, R18-09, R21-07.
