# Makosh Subagents

Inspect the subagents that belong to the current chat without mixing in agents from
other projects or conversations.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/subagents) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `subagents` for commands and settings.

[Upstream](https://github.com/imyeskela/bb-plugin-subagents) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/subagents/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install subagents@mesteriis
```

## Features

- Active native delegations from the current chat, plus child and nested BB threads.
- Live active/idle/error/needs-input status.
- Provider beside every agent; model and reasoning settings for child BB threads.
- Model and reasoning omitted when the SDK does not report them.
- Hidden worker threads included.
- Auto-refresh while the chat is open.
- Read-only transcript for provider-native subagents.
- Full embedded BB chat and one-click split view for child BB threads.
- Active-agent badge in the thread header.

## Local checkout

For local development:

```bash
npm install --include=dev
npm run check
bb plugin install . --yes
```

Open an existing thread and click the **Subagents** button in its header, or
choose **Subagents** from the right panel's new-tab actions.

## Compatibility

Requires BB 0.41 or newer and Plugin SDK 0.4.34 or newer.

## License

MIT
