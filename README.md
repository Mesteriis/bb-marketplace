# Mesteriis · BB Marketplace

[Русский](README.ru.md) · [BB catalog](marketplace.json) · [Source registry](subtrees.json) · [Maintenance](docs/subtree-maintenance.md)

[Mesteriis](https://github.com/Mesteriis) develops and maintains these [BB](https://github.com/get-bb/bb) plugins in the **[avm-bb](https://github.com/avm-bb)** GitHub organization. The marketplace lives at [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace) on `main`. Its ID in BB is still **`mesteriis`**.

## Install

Add the marketplace once. If `mesteriis` already appears in `bb marketplace list`, skip this command.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Choose a plugin by its ID. For example, to install Makosh Animation and later check for updates, use the following commands.

```sh
bb plugin search animation
bb plugin install animation@mesteriis
bb plugin outdated
```

The Makosh editions keep their existing IDs, commands and storage paths. Update an existing installation with `bb plugin update animation`. Check its source with `bb plugin source animation` first. If you have a different edition, back up your data before switching sources. Uninstalling a plugin deletes its settings and local data.

## Git and upstream updates

```sh
git clone https://github.com/avm-bb/bb-marketplace.git
cd bb-marketplace
node scripts/configure-subtree-remotes.mjs
```

A normal clone contains all plugin sources under `plugins/`. The optional last command adds remotes for the maintained repositories and original authors. Each plugin has its own dependencies and build. See [subtree maintenance](docs/subtree-maintenance.md) for existing clones and upstream updates.

## Plugins

Each name opens the plugin’s README, including setup and platform requirements. BB installs the version in this repository. For adaptations, the links also identify the working branch and original source.

### Projects maintained in this repository (22)

| Plugin | ID | Purpose |
| --- | --- | --- |
| [Chertog \[Experimental\]](plugins/chertog/README.md) | `chertog` | Arrange threads, embedded views and previews in tiles |
| [Credential Vault](plugins/credential-vault/README.md) | `makosh-credential-vault` | Store credentials on macOS and import from Keychain and 1Password |
| [Makosh AI \[Experimental\]](plugins/makosh-ai/README.md) | `makosh-ai` | Stream responses from AI providers for BB plugins |
| [Makosh Commander \[Experimental\]](plugins/commander/README.md) | `makosh-commander` | Browse, compare and transfer files between connected systems |
| [Makosh Composer](plugins/composer/README.md) | `makosh-composer` | Style the input area and its action menus |
| [Makosh Git](plugins/bb-git-dashboard/README.md) | `bb-git-dashboard` | Review changes, worktrees, issues, pull requests and CI |
| [Makosh Goal](plugins/goal/README.md) | `makosh-goal` | Version task briefs and run linked stages of work |
| [Makosh Mail \[Experimental\]](plugins/mail/README.md) | `makosh-mail` | Read and search iCloud, Gmail and IMAP mail, and review drafts |
| [Makosh Navigation](plugins/navigation/README.md) | `makosh-navigation` | Customize BB navigation, groups and icons |
| [Makosh Pepel](plugins/pepel/README.md) | `makosh-pepel` | Inspect Mac resource use and manage concurrent subthreads |
| [Makosh Sidebar \[Experimental\]](plugins/sidebar/README.md) | `makosh-sidebar` | Navigate projects and follow threads and plans |
| [Makosh Taskboard \[Experimental\]](plugins/taskboard/README.md) | `makosh-taskboard` | Manage local boards, Jira tasks and worklogs |
| [Makosh Telegram \[Experimental\]](plugins/telegram/README.md) | `makosh-telegram` | Use a TDLib Telegram client on macOS |
| [Makosh Thread Health](plugins/thread-health/README.md) | `makosh-thread-health` | Hand off an overloaded thread to a fresh one |
| [Makosh Zoom \[Experimental\]](plugins/zoom/README.md) | `makosh-zoom` | Schedule and join Zoom meetings |
| [MCP Каталог](plugins/mcp-catalog/README.md) | `makosh-mcp-catalog` | Find, review and install MCP servers |
| [Remote Hub \[Experimental\]](plugins/remote-hub/README.md) | `makosh-remote-hub` | Open SSH, RDP and Proxmox sessions |
| [Заметки](plugins/notes/README.md) | `makosh-notes` | Keep personal and project notes with attachments |
| [Империум](plugins/imperium/README.md) | `imperium` | Coordinate development requests, agents and verification |
| [Календарь](plugins/calendar/README.md) | `makosh-calendar` | Google Calendar and macOS events in one schedule |
| [Макош Расчёты](plugins/ledger/README.md) | `makosh-ledger` | Plan budgets and track cash flow, accounts and taxes |
| [Охрана секретов \[Experimental\]](plugins/secrets-guard/README.md) | `makosh-secrets-guard` | Temporarily allow access to protected files in Claude Code |

### Plugins extracted from upstream collections (13)

| Plugin | ID | Purpose | Working branch | Upstream |
| --- | --- | --- | --- | --- |
| [Makosh Agent Instructions](plugins/agent-instructions/README.md) | `agent-instructions` | Edit global and project instructions, skills and plugin prompts | [makosh-agent-instructions](https://github.com/avm-bb/makosh-agent-instructions/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/agent-instructions) |
| [Makosh Agent Plugins](plugins/agent-plugins/README.md) | `agent-plugins` | Share installed skills and MCP tools across BB providers | [makosh-agent-plugins](https://github.com/avm-bb/makosh-agent-plugins/tree/main) | [patleeman](https://github.com/patleeman/bb-plugins/tree/main/packages/bb-plugin-agent-plugins) |
| [Makosh Docker](plugins/docker/README.md) | `docker` | Manage containers, images, volumes and networks | [makosh-docker](https://github.com/avm-bb/makosh-docker/tree/main) | [grikomsn](https://github.com/grikomsn/bb-plugins/tree/main/packages/bb-plugin-docker) |
| [Makosh Dockside](plugins/dockside/README.md) | `dockside` | Organize threads and agents by project | [makosh-dockside](https://github.com/avm-bb/makosh-dockside/tree/main) | [MateoCerquetella](https://github.com/MateoCerquetella/bb-plugins/tree/main/plugins/dockside) |
| [Makosh Open in Window](plugins/open-in-window/README.md) | `open-in-window` | Open a thread in its own browser window | [makosh-open-in-window](https://github.com/avm-bb/makosh-open-in-window/tree/main) | [csells](https://github.com/csells/bb-plugins/tree/main/plugins/open-in-window) |
| [Makosh Plannotator](plugins/plannotator/README.md) | `plannotator` | Review plans and return decisions to a thread | [makosh-plannotator](https://github.com/avm-bb/makosh-plannotator/tree/main) | [patleeman](https://github.com/patleeman/bb-plugins/tree/main/packages/bb-plugin-plannotator) |
| [Makosh Read Aloud](plugins/read-aloud-local/README.md) | `read-aloud-local` | Read chat messages aloud with playback controls | [makosh-read-aloud-local](https://github.com/avm-bb/makosh-read-aloud-local/tree/main) | [csells](https://github.com/csells/bb-plugins/tree/main/plugins/read-aloud) |
| [Makosh Secrets](plugins/scott-secrets/README.md) | `scott-secrets` | Request dotenv values and approve sudo commands | [makosh-scott-secrets](https://github.com/avm-bb/makosh-scott-secrets/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/scott-secrets) |
| [Makosh Skills](plugins/skills/README.md) | `skills` | Browse the skills available in a thread and add one to chat | [makosh-skills](https://github.com/avm-bb/makosh-skills/tree/main) | [gpambrozio](https://github.com/gpambrozio/bb-plugins/tree/main/skills) |
| [Makosh Source Control](plugins/source-control/README.md) | `source-control` | View a thread’s branch, changes and pull request | [makosh-source-control](https://github.com/avm-bb/makosh-source-control/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/source-control) |
| [Makosh Tokenomics](plugins/tokenomics/README.md) | `tokenomics` | Track tokens, time and usage estimates | [makosh-tokenomics](https://github.com/avm-bb/makosh-tokenomics/tree/main) | [danielbachhuber](https://github.com/danielbachhuber/bb-plugins/tree/main/bb-plugin-tokenomics) |
| [Makosh TreadChat](plugins/treadchat/README.md) | `makosh-treadchat` | Show interactive replies and collect decisions in chat | [makosh-treadchat](https://github.com/avm-bb/makosh-treadchat/tree/main) | [smsunarto](https://github.com/smsunarto/bb-plugins/tree/main/plugins/genui) |
| [Makosh Русский язык](plugins/ru/README.md) | `ru` | Russian navigation, menus and settings | [makosh-ru](https://github.com/avm-bb/makosh-ru/tree/main) | [nick8cyber](https://github.com/nick8cyber/bb-addons/tree/main/plugins/bb-plugin-ru) |

### Maintained forks (5)

| Plugin | ID | Purpose | Working branch | Upstream |
| --- | --- | --- | --- | --- |
| [Makosh Dictation Shortcuts](plugins/dictation-shortcuts/README.md) | `dictation-shortcuts` | Dictate with the keyboard and BB voice input | [makosh-dictation-shortcuts](https://github.com/avm-bb/makosh-dictation-shortcuts/tree/marketplace/dictation-shortcuts) | [architawr](https://github.com/architawr/bb-plugin-dictation-shortcuts) |
| [Makosh Meetings](plugins/meetings/README.md) | `meetings` | Record and transcribe online meetings | [makosh-meetings](https://github.com/avm-bb/makosh-meetings/tree/marketplace/meetings) | [AiXenix](https://github.com/AiXenix/bb-plugin-meetings) |
| [Makosh Obsidian at Home](plugins/wikilinks/README.md) | `wikilinks` | Edit Markdown with linked notes and backlinks | [makosh-wikilinks](https://github.com/avm-bb/makosh-wikilinks/tree/marketplace/wikilinks) | [classicrob](https://github.com/classicrob/obsidian-at-home) |
| [Makosh Russian](plugins/russian/README.md) | `russian` | Translate descriptions and hints into Russian | [makosh-russian](https://github.com/avm-bb/makosh-russian/tree/marketplace/russian) | [g94590](https://github.com/g94590/bb-plugin-russian) |
| [Makosh Unified Inbox](plugins/unified-inbox/README.md) | `unified-inbox` | Read conversations from Gmail, WhatsApp, Messages and LinkedIn | [makosh-unified-inbox](https://github.com/avm-bb/makosh-unified-inbox/tree/marketplace/unified-inbox) | [robertsinke](https://github.com/robertsinke/bb-plugin-unified-inbox) |

### Adaptations maintained only in the marketplace (9)

| Plugin | ID | Purpose | Upstream |
| --- | --- | --- | --- |
| [Makosh Animation](plugins/animation/README.md) | `animation` | Play technical diagrams and export looping HTML | [MacHatter1](https://github.com/MacHatter1/bb-plugin-animation) |
| [Makosh Beautiful Chat](plugins/beautiful-chat/README.md) | `beautiful-chat` | Change how messages, the composer and activity look | [diip3sh](https://github.com/diip3sh/bb-plugin-beautiful-chat) |
| [Makosh Computer Use](plugins/cua-driver/README.md) | `cua-driver` | Control desktop apps and browsers through Cua Driver | [juanbermudez](https://github.com/juanbermudez/bb-plugin-cua-driver) |
| [Makosh Design Canvas](plugins/design-canvas/README.md) | `design-canvas` | Move, tune and comment on HTML artboards | [anh-chu](https://github.com/anh-chu/bb-plugin-design-canvas) |
| [Makosh Image Preview](plugins/image-preview/README.md) | `image-preview` | Open chat thumbnails in a larger viewer | [Dwite](https://github.com/Dwite/bb-plugin-image-preview) |
| [Makosh Notifications Pro](plugins/notifications-pro/README.md) | `notifications-pro` | Desktop notifications, badge counts and a notification center | [kr3t3n](https://github.com/kr3t3n/bb-plugin-notifications-pro) |
| [Makosh SQL](plugins/sql/README.md) | `sql` | Browse PostgreSQL and run queries with write controls | [yazydzhi](https://github.com/yazydzhi/bb-plugin-sql) |
| [Makosh Subagents](plugins/subagents/README.md) | `subagents` | Inspect native subagents and child threads | [imyeskela](https://github.com/imyeskela/bb-plugin-subagents) |
| [Makosh Thread Images](plugins/thread-images/README.md) | `thread-images` | See images opened by agents in a thread gallery | [kartollikaa](https://github.com/kartollikaa/bb-plugin-thread-images) |

## Checks and licenses

```sh
node scripts/check-manifests.mjs
node scripts/check-subtrees.mjs
node --test scripts/*.test.mjs site/test/*.test.mjs
```

CI also checks and builds changed packages. Original collection code is [MIT](LICENSE). Adaptations retain upstream copyright and license terms. See [third-party notices](THIRD_PARTY_NOTICES.md), [licenses](licenses/) and the notices in each package.
