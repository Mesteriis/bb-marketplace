# ADR-0001. Модульный монолит и зависимости модулей

Статус: предложено (дополнено решением архитектора T026) · Требования: R01, R03, R11, R21 · Владелец контракта: модуль `application` · Версия: 3 (T398: Rust-ядро, ADR-0013)

## Контекст

ТЗ §2 требует модульный монолит на каждом BB-сервере плюс узкий протокол между экземплярами, а не микросервисы. Донорские плагины (T002) страдают от god-файлов (`ultragoal/server.ts` 5815 строк, `team/server.ts` 4142) и от четырёх конкурирующих планировщиков. AGENTS.md репозитория требует, чтобы `src/core` и `src/ui` не знали хоста.

## Решение

1. **Один пакет `bb-plugin-imperium`, один процесс** (бэкенд плагина внутри BB-сервера). Ни один модуль не становится отдельным процессом или базой. Исключение, а не модуль: процесс MCP `stdio` и host-entry на execution host (ADR-0009) — это ресурсы, которыми владеет `mcp`, а не доменные сервисы.
2. **17 модулей ядра** — 14 из таблицы ТЗ §2 (`domain`, `application`, `storage`, `organization`, `capabilities`, `mcp`, `planning`, `context`, `quality`, `orchestration`, `federation`, `supervision`, `observability`, `upstreams`) **и три, которых требуют планы: `i18n`, `ports`, `retention`**; остальные две строки таблицы ТЗ — слои `adapters/bb` и `ui` — вне графа ядра (решение T026, П-1) — по одному каталогу `src/core/<модуль>/` у модулей ядра; `adapters/bb` и `ui` лежат по AGENTS.md в `src/adapters/bb/` и `src/ui/`. **Вне модулей ядра есть ещё слой композиции `src/composition/`** (не модуль и не часть графа; правила — ADR-0007 §3). Единый перечень — таблица ниже; `contracts.md` и планы приведены к нему. Модуль — граница ответственности и владения контрактами, не обязательно пакет.
2а. **Rust-ядро (решение владельца D55, ADR-0013) не новый процесс и не новый модуль.** `imperium-core` — чистая библиотека, исполняемая в том же процессе BB (WebAssembly); границы 17 модулей не меняются: правила модулей `domain`, `planning`, `orchestration`, `quality` и др. частично живут в ядре, но **зависимость на ядро одна — через порт `RustCorePort`** (`src/core/ports/rust-core.ts`, тип; синхронный вызов `op(payload) → результат`), который реализует единственный загрузчик `src/adapters/bb/rust-core.ts`. Модули TypeScript ядро напрямую не загружают; ядро не знает ни одного модуля, БД, SDK и часов (всё — фактами и `now` в аргументах). Единый драйвер исполнения (п. 4) остаётся в `orchestration`: ядро **решает**, `orchestration` **применяет**.
3. **Роль узла** (`controller` | `participant` | `standalone`) — конфигурация времени исполнения, а не другая сборка. `standalone` = controller кластера из одного узла: односерверный режим есть частный случай федерации (ТЗ §2, R25), отдельной ветки кода нет.
4. **Единый драйвер исполнения.** Очередь, назначения, лимиты, ретраи и watchdog принадлежат **только** `orchestration`. Никакой другой модуль, адаптер или перенесённый донорский код не планирует и не повторяет запуски (R11 «у одного исполнения один драйвер»). Платформенные `automations`, `provider-retry`, `concurrency-limit`, `workflows/retry-handoff` — окружение BB; Империум их не вызывает и не дублирует (T002 coverage-map «Конфликты» п.1).

## Граф зависимостей

Стрелка «A → B» = A может импортировать публичный порт/тип B. Всё, чего нет в таблице, запрещено; цикл запрещён. Проверяется `tests/architecture.test.ts` (ADR-0007).

