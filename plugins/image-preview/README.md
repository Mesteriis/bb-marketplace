# Makosh Image Preview

`bb-plugin-image-preview` turns images in BB chat messages into compact,
clickable thumbnails. Click or press Enter/Space on a thumbnail to open a
larger lightbox. Escape, the close button, or the backdrop closes it.

It supports images rendered by Markdown, temporary/blob images, and ordinary
image-file links in message content. Composer previews and small UI artwork
are left unchanged. Local image links into the open thread’s storage load through
BB’s thread file endpoint. Other local files keep their normal open-file action.
If a thumbnail cannot load, the original link remains available.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/image-preview) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `image-preview` for commands and settings.

[Upstream](https://github.com/Dwite/bb-plugin-image-preview) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/image-preview/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install image-preview@mesteriis
```

## Local development

```sh
npm install
bb plugin install .
```

After editing the plugin:

```sh
bb plugin reload image-preview
```

## Verify

```sh
npm test
npm run typecheck
npm run build
```
