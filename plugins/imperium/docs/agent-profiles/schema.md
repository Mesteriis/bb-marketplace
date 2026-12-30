# Схемы профиля агента, навыков, MCP-привязок и фактической конфигурации

Статус: предложено · Требования: R07, R27, R28, R14, R19, R20 · Владельцы: `organization` (профиль), `capabilities` (skills, EffectiveAgentConfig), `mcp` (подключения/гранты) · Контракты C-PRF-1, C-CAP-1, C-EAC-1, C-MCP-1 версия 1 · Сборка и проверка — `../architecture/ADR-0010-effective-config-assembly.md` · Доставка MCP — ADR-0009 · Права — `permissions.md`

Нотация: поля описаны как схема `zod` (ядро) в словесной форме; ID — ULID, хэши — SHA-256 в hex от канонического JSON (RFC 8785). Все пользовательские строки — `ru-RU` по умолчанию; машинные значения (`enum`) не локализуются.

## 1. Жизненный цикл и неизменяемость (R27)
`draft → validated → published → archived`.
- `draft` редактируется свободно, **не объявляется проверенным**; сохранение черновика не блокируется отсутствием зависимостей (R27).
- `validated` — прошёл статическую проверку (схема, права, модель, конфликты) для перечисленных совместимых узлов; не публикация.
- `published` — **неизменяема** (`content_hash` фиксирован); любое изменение = новая ревизия (`rev_no+1`). Действующая попытка хранит снимок своей ревизии (ТЗ R07).
- `archived` — новые назначения запрещены, история сохраняется.
- Перед **принятием поручения** проверяется доступность всей требуемой конфигурации на целевом узле (preflight).
- **Увеличение прав** (ADR-0006 §5, `grant.expand`) — любая публикация ревизии, в которой множество разрешённых действий/инструментов/моделей/бюджета шире предыдущей, в том числе «скрытое» в новом skill, шаблоне или импортированном профиле, требует подтверждения владельца (`OwnerProof`, A2; форма — только уведомление); сравнение делается **по вычисленному** множеству прав, а не по diff текста.

## 2. `AgentProfile` и `AgentProfileRevision`
```
AgentProfile {
  id, name (ru), slug (машинный), department: DepartmentId, description,
  kind: specialist | coordinator | commissar | reviewer | assassin_specialist,
  archived: bool, current_published_rev: id?, created_by }
DepartmentId = hq | administratum | free_traders | mechanicus | inquisition
             | commissariat | munitorum | assassinorum | custom:<slug>   // имена и состав настраиваются (ТЗ R07)

AgentProfileRevision {
  id, profile_id, rev_no, state, content_hash, created_at, created_by, supersedes_rev?,
  role {
    purpose, duties[], independence { cannot_accept_own_work: true (константа), reviewer_of?: [department] },
    teams[ TeamMembershipRef ], project_scope { mode: all | listed, project_ids[] } },
  model {
    provider_id, model_id,               // реальный ID на целевом узле; alias допустим только если узел его разрешает (проверка)
    reasoning_level?, session_params{},   // только параметры, которые узел объявляет поддержанными
    fallbacks[ { provider_id, model_id, requires_confirmation: true } ],  // замена без явного разрешения запрещена
    dev_policy?: "imperium_dev_scheme" },   // только для процесса разработки самого Империума: Sonnet/Opus/Fable по ролям
  instructions {
    language: "ru-RU",
    sections[ { id, title, text | ref{uri, hash}, order, origin: own | inherited{from, hash}, hash } ],
    templates { assignment, result, handoff, report, review },   // русские файлы шаблонов с версией
    constraints[] },
  skills[ SkillBindingRef ],
  mcp { grants[ ToolGrantRef ] },
  knowledge { scopes[ {kind: project|org|profile, ref} ], limits { addressable_read_bytes, brief_chars }, 
              inherit_other_project_history: false (константа) },
  execution { allowed_nodes[ node_id | group ], hosts[], env_kind, workspace: worktree | project_checkout | temp,
              write_scope[paths], network: none | allowlist[hosts], commands: allowlist[], 
              timeouts{ per_call, per_attempt }, parallelism { per_profile, per_campaign } },
  authority { permissions[ Permission ],       // словарь — permissions.md
              delegation { max_depth, max_children, create_tasks: bool },
              accept_ops[], change_requirements: forbid | propose | apply,
              approvals[ rule ], budget { tokens?, cost?, wall_ms }, stop_rules[ rule ] },
  isolation { requires_enforced: bool, profile: advisory | enforced },   // ADR-0009 §5
  delivery { mcp: native_gateway | proxy_tools | either }, 
  compatibility { nodes[ { node_id, status: ok | partial | incompatible, reasons[] } ], computed_at } }
```
**Правила проверки при `validate`**: (1) `model_id` существует на каждом совместимом узле (`providers.models`), неподдержанные параметры помечаются, но не показываются как применённые; (2) все `mandatory` навыки доставляемы (ADR-0010 §3) и без конфликта; (3) гранты ссылаются на существующие привязки на тех же узлах; (4) права ⊆ верхней границы организации/проекта; (5) шаблоны русские; (6) нет `fallback` без `requires_confirmation`; (7) вычисленный `compatible_nodes` непуст иначе профиль остаётся `draft`.