| Модуль | Ответственность | Может зависеть от (ядро) |
|---|---|---|
| `domain` | сущности, переходы, инварианты (чистые функции); ошибки — коды, не строки | — |
| `i18n` | **новый.** закрытый список ключей локализации и форматирование (агрегаторы + файлы областей, ADR-0006 §7); без логики домена | — |
| `ports` | **новый.** интерфейсы **портов хоста и сервисов** (`ThreadsPort`, `ProjectsPort`, `HostsPort`, `ProvidersPort`, `SkillsPort`, `McpRuntimePort`, `SecretsPort`, `ArtifactDirPort`, `EventsPort`, `HttpIngressPort`, `AgentToolsPort`, `CliPort`, `Clock`, `Ids`, `Hasher`, `Signer`, `FederationOut`, `AssignmentInbox`); только типы и `zod`-схемы, **без реализаций**; порты хранения (`SqlPort`, `UnitOfWork`, `KvPort`) остаются в `storage` | `domain` | **Строка возможностей адаптера (T325): `CapabilityRow`, `CapabilityRowSchema`, закрытый перечень `CAPABILITY_DETAIL_CODES` лежат в `ports` (типы и `zod`-схема); `storage` и `capabilities` импортируют их оттуда. Ребро `storage → capabilities` не вводится, `tests/architecture.test.ts` не меняется.**
| `storage` | порты репозиториев и хранения, определения миграций (данные), логика outbox/inbox/journal над `SqlPort` | `domain`, `ports` |
| `application` | команды/запросы для UI, CLI, tools; проверка прав; идентификаторы запросов | `domain`, `i18n`, `ports`, `storage` |
| `organization` | профили, ревизии, команды, ведомства, модельная политика | `domain`, `i18n`, `ports`, `storage` |
| `capabilities` | снимки возможностей, skills/MCP bindings, сборка EffectiveAgentConfig | `domain`, `i18n`, `ports`, `storage`, `organization` (чтение) |
| `mcp` | подключения, scopes, процессы, gateway, grants | `domain`, `i18n`, `ports`, `storage`, `capabilities` (чтение) |
| `planning` | декомпозиция, зависимости, версии плана, изменения ТЗ | `domain`, `i18n`, `ports`, `storage` |
| `context` | пакеты контекста, артефакты, знания | `domain`, `i18n`, `ports`, `storage` |
| `quality` | критерии, проверки, evidence, кандидаты в релиз | `domain`, `i18n`, `ports`, `storage` |
| `orchestration` | очередь, назначения, попытки, лимиты, восстановление, dispatch | `domain`, `i18n`, `ports`, `storage`, `organization`, `capabilities`, `context` (внешние вызовы — через `ports`: `ThreadsPort`, `FederationOut`) |
| `federation` | узлы, доверие, протокол, inbox/outbox между узлами, epoch/lease | `domain`, `i18n`, `ports`, `storage` (входящие поручения отдаёт в `orchestration` через порт `AssignmentInbox` из `ports`; **реализует** `FederationOut.sendToNode` (outbox контроллера, ADR-0007 §3 п.4 (i)), но не вызывает его — вызывает только `orchestration`; **прямого ребра `federation → orchestration` нет**) |
| `supervision` | комиссариат, диагностика остановок, эскалации | `domain`, `i18n`, `ports`, `storage`, `orchestration` (только чтение/команды через `application`) |
| `observability` | проекции, поиск, журнал, очередь внимания, health-мониторинг (ADR-0012 §1) | `domain`, `i18n`, `ports`, `storage` (читает журнал; сам ничего не планирует; решение `freeze_new` передаёт `orchestration` командой) |
| `upstreams` | происхождение, baseline, решения по обновлениям | `domain`, `i18n`, `ports`, `storage` |
| `retention` | **новый.** политика хранения логов/артефактов, очистка, защита `pinned_by_release` (ADR-0002 §7, P8) | `domain`, `ports`, `storage`, `context` и `quality` (**только read-порты** закреплённых артефактов и кандидатов в релиз); ни один модуль **не зависит** от `retention`; она запускается **только из `src/composition`** (не из `orchestration`: ребра `orchestration → retention` нет) |

**Слои вне графа ядра** (литералы для `tests/architecture.test.ts`, A-6):

| Слой | Может импортировать | Не может |
|---|---|---|
| `adapters/bb` (`src/adapters/bb/**`) | **любые модули ядра** (реализует порты любого модуля), `@get-bb/*`, `node:*`, прочие пакеты | `src/ui`, `src/composition` |
| `ui` (`src/ui/**`) | `react`, дизайн-система плагина, **только** `src/core/domain` (типы), `src/core/application` (схемы RPC и read-модели), `src/core/i18n` (ключи, форматирование) | остальные модули ядра (`ports`, `storage`, `orchestration`, …), `src/adapters`, `src/composition` |
| `composition` (`src/composition/<пакет>.ts`) | любые модули ядра, `src/adapters/bb`, пакеты **без хост-кода**: из `@get-bb/*` — только `import type`; `node:*`, драйверы SQLite, `child_process` **запрещены** (ADR-0007 §3.3 главнее) | `src/ui`; **импортируется только** `server.ts` (и тестами); содержит **только регистрации** — без `if/for/while/do/switch/try` и `?:` (механическая часть; остальное — ревью, ADR-0007 §3.9) |
| `server.ts`, `app.tsx` | `src/composition/**` (server), `src/ui/**` (app), пакеты | логика |

**Машинно-читаемая форма рёбер ядра** (копируется литералом в тест; любое отличие — нарушение; цикл запрещён):
```
domain: []
i18n: []
ports: [domain]
storage: [domain, ports]
application: [domain, i18n, ports, storage]
organization: [domain, i18n, ports, storage]
capabilities: [domain, i18n, ports, storage, organization]
mcp: [domain, i18n, ports, storage, capabilities]
planning: [domain, i18n, ports, storage]
context: [domain, i18n, ports, storage]
quality: [domain, i18n, ports, storage]
orchestration: [domain, i18n, ports, storage, organization, capabilities, context]
federation: [domain, i18n, ports, storage]
supervision: [domain, i18n, ports, storage, orchestration]
observability: [domain, i18n, ports, storage]
upstreams: [domain, i18n, ports, storage]
retention: [domain, ports, storage, context, quality]
```
Любой файл `src/**` вне `src/core`, `src/ui`, `src/adapters/bb`, `src/composition` — нарушение «неизвестная зона» (ADR-0007 §3).

Правило взаимодействия: модули общаются **командами через `application`** и **доменными событиями** (запись в `event` в той же транзакции). Прямой вызов репозитория чужого модуля запрещён; чтение чужих данных — через его read-порт. Это не даёт `supervision` и `observability` стать вторыми владельцами.

## Альтернативы

- Микросервисы/процесс на модуль — отвергнуто ТЗ §2 и ценой отказов (больше мест, где теряется состояние, R18).
- Один пакет без внутренних границ (как у донорских god-файлов) — отвергнуто: неверифицируемые контракты (ТЗ §2 «у каждого существенного контракта владелец, версия, тест»).
- Пакет на модуль через npm workspace — запрещено AGENTS.md репозитория (нет workspace в корне, нет импорта между плагинами).

## Последствия

- Любой новый модуль обязан появиться в таблице и в тесте графа раньше кода.
- `supervision` не может ослабить проверку или увеличить бюджет (R12): у него нет команд на эти операции, а права вычисляются в `application` (ADR-0006).
- Контракты модулей и их версии — `contracts.md`.
