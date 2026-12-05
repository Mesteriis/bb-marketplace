# Historic snapshot fixtures

`tests/backup/fixtures/history/<revision>.json` are snapshots captured with the code of each revision, and
`src/adapters/bb/backup/history.ts` lists the layouts of intermediate builds whose fingerprints the release layouts do not
reproduce. To capture another revision (from `plugins/ledger`, in a scratch directory outside the repository):

```sh
rev=<revision>; dir=$(mktemp -d); out="$PWD/tests/backup/fixtures/history/$rev.json"
git archive $rev plugins/ledger | tar -x -C $dir --strip-components=2
ln -s "$PWD/node_modules" $dir/node_modules
cp tools/backup-history/probe.ts $dir/matrix-probe.ts
(cd $dir && node matrix-probe.ts "$out")
```

If the current code refuses it, read its layout with `catalog.ts` the same way
(`node matrix-catalog.ts <snapshot.json> <catalog.json>`) and add the entry to `history.ts`; never edit an entry.

`tests/backup/fixtures/history-rich/<revision>.json` come from `probe-rich.ts` the same way: three registry records with their
journal, two bank operations and a meeting event, so the restore by column names fills tables with data.
