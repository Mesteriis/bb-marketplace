# Releasing

The `mesteriis` marketplace follows `main` in [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace).
A separately tagged release uses a Git tag named `<plugin>/vX.Y.Z`
(for example `mail/v0.1.0`). BB reads these tags directly: a user who installed
a range such as `^0.1.0` gets the highest tag the range allows, and
`bb plugin update` moves them forward.

A tag is permanent. BB records the commit a tag pointed at and refuses the
plugin if the tag later moves, so fix a bad release with a new version.

## Release a plugin

1. Set the new version in `plugins/<plugin>/package.json` and run
   `npm install --package-lock-only` there.
2. Move the `Unreleased` notes in the plugin's `CHANGELOG.md` under the new
   version and date.
3. If the short description or the surfaces changed, update `bb.description`,
   `PLUGIN_OVERVIEW.md`, and the entry in `marketplace.json` together.
4. Check that the catalog entry points to the package directory on `main`.
   Keep its installed ID stable when changing the display name.
5. Run the checks:

   ```sh
   node scripts/check-manifests.mjs
   cd plugins/<plugin> && npm run check && npm run build
   ```

6. Commit, merge to `main`, then tag that commit and push the tag:

   ```sh
   node scripts/release-info.mjs <plugin>/vX.Y.Z   # tag and manifest agree?
   git tag -a <plugin>/vX.Y.Z -m "Release <plugin> vX.Y.Z"
   git push origin <plugin>/vX.Y.Z
   ```

The `Release` workflow then repeats the checks on the tagged commit and
publishes a GitHub release with generated notes.

## Where users install from

Add the marketplace once, then use a catalog ID with `@mesteriis`.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
bb plugin install makosh-mail@mesteriis
```

For a direct Git installation of Mail, select its directory in the same repository.

```sh
bb plugin install git:https://github.com/avm-bb/bb-marketplace.git@main --subdirectory plugins/mail
```

These are alternative sources for the same plugin. Check an existing installation with `bb plugin source makosh-mail` before changing its source. Publishing here does not submit a plugin to the [BB Community marketplace](https://github.com/get-bb/marketplace).

## Building in CI

CI builds with a pinned BB CLI from npm (`bb-app`, the `BB_APP_VERSION`
variable in `.github/workflows/`). Raise it together with a plugin's
`engines.bb` and SDK pin; `bb plugin types` in the plugin directory syncs the
SDK and the type-only pins to the BB you run locally.
