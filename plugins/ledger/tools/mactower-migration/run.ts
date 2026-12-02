import { linkSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { ImportError, loadMacTowerSnapshot, sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { copyInput, exists, fileHash, MigrationError, requireStandalone } from "./files.ts";

const sourceFiles = ["invoices.sqlite", "work.sqlite", "mapping.json"] as const;

function outputPath(source: string, destination: string) {
  const parent = realpathSync(dirname(resolve(destination)));
  const stat = lstatSync(parent);
  const fromSource = relative(source, parent);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new MigrationError("Выходной каталог должен принадлежать оператору и быть закрыт для группы и остальных.");
  }
  if (!isAbsolute(fromSource) && fromSource !== ".." && !fromSource.startsWith(".." + sep)) {
    throw new MigrationError("Выходной каталог должен находиться вне снимка MacTower.");
  }
  const output = join(parent, basename(destination));
  if (["", "-wal", "-shm", "-journal"].some(suffix => exists(output + suffix))) {
    throw new MigrationError("Выходной путь или его служебный файл уже существует.");
  }
  return output;
}

function totals(db: DatabaseSync) {
  const count = (table: "imported_invoices" | "imported_worklogs") =>
    Number(db.prepare(`SELECT count(*) AS total FROM ${table}`).get()?.total);
  return { invoices: count("imported_invoices"), worklogs: count("imported_worklogs") };
}

function verifyOriginals(db: DatabaseSync, source: string) {
  const { invoices } = loadMacTowerSnapshot(source);
  const find = db.prepare("SELECT pdf, record FROM imported_invoices WHERE archive=? AND year=? AND number=?");
  for (const invoice of invoices) {
    const stored = find.get(invoice.archive, invoice.year, invoice.number);
    if (!(stored?.pdf instanceof Uint8Array) || !(stored.record instanceof Uint8Array)
      || sha256(stored.pdf) !== invoice.pdfHash || sha256(stored.record) !== invoice.recordHash) {
      throw new MigrationError("Хеш оригинала счёта в выходной БД не совпал со снимком.");
    }
  }
  return invoices.length;
}

function migrate(source: string, baseline: string, confirmation?: string, output?: string) {
  const stage = mkdtempSync(join(output ? dirname(output) : tmpdir(), ".ledger-mactower-"));
  try {
    const fingerprints = Object.fromEntries(sourceFiles.map(name => [
      name, copyInput(join(source, name), join(stage, name)),
    ]));
    const candidate = join(stage, "ledger.sqlite");
    const baselineSha256 = copyInput(baseline, candidate);
    const db = new DatabaseSync(candidate);
    let result;
    try {
      db.exec("PRAGMA trusted_schema = OFF");
      if (db.prepare("SELECT MAX(version) AS version FROM ledger_registry_schema").get()?.version !== 1) {
        throw new MigrationError("Нужна согласованная копия инициализированной БД Ledger с поддерживаемой схемой.");
      }
      const importer = createImporter(db, stage);
      const summary = importer.preview();
      const expected = sha256(JSON.stringify(["ledger-mactower-offline-v1", fingerprints, baselineSha256, summary.token]));
      const preview = { confirmation: expected, fingerprints, baselineSha256, summary };
      if (!output) return preview;
      if (confirmation !== expected) throw new MigrationError("Подтверждение устарело. Сформируйте новый предпросмотр.");
      if (summary.counts.conflict) throw new MigrationError("Во входных данных есть конфликт. Выходная БД не создана.");

      const before = totals(db);
      importer.apply(summary.token);
      const after = totals(db);
      const repeat = importer.preview();
      if (after.invoices + after.worklogs !== before.invoices + before.worklogs + summary.counts.insert
        || repeat.counts.insert || repeat.counts.update || repeat.counts.conflict
        || JSON.stringify(summary.matched) !== JSON.stringify(repeat.matched)) {
        throw new MigrationError("Не сошлись количество записей или итоги повторного предпросмотра.");
      }
      const verifiedOriginals = verifyOriginals(db, stage);
      result = { ...preview, totals: after, repeat, verifiedOriginals };
    } finally {
      db.close();
    }
    requireStandalone(candidate);
    const outputSha256 = fileHash(candidate);
    if (outputPath(source, output) !== output) throw new MigrationError("Изменился выходной каталог.");
    linkSync(candidate, output);
    return { ...result, outputSha256 };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

try {
  const [mode, source, baseline, confirmation, destination, ...extra] = process.argv.slice(2);
  if (!source || !baseline || extra.length
    || !(mode === "preview" && confirmation === undefined
      || mode === "apply" && /^[a-f0-9]{64}$/.test(confirmation ?? "") && destination)) {
    throw new MigrationError("Использование: preview <снимок> <копия Ledger> или apply <снимок> <копия Ledger> <подтверждение> <новый SQLite>.");
  }
  const directory = realpathSync(source);
  const output = destination ? outputPath(directory, destination) : undefined;
  process.stdout.write(JSON.stringify(migrate(directory, baseline, confirmation, output), null, 2) + "\n");
} catch (error) {
  process.stderr.write((error instanceof MigrationError || error instanceof ImportError
    ? error.message : "Не удалось выполнить перенос. Проверьте права, пути и схему SQLite.") + "\n");
  process.exitCode = 1;
}
