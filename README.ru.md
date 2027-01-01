# Mesteriis · BB Marketplace

[English](README.md) · [Каталог BB](marketplace.json) · [Реестр исходников](subtrees.json) · [Обновление плагинов](docs/subtree-maintenance.md)

[Mesteriis](https://github.com/Mesteriis) разрабатывает собственные плагины для [BB](https://github.com/get-bb/bb) и дорабатывает плагины других авторов. Git-репозитории находятся в организации **[avm-bb](https://github.com/avm-bb)** на GitHub. Магазин публикуется из ветки `main` репозитория [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace). Его ID в BB остаётся прежним — **`mesteriis`**.

## Установка

Добавьте магазин один раз. Если `bb marketplace list` уже показывает `mesteriis`, пропустите эту команду.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Для установки выберите ID плагина в таблице ниже. Например, так можно найти и установить Makosh Animation, а затем проверить доступные обновления.

```sh
bb plugin search animation
bb plugin install animation@mesteriis
bb plugin outdated
```

У доработанных версий Makosh сохранены прежние ID, команды и пути хранения. Проверьте источник установленного плагина командой `bb plugin source animation`. Для обновления используйте `bb plugin update animation`. Если плагин установлен из другого источника, перед переходом сделайте копию данных. При удалении плагина BB удаляет его настройки и локальные данные.

## Git и обновления от авторов

```sh
git clone https://github.com/avm-bb/bb-marketplace.git
cd bb-marketplace
node scripts/configure-subtree-remotes.mjs
```

Обычное клонирование даёт все исходники в `plugins/`. Последняя команда нужна для разработки и добавляет ссылки на рабочие репозитории и оригиналы авторов. У каждого пакета свои зависимости и сборка. [Инструкция по работе с Git](docs/subtree-maintenance.md) описывает настройку существующей копии и перенос изменений из upstream.

## Плагины

По названию открывается README с инструкцией по настройке и системными требованиями. BB устанавливает версию из этого магазина. У доработанных плагинов есть ссылки на рабочую ветку и оригинал автора.

### Собственные разработки (22)

| Плагин | ID | Назначение |
| --- | --- | --- |
| [Chertog \[Experimental\]](plugins/chertog/README.md) | `chertog` | Раскладки тредов, встроенных панелей и предпросмотра |
| [Credential Vault](plugins/credential-vault/README.md) | `makosh-credential-vault` | Хранение паролей на macOS, импорт из Keychain и 1Password |
| [Makosh AI \[Experimental\]](plugins/makosh-ai/README.md) | `makosh-ai` | Потоковые ответы ИИ для других плагинов BB |
| [Makosh Commander \[Experimental\]](plugins/commander/README.md) | `makosh-commander` | Двухпанельный файловый менеджер, сравнение и перенос файлов |
| [Makosh Composer](plugins/composer/README.md) | `makosh-composer` | Оформление поля ввода и меню действий |
| [Makosh Git](plugins/bb-git-dashboard/README.md) | `bb-git-dashboard` | Рабочие деревья, ревью, задачи, пул-реквесты и CI |
| [Makosh Goal](plugins/goal/README.md) | `makosh-goal` | Версии брифов, ревью плана и работа по этапам |
| [Makosh Mail \[Experimental\]](plugins/mail/README.md) | `makosh-mail` | Почта iCloud, Gmail и IMAP, поиск и проверка черновиков |
| [Makosh Navigation](plugins/navigation/README.md) | `makosh-navigation` | Настройка навигации, групп и значков BB |
| [Makosh Pepel](plugins/pepel/README.md) | `makosh-pepel` | Нагрузка на Mac и ограничение параллельных субтредов |
| [Makosh Sidebar \[Experimental\]](plugins/sidebar/README.md) | `makosh-sidebar` | Навигация по проектам, состояние тредов и планы |
| [Makosh Taskboard \[Experimental\]](plugins/taskboard/README.md) | `makosh-taskboard` | Локальные доски, задачи Jira и учёт времени |
| [Makosh Telegram \[Experimental\]](plugins/telegram/README.md) | `makosh-telegram` | Клиент Telegram на TDLib для macOS |
| [Makosh Thread Health](plugins/thread-health/README.md) | `makosh-thread-health` | Перенос работы из перегруженного треда в новый |
| [Makosh Zoom \[Experimental\]](plugins/zoom/README.md) | `makosh-zoom` | Планирование звонков Zoom и участие во встречах |
| [MCP Каталог](plugins/mcp-catalog/README.md) | `makosh-mcp-catalog` | Поиск, проверка и установка MCP-серверов |
| [Remote Hub \[Experimental\]](plugins/remote-hub/README.md) | `makosh-remote-hub` | Сеансы SSH, RDP и Proxmox |
| [Заметки](plugins/notes/README.md) | `makosh-notes` | Личные и проектные заметки со связями и вложениями |
| [Империум](plugins/imperium/README.md) | `imperium` | Заявки на разработку, запуск агентов и проверка результатов |
| [Календарь](plugins/calendar/README.md) | `makosh-calendar` | Расписание из Google Calendar и календарей macOS |
| [Макош Расчёты](plugins/ledger/README.md) | `makosh-ledger` | Бюджет, счета, движение денег и налоги |
| [Охрана секретов \[Experimental\]](plugins/secrets-guard/README.md) | `makosh-secrets-guard` | Временный доступ к защищённым файлам в Claude Code |

### Плагины из сторонних сборников с отдельными репозиториями (13)

| Плагин | ID | Назначение | Рабочая ветка | Оригинал |
| --- | --- | --- | --- | --- |
| [Makosh Agent Instructions](plugins/agent-instructions/README.md) | `agent-instructions` | Инструкции, навыки и подсказки плагинов для агентов | [makosh-agent-instructions](https://github.com/avm-bb/makosh-agent-instructions/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/agent-instructions) |
| [Makosh Agent Plugins](plugins/agent-plugins/README.md) | `agent-plugins` | Общие навыки и инструменты MCP для провайдеров BB | [makosh-agent-plugins](https://github.com/avm-bb/makosh-agent-plugins/tree/main) | [patleeman](https://github.com/patleeman/bb-plugins/tree/main/packages/bb-plugin-agent-plugins) |
| [Makosh Docker](plugins/docker/README.md) | `docker` | Управление контейнерами, образами, томами и сетями | [makosh-docker](https://github.com/avm-bb/makosh-docker/tree/main) | [grikomsn](https://github.com/grikomsn/bb-plugins/tree/main/packages/bb-plugin-docker) |
| [Makosh Dockside](plugins/dockside/README.md) | `dockside` | Группировка тредов и агентов по проектам | [makosh-dockside](https://github.com/avm-bb/makosh-dockside/tree/main) | [MateoCerquetella](https://github.com/MateoCerquetella/bb-plugins/tree/main/plugins/dockside) |
| [Makosh Open in Window](plugins/open-in-window/README.md) | `open-in-window` | Открытие треда в отдельном окне браузера | [makosh-open-in-window](https://github.com/avm-bb/makosh-open-in-window/tree/main) | [csells](https://github.com/csells/bb-plugins/tree/main/plugins/open-in-window) |
| [Makosh Plannotator](plugins/plannotator/README.md) | `plannotator` | Ревью планов с возвратом решения в тред | [makosh-plannotator](https://github.com/avm-bb/makosh-plannotator/tree/main) | [patleeman](https://github.com/patleeman/bb-plugins/tree/main/packages/bb-plugin-plannotator) |
| [Makosh Read Aloud](plugins/read-aloud-local/README.md) | `read-aloud-local` | Озвучивание сообщений чата с управлением воспроизведением | [makosh-read-aloud-local](https://github.com/avm-bb/makosh-read-aloud-local/tree/main) | [csells](https://github.com/csells/bb-plugins/tree/main/plugins/read-aloud) |
| [Makosh Secrets](plugins/scott-secrets/README.md) | `scott-secrets` | Запрос значений для dotenv и подтверждение команд sudo | [makosh-scott-secrets](https://github.com/avm-bb/makosh-scott-secrets/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/scott-secrets) |
| [Makosh Skills](plugins/skills/README.md) | `skills` | Просмотр доступных навыков и добавление команд в чат | [makosh-skills](https://github.com/avm-bb/makosh-skills/tree/main) | [gpambrozio](https://github.com/gpambrozio/bb-plugins/tree/main/skills) |
| [Makosh Source Control](plugins/source-control/README.md) | `source-control` | Ветка, изменения и пул-реквест текущего треда | [makosh-source-control](https://github.com/avm-bb/makosh-source-control/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/source-control) |
| [Makosh Tokenomics](plugins/tokenomics/README.md) | `tokenomics` | Расход токенов, время и прогноз использования | [makosh-tokenomics](https://github.com/avm-bb/makosh-tokenomics/tree/main) | [danielbachhuber](https://github.com/danielbachhuber/bb-plugins/tree/main/bb-plugin-tokenomics) |
| [Makosh TreadChat](plugins/treadchat/README.md) | `makosh-treadchat` | Интерактивные ответы и вопросы над полем ввода | [makosh-treadchat](https://github.com/avm-bb/makosh-treadchat/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/genui) |
| [Makosh Русский язык](plugins/ru/README.md) | `ru` | Перевод навигации, меню и настроек на русский | [makosh-ru](https://github.com/avm-bb/makosh-ru/tree/main) | [nick8cyber](https://github.com/nick8cyber/bb-addons/tree/main/plugins/bb-plugin-ru) |

### Доработанные форки (5)

| Плагин | ID | Назначение | Рабочая ветка | Оригинал |
| --- | --- | --- | --- | --- |
| [Makosh Dictation Shortcuts](plugins/dictation-shortcuts/README.md) | `dictation-shortcuts` | Горячие клавиши для голосового ввода BB | [makosh-dictation-shortcuts](https://github.com/avm-bb/makosh-dictation-shortcuts/tree/marketplace/dictation-shortcuts) | [architawr](https://github.com/architawr/bb-plugin-dictation-shortcuts) |
| [Makosh Meetings](plugins/meetings/README.md) | `meetings` | Запись и расшифровка онлайн-встреч | [makosh-meetings](https://github.com/avm-bb/makosh-meetings/tree/marketplace/meetings) | [AiXenix](https://github.com/AiXenix/bb-plugin-meetings) |
| [Makosh Obsidian at Home](plugins/wikilinks/README.md) | `wikilinks` | Markdown-редактор со ссылками между заметками | [makosh-wikilinks](https://github.com/avm-bb/makosh-wikilinks/tree/marketplace/wikilinks) | [classicrob](https://github.com/classicrob/obsidian-at-home) |
| [Makosh Russian](plugins/russian/README.md) | `russian` | Перевод описаний и подсказок на русский | [makosh-russian](https://github.com/avm-bb/makosh-russian/tree/marketplace/russian) | [g94590](https://github.com/g94590/bb-plugin-russian) |
| [Makosh Unified Inbox](plugins/unified-inbox/README.md) | `unified-inbox` | Единый список переписок Gmail, WhatsApp, Messages и LinkedIn | [makosh-unified-inbox](https://github.com/avm-bb/makosh-unified-inbox/tree/marketplace/unified-inbox) | [robertsinke](https://github.com/robertsinke/bb-plugin-unified-inbox) |

### Доработки только в магазине (9)

| Плагин | ID | Назначение | Оригинал |
| --- | --- | --- | --- |
| [Makosh Animation](plugins/animation/README.md) | `animation` | Анимация технических схем и экспорт в HTML | [MacHatter1](https://github.com/MacHatter1/bb-plugin-animation) |
| [Makosh Beautiful Chat](plugins/beautiful-chat/README.md) | `beautiful-chat` | Оформление сообщений, поля ввода и хода работы | [diip3sh](https://github.com/diip3sh/bb-plugin-beautiful-chat) |
| [Makosh Computer Use](plugins/cua-driver/README.md) | `cua-driver` | Управление приложениями и браузером через Cua Driver | [juanbermudez](https://github.com/juanbermudez/bb-plugin-cua-driver) |
| [Makosh Design Canvas](plugins/design-canvas/README.md) | `design-canvas` | Редактирование и обсуждение HTML-макетов на холсте | [anh-chu](https://github.com/anh-chu/bb-plugin-design-canvas) |
| [Makosh Image Preview](plugins/image-preview/README.md) | `image-preview` | Миниатюры и полноразмерный просмотр изображений в чате | [Dwite](https://github.com/Dwite/bb-plugin-image-preview) |
| [Makosh Notifications Pro](plugins/notifications-pro/README.md) | `notifications-pro` | Уведомления, счётчик на значке и центр уведомлений | [kr3t3n](https://github.com/kr3t3n/bb-plugin-notifications-pro) |
| [Makosh SQL](plugins/sql/README.md) | `sql` | Обзор PostgreSQL и выполнение запросов с контролем записи | [yazydzhi](https://github.com/yazydzhi/bb-plugin-sql) |
| [Makosh Subagents](plugins/subagents/README.md) | `subagents` | Просмотр субагентов и дочерних тредов | [imyeskela](https://github.com/imyeskela/bb-plugin-subagents) |
| [Makosh Thread Images](plugins/thread-images/README.md) | `thread-images` | Галерея изображений, открытых агентом в треде | [kartollikaa](https://github.com/kartollikaa/bb-plugin-thread-images) |

## Проверки и лицензии

```sh
node scripts/check-manifests.mjs
node scripts/check-subtrees.mjs
node --test scripts/*.test.mjs site/test/*.test.mjs
```

CI также проверяет и собирает изменённые пакеты. Для собственного кода магазина действует лицензия [MIT](LICENSE). Доработанные пакеты сохраняют авторство и условия исходных лицензий. См. [сведения о стороннем коде](THIRD_PARTY_NOTICES.md), [тексты лицензий](licenses/) и уведомления внутри пакетов.
