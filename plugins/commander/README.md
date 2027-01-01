# Makosh Commander

Makosh Commander is an experimental two-pane file manager for BB hosts, SFTP, SMB, FTP/FTPS, S3-compatible storage and WebDAV. See the [plugin overview](PLUGIN_OVERVIEW.md) for connections and file operations.

From this directory, run `npm install`, `npm run check`, and `npm run build`.

See [the foundation ADR](docs/adr/0001-foundation.md) and [stage 1 slices](docs/slices/README.md).

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/commander) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace).

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install makosh-commander@mesteriis
```
