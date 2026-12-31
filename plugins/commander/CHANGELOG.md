# Changelog

## Unreleased

- Карточки Империума не получают инструменты и навык Commander.

## 0.3.0 — 2026-11-30

- Added trusted extensions for viewers and read-only providers. Each extension version runs in a separate process on the Commander server.
- Added an owner-only extension manager to inspect and install packages from a directory, ZIP/TGZ or Git ref, enable and disable them, update or roll back, review changed files and read process logs.
- Added paged viewer documents in F3 and viewer selection in `commander_read`. `commander_extensions` lists installed extensions and their state.
- Added the TypeScript extension SDK, provider conformance command and three separate example packages for source code, binary and SQLite structure, and read-only Git trees.
- Documented the extension protocol, manifest and package authoring in docs/extensions. Acceptance is recorded in docs/stage-3-acceptance.md.

## 0.2.1 — 2026-11-29

- Fixed the install from the marketplace: `@radix-ui/react-slot`, `@radix-ui/react-checkbox` and `@get-bb/plugin-sdk` are runtime dependencies, because a Git install omits devDependencies and the frontend and server bundles failed to build.

## 0.2.0 — 2026-11-29

- Added the S3-compatible storage provider (stage 2b): profiles with a Vault secret and a pinned certificate, the owner's connection check, direct and multipart writes, the capability matrix.
- Added the WebDAV provider (stage 2b): its own HTTPS client with a pinned certificate, files created by MOVE, replace and delete only after the owner's check, the capability matrix.
- Added the SMB provider (stage 2b): a separate signed SMB 3 helper program, the owner's write check, atomic renames, names kept exactly in listings.
- Added the FTP/FTPS provider (stage 2b): a certificate pinned on both channels, writes, renames and removals only with the owner's check-window consent, unconfirmed copy times kept as unknown across restarts.

- Case rules are asked per directory (volume) before planning, re-checked before a run, and unknown counts as case-insensitive; directory comparison and synchronization never merge `a` and `A` on one side.
- A cancelled `writeOpen` whose reply was lost is `outcome_unknown`; a known but offline host is a retryable error and interrupted jobs over it wait.

- BB hosts: the endpoint list reports each host's own case sensitivity (a Linux host was shown as case-insensitive until it was first opened), and hides hosts that are disconnected or not active.
- A host that drops while a chunk is written or a temporary file is created now gives `outcome_unknown` (it was `connection_failed`, a final failure), so the retry cleans the abandoned temporary file.
- Removing a directory tree no longer stops on a false `source_changed`; a provider's refusal to remove a non-empty directory is a conflict on that directory.
- Acceptance of stage 2b: docs/stage-2b-acceptance.md.

## 0.1.0

- Added the experimental Commander page, plugin entry points, and checks for core and UI import boundaries.
