# Makosh Open in Window

Adds **Open in new window** to every bb thread actions menu (sidebar row "...",
right-click, and thread header). It opens the thread's URL the way a
`target="_blank"` link does.

- `app.ts` registers the thread action with `app.slots.experimental_threadAction`.
- `server.ts` is the required backend entry; it only logs on load.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/open-in-window) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `open-in-window` for commands and settings.

[Standalone repository](https://github.com/avm-bb/makosh-open-in-window/tree/main) · [Upstream](https://github.com/csells/bb-plugins/tree/main/plugins/open-in-window) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/open-in-window/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install open-in-window@mesteriis
```

## Local development

```sh
npm test
npm run typecheck
bb plugin build
bb plugin install path:. # from this directory
```
