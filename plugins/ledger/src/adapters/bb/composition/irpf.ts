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
import { cbrEurRefresher, cbrEurSchedule, readCbrEurRate } from "../russia-tax/cbr-eur.ts";
import { openCbrEurStore } from "../russia-tax/cbr-store.ts";
import { cbrHistoryRefresher, cbrHistoryView, cbrLatestRate, dataHasRub, readCbrDynamic } from "../russia-tax/cbr-history.ts";
import { registerRussiaTax } from "../russia-tax/rpc.ts";
import { createRussiaTax, type RussiaTaxDeps } from "../russia-tax/service.ts";

export function openIrpfRpc(bb: BbPluginApi, deps: Omit<CashflowSourceDeps, "compensations"> & { spainTax: SpainTax;
  payroll: RussiaTaxDeps["payroll"]; actor: Actor; schedule(name: string, cron: string, run: () => Promise<void>): void; timeZone?: string }, resolveActor: () => Actor) {
  const marks = openExpenseMarks(deps.db);
  const residence = openSpainTaxStore(deps.db).residence;
  // The global fetch is read at call time: tests replace it.
  const store = openIrpfStore(deps.db);
  // Small slice 10: model 100 reads the Bank of Russia's rates Ledger has stored; a read never asks the bank nor writes.
  const rates = openCbrEurStore(deps.db);
  const russia = createRussiaTax({ today: deps.today, residence, payroll: deps.payroll, eurRate: async date => rates.rate(date),
    residenceJournal: () => store.journal("irpf.saveResidence") });
  // The step that fills them: the payslips' days of this year and the two before that the store lacks. The global fetch is
  // read at call time: tests replace it.
  const refresher = cbrEurRefresher({ store: rates, read: date => readCbrEurRate(() => fetch, date), today: deps.today, now: () => new Date(),
    pause: ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()), newId: () => crypto.randomUUID(),
    days: () => {
      const year = Number(deps.today().slice(0, 4));
      return russia.rateDays(deps.actor, [year - 2, year - 1, year]);
    } });
  const status = () => {
    const { stored, last } = rates.status();
    return { stored, last: last && { startedAt: last.startedAt, finishedAt: last.finishedAt, received: last.received, left: last.left, error: last.error } };
  };
  // Rates history slice: the bank's official euro rate for five years, once a day; the days it covers need no XML_daily.
  const history = cbrHistoryRefresher({ db: deps.db, needed: async () => dataHasRub(deps.db), read: url => readCbrDynamic(() => fetch, url), today: deps.today, now: () => new Date(),
    pause: ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()), newId: () => crypto.randomUUID(), transaction: run => registryTransaction(deps.db, run) });
  registerRussiaTax(bb, russia, resolveActor, { status, refresh: () => refresher.run() },
    { status: () => cbrHistoryView(deps.db, deps.today()), refresh: () => history.run("button"),
      latest: () => ({ today: deps.today(), rate: cbrLatestRate(deps.db, deps.today()) }) });
  deps.schedule("cbr-eur-rates", cbrEurSchedule, async () => {
    const loaded = await history.run();
    const run = await refresher.run();
    if (loaded?.error) throw new Error(`Курсы ЦБ: ${loaded.error}`);
    if (run.error) throw new Error(`Курсы ЦБ: ${run.error}`);
  });
  // The first run after the install (and after every start) fills the history, then the days it does not cover, by itself,
  // never in the way of the start.
  void history.run().catch(() => null).then(() => refresher.run()).catch(() => undefined);
  const irpf = createIrpf({ db: deps.db, store, today: deps.today, newId: () => crypto.randomUUID(), get timeZone() { return deps.timeZone; },
    compensations: () => {
      const read = marks.reader();
      return key => read.view(key).compensation;
    },
    residence, spainTax: deps.spainTax, cashflow: { ...deps, compensations: () => [] },
    foreignWork: (actor, year) => russia.foreignWork(actor, year), family: openFamilyStore(deps.db), closedYears: openClosedYears(deps.db),
    log: text => bb.log.warn(text) });
  // Years closed before their inputs were kept: fixed now, with what the data says at this start (said in the release notes).
  registryTransaction(deps.db, () => irpf.fixClosedInputs());
  registerIrpf(bb, irpf, resolveActor);
  deps.spainTax.useTargetExtras(irpf.targetExtras);
  // K2b, stage 2: 303 of an open quarter reads the record books — the derivation that posts them, through the «IRPF» store
  // opened above (a read never opens it again).
  deps.spainTax.useVatBooks((context, today) => buildBooks(readBookSources(deps.db, store, context, today)).lines);
  return irpf;
}
