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

/** Told after a record is added: a filed 130 or 100 closes its period for «IRPF». */
export type ArchiveAdded = (record: z.output<typeof archiveRecord>, actor: Actor | null) => void;

/** Awaited after a record is added and committed: a filed quarter or year has its figures fixed. */
export type ArchiveSettled = (record: z.output<typeof archiveRecord>, actor: Actor | null) => Promise<void>;

export function registerTaxArchiveRoutes(bb: BbPluginApi, resolveActor: ResolveTaxArchiveActor, added?: ArchiveAdded, settled?: ArchiveSettled): void {
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  migrateTaxArchive(db);
  const archive = createTaxArchiveStore(db);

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
      const result = run(context, actor => archive.add(actor, input, record => {
        done = { record, actor };
        added?.(record, actor);
      }));
      const after = done as { record: z.output<typeof archiveRecord>; actor: Actor | null } | null;
      if (after && settled) await settled(after.record, after.actor);
      return result;
    },
    "taxArchive.get": ({ id }, context) => run(context, actor => archive.get(actor, id)),
    "taxArchive.list": (input, context) => run(context, actor => archive.list(actor, input)),
    "taxArchive.file": ({ id }, context) => run(context, actor => archive.file(actor, id)),
    "taxArchive.packagePayload": ({ id }, context) => run(context, actor => archive.packagePayload(actor, id)),
  }, { experimental_discoverable: false });
}
