# Makosh Secrets

Scott Sunarto’s fork of BB’s Secrets plugin requests credentials for dotenv files and supports approved `sudo` commands. The password cache is held in memory. The plugin ID is `scott-secrets`.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/scott-secrets) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `scott-secrets` for commands and settings.

[Standalone repository](https://github.com/avm-bb/makosh-scott-secrets/tree/main) · [Upstream](https://github.com/smsunarto/bb-plugins/tree/main/plugins/scott-secrets) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/scott-secrets/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install scott-secrets@mesteriis
```
