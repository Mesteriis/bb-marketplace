import {
  defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  archiveInput, archiveKind, archiveRecord, closingModels, contentBase64, declarationInput, declarationPreview, requireArchiveOwner, submissionPayload, TaxArchiveError,
} from "../../../core/tax-archive/model.ts";
import { id, page, type Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { migrateTaxArchive } from "./migration.ts";
import { createTaxArchiveStore } from "./store.ts";

const byId = z.strictObject({ id });
export type DeclarationShown = Omit<z.output<typeof declarationPreview>, "token">;
export const taxArchiveRpcContract = defineRpcContract({
  "taxArchive.add": { input: archiveInput, output: archiveRecord },
  /** K3d-6b: the preview of a declaration of 130, 303, 349 or 100 — loaded only by `addDeclaration` with its token. */
  "taxArchive.previewDeclaration": { input: declarationInput, output: declarationPreview },
  "taxArchive.addDeclaration": { input: z.strictObject({ declaration: declarationInput, confirmation: z.string().min(1).max(128) }), output: archiveRecord },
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

/** K3d-6b: what a declaration's load would show (counted as the load counts it); refuses as the load would. */
export type ArchivePreview = (input: z.output<typeof declarationInput>) => Promise<DeclarationShown>;

export function registerTaxArchiveRoutes(bb: BbPluginApi, resolveActor: ResolveTaxArchiveActor, added?: ArchiveAdded, settled?: ArchiveSettled,
  prepare?: ArchivePrepare, preview?: ArchivePreview): void {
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

  // The token stands for what was shown (and the declaration), not for the whole base: a background write that changes
  // nothing shown keeps it. What was shown is kept to say what changed.
  const shownBy = new Map<string, DeclarationShown>();
  const tokenOf = (input: unknown, shown: DeclarationShown) => createHash("sha256").update(JSON.stringify(["declaration-v1", input, shown])).digest("hex");
  // Each line as said inside the refusal's sentence: without its own final period.
  const lines = (shown: DeclarationShown) => [...shown.fixed, ...shown.superseded ? [shown.superseded] : [], ...shown.findings].map(line => line.replace(/\.$/u, ""));
  const owned = (context: ExperimentalPluginRpcHandlerContext) => run(context, actor => {
    requireArchiveOwner(actor);
    return actor;
  });

  async function add(input: z.output<typeof archiveInput>, context: ExperimentalPluginRpcHandlerContext) {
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
  }

  bb.rpc.register(taxArchiveRpcContract, {
    "taxArchive.add": async (input, context) => {
      // K3d-6b, decision 1: a declaration that closes a period goes through its preview.
      if (preview && input.kind === "declaration" && closingModels.has(input.model)) throw new experimental_PluginRpcRefusal({ code: "invalid",
        message: `Декларация Modelo ${input.model} загружается с предпросмотром: сначала посмотрите, что она зафиксирует в квартале, затем загрузите.` });
      return add(input, context);
    },
    "taxArchive.previewDeclaration": async (input, context) => {
      owned(context);
      if (!preview || !closingModels.has(input.model)) throw new experimental_PluginRpcRefusal({ code: "invalid",
        message: `Предпросмотр нужен только декларациям, которые закрывают период (130, 303, 349, 100); Modelo ${input.model} загружается сразу.` });
      const shown = await refusing(() => preview(input));
      const token = tokenOf(input, shown);
      shownBy.set(token, shown);
      if (shownBy.size > 100) shownBy.delete(shownBy.keys().next().value!);
      return { ...shown, token };
    },
    "taxArchive.addDeclaration": async ({ declaration, confirmation }, context) => {
      owned(context);
      if (!preview || !closingModels.has(declaration.model)) return add(declaration, context);
      const now = await refusing(() => preview(declaration));
      if (tokenOf(declaration, now) !== confirmation) {
        const was = shownBy.get(confirmation);
        const [before, after] = was ? [lines(was), lines(now)] : [[], []];
        const gone = before.filter(line => !after.includes(line));
        const came = after.filter(line => !before.includes(line));
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: !was ? "Предпросмотр загрузки устарел: посмотрите его снова."
          : `Показанное в предпросмотре изменилось${gone.length ? `: было — ${gone.join("; ")}` : ""}${came.length ? `${gone.length ? "," : ":"} стало — ${came.join("; ")}` : ""}. `
            + "Посмотрите предпросмотр снова — декларация не загружена." });
      }
      shownBy.delete(confirmation);
      return add(declaration, context);
    },
    "taxArchive.get": ({ id }, context) => run(context, actor => archive.get(actor, id)),
    "taxArchive.list": (input, context) => run(context, actor => archive.list(actor, input)),
    "taxArchive.file": ({ id }, context) => run(context, actor => archive.file(actor, id)),
    "taxArchive.packagePayload": ({ id }, context) => run(context, actor => archive.packagePayload(actor, id)),
  }, { experimental_discoverable: false });
}