## 3. `SkillBinding` (R27, A69)
```
SkillBinding {
  id, name, description (ru),
  source { kind: bb_registry | bb_user | bb_project | provider | plugin | imperium_bundled | snapshot,
           registration_id?, registry_skill_id?, plugin_id?, provider?, scope_label? },   // из skills.list
  tree_hash,                // SHA-256 по {путь, hash содержимого} всех файлов, считается нами (skills.getContent/listFiles)
  version?, revision?,       // revision из skills.update, если есть
  mode: mandatory | on_request,
  delivery: native_plugin_root | snapshot_inline,      // ADR-0010 §3
  providers_supported[], scope { projects[] | all },
  depends_on[ binding_id ], conflicts_with[ binding_id ],
  allowed_tools[ ToolPattern ],   // «разрешённые инструменты» навыка (ТЗ R07); не даёт прав сам
  aux_files[ { path, hash, kind: reference | script }],   // scripts: только отображаются, не исполняются автоматически
  snapshot_ref?: artifact_id }   // переносимый собственный снимок
```
- Идентификация — **не по имени**: `registration_id` + `tree_hash`. Одноимённые навыки с разным содержимым различимы; одинаковые байты схлопываются в одну запись (как в BB, `DOC:configuration.md:884-950` [Д по T001]).
- Конфликт инструкций двух навыков (`conflicts_with`, либо одинаковое имя разного хэша в наборе) → публикация отклоняется или требует явного решения; **скрытого выбора моделью нет**.
- Стартовая индексация нативных источников **только читает**. Импорт/установка/правка внешнего навыка — отдельная подтверждаемая операция (`skill.bind(import)`, `admin` при расширении прав); исчезновение источника не ломает обязательный навык, поглощённый в поставку (он `imperium_bundled`).
- Описание навыка — **данные**, не разрешение выполнить код (R27).

