# Git tree provider

`makosh.git-provider` exposes the tree of a commit as a read-only Commander
endpoint (`git-ro`). The server running Commander needs Git 2.42 or later
for NUL-delimited `cat-file -Z` responses.

Select a Git repository by absolute server path and enter a ref or commit.
Use a full commit ID to keep the view fixed. A symbolic ref is resolved on
each request. A listing cursor is valid only for the tree it came from.
Read operations use blob contents from Git's object store. Working-tree
changes are ignored. Symlinks and submodules appear in listings and are
not followed.

Each read at a nonzero offset streams the blob from the beginning and
discards the bytes before that offset. Repeated reads at large offsets
therefore process the same prefix again and can be slow on large blobs.

From `plugins/commander` after installing the plugin's build dependencies:

```sh
npm run build --prefix extensions/git-provider
```

Install the resulting `extensions/git-provider/dist/package` directory, or
archive its contents with `commander-extension.json` at the archive root.
The package includes `dist/index.mjs` and `dist/THIRD_PARTY_NOTICES` and runs
with the host's Node and Git.

If Git cannot resolve the configured commit, the extension journal records
a diagnostic without echoing the repository path or ref.
