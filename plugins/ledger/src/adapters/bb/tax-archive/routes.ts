import {
  defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  archiveInput, archiveKind, archiveRecord, contentBase64, submissionPayload, TaxArchiveError,
} from "../../../core/tax-archive/model.ts";
import { id, page, type Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { migrateTaxArchive } from "./migration.ts";
import { createTaxArchiveStore } from "./store.ts";

const byId = z.strictObject({ id });
export const taxArchiveRpcContract = defineRpcContract({
  "taxArchive.add": { input: archiveInput, output: archiveRecord },
  "taxArchive.get": { input: byId, output: archiveRecord.nullable() },
  "taxArchive.list": {
    input: page.extend({ kind: archiveKind, periodId: id.optional() }),
    output: z.strictObject({ items: z.array(archiveRecord), next: z.number().int().positive().nullable() }),
  },
  "taxArchive.file": { input: byId, output: z.strictObject({ contentBase64 }) },
  "taxArchive.packagePayload": { input: byId, output: submissionPayload },
});

export type ResolveTaxArchiveActor = (context: ExperimentalPluginRpcHandlerContext) => Actor | null;

/** Told after a record is added, inside its transaction: a filed 130 or 100 closes its period for «IRPF»; `prepared` — what
 * `ArchivePrepare` counted for it, written in the same transaction (K3d-6a). */
export type ArchiveAdded = (record: z.output<typeof archiveRecord>, actor: Actor | null, prepared: unknown) => void;

/**
 * K3d-6a: counted before a record is added — what it holds that the archive's transaction writes with it. `fresh()` tells
 * the count still stands (no write since it): the record is added right after it is asked, or counted again.
 */
export type ArchivePrepare = (input: z.output<typeof archiveInput>) => Promise<{ prepared: unknown; fresh(): boolean } | null>;

/** Awaited after a record is added and committed: a filed quarter or year has its figures fixed. */
export type ArchiveSettled = (record: z.output<typeof archiveRecord>, actor: Actor | null) => Promise<void>;

export function registerTaxArchiveRoutes(bb: BbPluginApi, resolveActor: ResolveTaxArchiveActor, added?: ArchiveAdded, settled?: ArchiveSettled,
  prepare?: ArchivePrepare): void {
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  migrateTaxArchive(db);
  const archive = createTaxArchiveStore(db);

  async function refusing<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TaxArchiveError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }

  function run<T>(context: ExperimentalPluginRpcHandlerContext, handler: (actor: Actor | null) => T): T {
    try {
      return handler(resolveActor(context));
    } catch (error) {
      if (error instanceof TaxArchiveError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      throw error;
    }
  }

  bb.rpc.register(taxArchiveRpcContract, {
    "taxArchive.add": async (input, context) => {
      let done: { record: z.output<typeof archiveRecord>; actor: Actor | null } | null = null;
      // K3d-6a: what the record holds, counted before its transaction; counted again when a write came in between.
      // Three counts at most (as `writeCounted` on the start and the restore), the record added right after a fresh one.
      let counted = prepare ? await refusing(() => prepare(input)) : null;
      for (let counts = 1; counted && !counted.fresh(); counts++) {
        if (counts >= 3) throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Декларация не сохранена в архив: данные менялись во время её загрузки, ничего не записано. Загрузите её снова." });
        counted = await refusing(() => prepare!(input));
      }
      const result = run(context, actor => archive.add(actor, input, record => {
        done = { record, actor };
        added?.(record, actor, counted?.prepared ?? null);
      }));
      const after = done as { record: z.output<typeof archiveRecord>; actor: Actor | null } | null;
      if (after && settled) await refusing(() => settled(after.record, after.actor));
      return result;
    },
    "taxArchive.get": ({ id }, context) => run(context, actor => archive.get(actor, id)),
    "taxArchive.list": (input, context) => run(context, actor => archive.list(actor, input)),
    "taxArchive.file": ({ id }, context) => run(context, actor => archive.file(actor, id)),
    "taxArchive.packagePayload": ({ id }, context) => run(context, actor => archive.packagePayload(actor, id)),
  }, { experimental_discoverable: false });
}
