# Makosh Source Control

One **Change** per branch: the checkout's state from the host that has it, and its GitHub pull request from a site with a signed-in `gh`, shown the same way on every bb surface.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/source-control) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `source-control` for commands and settings.

[Standalone repository](https://github.com/avm-bb/makosh-source-control/tree/main) · [Upstream](https://github.com/smsunarto/bb-plugins/tree/main/plugins/source-control) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/source-control/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install source-control@mesteriis
```

## What the tab shows

Status: Phase 1 of the Source Control plan. It adds a thread **Changes** tab beside the existing GitButler and Review plugins, which stay installed until cutover.

- **Local facet:** read on the thread's own checkout host with plain git.
- **Forge facet:** read with `gh` on the bb server when it is signed in, otherwise on the checkout's host.
- **Freshness:** the server reads a thread only while its tab is visible, keeps each facet's last good value, and labels it with when it was read and what is wrong now.
