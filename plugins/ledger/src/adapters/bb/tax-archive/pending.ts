// K3d-6a: a declaration about to enter the AEAT archive, seen by the reads that count what it holds before its transaction
// (the provisional list of 303/349, the filed 130's rows): `archiveDeclarations` lists it last, `dataVersion` names it, so
// no read cache mixes a count with it and one without it. Only inside `asIfFiled`; nothing is written by it.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ArchiveDeclaration } from "../../../core/cashflow/view.ts";

type Coming = { declaration: ArchiveDeclaration; documentId: string };
const pending = new AsyncLocalStorage<Coming>();

/** Runs `count` as if `declaration` (with its archive document) were in the archive. */
export const asIfFiled = <T>(coming: Coming, count: () => Promise<T>) => pending.run(coming, count);

/**
 * K3d-3: runs `write` inside the declaration's own transaction as if what it holds were written already — the write-offs
 * it freezes read the closed date with its quarter, though its rows come later in the same transaction.
 */
export const whileFiling = <T>(declaration: ArchiveDeclaration, write: () => T) => pending.run({ declaration, documentId: "" }, write);

/** The declaration counted as filed in this async context, if any. */
export const pendingDeclaration = () => pending.getStore()?.declaration ?? null;

/** The archive document of the declaration counted as filed, when it is `declarationId`. */
export const pendingDocument = (declarationId: string) => {
  const coming = pending.getStore();
  return coming?.declaration.id === declarationId ? coming.documentId : null;
};