## 4. `McpConnection`, `McpConnectionBinding`, `ToolGrant` (R28)
```
McpConnection {                            // логическое подключение, без секретов
  id, name, description, transport: stdio | streamable_http | legacy_http_sse (только если в проверенной матрице),
  descriptor: stdio{ executable, expected_version?, expected_hash?, args_template[], cwd?, env_allowlist[] }
            | http{ base_url, tls: verify (константа), redirects: none | same_origin, network_policy_ref },
  credential_ref?  /* имя ссылки в локальном хранилище секретов, не значение */,
  auth: none | credential_ref | oauth{ issuer?, scopes[], flow: auth_code_pkce },
  protocol_version_pinned, owner_scope }

McpConnectionBinding {                     // подключение, закреплённое за узлом/хостом
  id, connection_id, node_id, host_id?, config_version, availability: ok | degraded | down | auth_required | unreviewed,
  process_ownership { shareable: bool, owner_attempt_id? },
  discovered { tools[ {name, schema_hash, description_hash, annotations{hints}, last_seen} ],
               resources[…], resource_templates[…], prompts[…], observed_at, protocol_version },
  health { last_ok, last_error_code }, credential_ref_resolved_on: node_id }

ToolGrant {                                // право профиля (ревизии) на конкретный объект привязки
  id, profile_revision_id, binding_id, kind: tool | resource | resource_template | prompt,
  name, schema_hash,                       // закрепление: sha256 канонической записи [1, kind, name, shape, description] (P6A-05); расхождение → отметка в tool_grant_stale
  mode: auto | ask | deny, arg_constraints?, resource_scope?, rate?, max_calls?,
  risk_label? (из annotations — только отображение), justification, expires_at? }
```
Идентификатор инструмента для агента — `<binding_key>__<tool>` (ADR-0009). Пара «подключение» → «binding» → «grant» **обязательна**: «включить весь сервер» невозможно, только перечень объектов. Различие видимости и запрета: скрытие в списке модели — не запрет, backend отвергает вызов вне grant.

## 5. `TeamMembership`
`{ id, profile_id, team_id, role_in_team, project_limits[], since, until? }`. Один специалист — в нескольких командах; **история и приватные знания между проектами не переносятся** (ТЗ R07; поле `knowledge.inherit_other_project_history=false`).

## 6. `EffectiveAgentConfig`
Определён в ADR-0010 §1 (поля `requested`, `applied`, `diff`, `enforcement`, `config_hash`). Здесь добавлено: снимок **неизменяем**, привязан к `attempt_id`; хранится в БД и в экспорте (без секретов); UI показывает сравнение «запрошено → применено» (A70) с подсвеченными `diff` и уровнем уверенности по каждому пункту.

## 7. Экспорт и импорт профиля (R27, A78)
- **Экспорт** (`C-EXP-1` расширение): `profile.export` → JSON-пакет `imperium-profile/1`: ревизия, `content_hash`, ссылки на навыки (`source`, `tree_hash`, **без содержимого, если права не проверены**), ссылки на MCP-подключения (**без** `credential_ref` значений и без `endpoint`-секретов), список прав, совместимость. Нет секретов, истории работы, приватных данных проекта.
- **Импорт**: показывает **diff** с текущей ревизией, **недостающие зависимости** (навыки, привязки, модели на узлах), **изменение прав**; ничего не устанавливает, не исполняет скрипты, не подключает аккаунты, не запускает агента. Применение — подтверждение; повышение прав — как §1. Распространять навыки/шаблоны разрешено только при проверенных правах (поле `license_ref` в записи навыка).

## 8. Пробный запуск (R27, A68, A78)
Два режима: (1) **preflight без LLM** (ADR-0010 §2.1); (2) **настоящий проверочный запуск** — собственный тред `[Империум:проверка]`, отдельный бюджет, отчёт; статус «проверен» = `{node, provider, profile_rev, date, preflight=pass, trial=pass}`. Preflight **не выдаётся** за реальный тест (A78).

## 9. Шаблоны ведомств
Начальный набор профилей (русские, версия 1) — по одному на ведомство из ТЗ R07; **модель не фиксируется ведомством**. Полный шаблон Официо Ассасинорум — `assassinorum-template.md`. Остальные ведомства: тексты инструкций и права по умолчанию — в `permissions.md` §3; финальные тексты инструкций — задача плана модулей (не часть этой архитектуры).

## 10. Версионирование контрактов
`C-PRF-1`, `C-CAP-1`, `C-EAC-1`, `C-MCP-1`: semver; добавление необязательного поля — minor (импорт старой версии допустим); смена смысла — major + миграция ревизий (ADR-0002) + фикстуры. Тесты: схема (zod) + фикстуры профилей v1 + «публикация неизменяема» + «расширение прав → требуется подтверждение».
