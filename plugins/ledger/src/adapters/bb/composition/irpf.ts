// «IRPF» wired to «Налоги Испании» (the purchases and tax residence) and the stores «Кешфлоу» reads.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import type { CashflowSourceDeps } from "../cashflow/source.ts";
import { registerIrpf } from "../irpf/rpc.ts";
import { createIrpf } from "../irpf/service.ts";
import { openIrpfStore } from "../irpf/store.ts";
import { buildBooks } from "../../../core/books/build.ts";
import { readBookSources } from "../books/sources.ts";
import { openFamilyStore } from "../irpf/family.ts";
import { openClosedYears } from "../irpf/closed-years.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { SpainTax } from "../spain-tax/service.ts";
import { openSpainTaxStore } from "../spain-tax/store.ts";
import { openExpenseMarks } from "../expenses/marks.ts";
import { cbrEurRates } from "../russia-tax/cbr-eur.ts";
import { registerRussiaTax } from "../russia-tax/rpc.ts";
import { createRussiaTax, type RussiaTaxDeps } from "../russia-tax/service.ts";

export function openIrpfRpc(bb: BbPluginApi, deps: Omit<CashflowSourceDeps, "compensations"> & { spainTax: SpainTax;
  payroll: RussiaTaxDeps["payroll"] }, resolveActor: () => Actor) {
  const marks = openExpenseMarks(deps.db);
  const residence = openSpainTaxStore(deps.db).residence;
  // The global fetch is read at call time: tests replace it.
  const store = openIrpfStore(deps.db);
  const russia = createRussiaTax({ today: deps.today, residence, payroll: deps.payroll, eurRate: cbrEurRates(() => fetch),
    residenceJournal: () => store.journal("irpf.saveResidence") });
  registerRussiaTax(bb, russia, resolveActor);
  const irpf = createIrpf({ db: deps.db, store, today: deps.today, newId: () => crypto.randomUUID(),
    compensations: () => {
      const read = marks.reader();
      return key => read.view(key).compensation;
    },
    residence, spainTax: deps.spainTax, cashflow: { ...deps, compensations: () => [] },
    foreignWork: (actor, year) => russia.foreignWork(actor, year), family: openFamilyStore(deps.db), closedYears: openClosedYears(deps.db) });
  // Years closed before their inputs were kept: fixed now, with what the data says at this start (said in the release notes).
  registryTransaction(deps.db, () => irpf.fixClosedInputs());
  registerIrpf(bb, irpf, resolveActor);
  deps.spainTax.useTargetExtras(irpf.targetExtras);
  // K2b, stage 2: 303 of an open quarter reads the record books — the derivation that posts them, through the «IRPF» store
  // opened above (a read never opens it again).
  deps.spainTax.useVatBooks((context, today) => buildBooks(readBookSources(deps.db, store, context, today)).lines);
  return irpf;
}
