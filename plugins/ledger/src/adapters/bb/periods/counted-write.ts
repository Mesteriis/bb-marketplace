// K3d-6a: a count made before its transaction (asynchronous: the quarter's income, its composition) is written only while
// the data it read stands — the version taken before the count is the version inside the transaction; otherwise it is
// counted again, never written stale. The start's and the restore's moves write by it; the archive's own transaction
// checks the same before it begins (`taxArchive.add`).
import { dataVersion } from "../data-version.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";

export class StaleCount extends Error {
  constructor() {
    super("Данные менялись во время записи: повторите действие.");
  }
}

export async function writeCounted<T, R>(db: ImportDatabase, count: () => Promise<T>, write: (counted: T) => R, attempts = 3): Promise<R> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const version = dataVersion(db);
    const counted = await count();
    const done = registryTransaction(db, () => dataVersion(db) === version ? { written: write(counted) } : null);
    if (done) return done.written;
  }
  throw new StaleCount();
}
