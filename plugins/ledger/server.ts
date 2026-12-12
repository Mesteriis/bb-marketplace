import { registerDocumentRoutes } from "./src/adapters/bb/documents/routes.ts";
import { reportingSchema } from "./src/adapters/bb/app-shell/reporting-contract.ts";
import { accountingContext } from "./src/adapters/bb/reconciliation/accounting.ts";
import { id } from "./src/core/registry/model.ts";
import { registerWorkspaceActivity } from "./src/adapters/bb/composition/workspace-activity.ts";
import { overviewOf } from "./src/adapters/bb/composition/workspace-overview.ts";
import { overviewInput, overviewSummary } from "./src/core/workspace/overview.ts";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { join } from "node:path";
import { z } from "zod";
import { registerLedgerAccess, type LedgerScope } from "./src/adapters/bb/access/index.ts";
import { restoredSnapshot } from "./src/adapters/bb/backup-host/target.ts";
import { afterRestore } from "./src/adapters/bb/backup/snapshot.ts";
import { registerBackupRoutes } from "./src/adapters/bb/backup-host/index.ts";
import { backupHost } from "./src/adapters/bb/backup/host.ts";
import { registerGithubBackups } from "./src/adapters/bb/github-backup/jobs.ts";
import { registerBank } from "./src/adapters/bb/composition/bank.ts";
import { registerPayroll } from "./src/adapters/bb/composition/payroll.ts";
import { createPayroll } from "./src/adapters/bb/payroll/service.ts";
import { createOwnerRpc } from "./src/adapters/bb/composition/owner-rpc.ts";
import { changeSignal } from "./src/adapters/bb/background/change-signal.ts";
import { timedSchedules } from "./src/adapters/bb/background/schedules.ts";
import { createWarmer, startWarm } from "./src/adapters/bb/background/warm.ts";
import { createMeasure } from "./src/adapters/bb/diagnostics/measure.ts";
import { diagnosticsRpcSchemas } from "./src/core/diagnostics/contract.ts";
import { registerVisits } from "./src/adapters/bb/visits/rpc.ts";
import { registerExpenseRoutes } from "./src/adapters/bb/expenses/routes.ts";
import { expensePlaceExists } from "./src/adapters/bb/expenses/place.ts";
import { createImporter, StaleImport } from "./src/adapters/bb/import.ts";
import { ImportError, importSource, mappingSchema } from "./src/adapters/bb/mactower-snapshot.ts";
import { createReconciliation } from "./src/adapters/bb/reconciliation/service.ts";
import { openAccountStore } from "./src/adapters/bb/accounts/store.ts";
import { createAccountImport } from "./src/adapters/bb/accounts/import.ts";
import { registerAccounts } from "./src/adapters/bb/accounts/rpc.ts";
import { confirmByLabels, openTransfers } from "./src/adapters/bb/accounts/transfers.ts";
import { maskStoredCards } from "./src/adapters/bb/accounts/mask-migration.ts";
import { openRadarStore } from "./src/adapters/bb/radar/store.ts";
import { openPersonal, registerPersonalRpc } from "./src/adapters/bb/composition/personal.ts";
import { openSubscriptions, registerSubscriptionsRpc } from "./src/adapters/bb/composition/subscriptions.ts";
import { registerCashflowRpc } from "./src/adapters/bb/composition/cashflow.ts";
import { registerBudgetRpc } from "./src/adapters/bb/composition/budget.ts";
import { openSpainTaxRpc } from "./src/adapters/bb/composition/spain-tax.ts";
import { openIrpfRpc } from "./src/adapters/bb/composition/irpf.ts";
import { openBooksRpc } from "./src/adapters/bb/composition/books.ts";
import { registerPeriods } from "./src/adapters/bb/periods/rpc.ts";
import { createPeriods } from "./src/adapters/bb/periods/service.ts";
import { useLedgerZone } from "./src/adapters/bb/periods/state-sources.ts";
import { followJournal, moveJournal } from "./src/adapters/bb/periods/journal.ts";
import { registryTransaction } from "./src/adapters/bb/registry/migration.ts";
import { openZenmoney, registerZenmoneyScreen } from "./src/adapters/bb/composition/zenmoney.ts";
import { zenmoneyBalanceFacts } from "./src/adapters/bb/zenmoney/balances.ts";
import { moneyAccounts, openAccountBalances } from "./src/adapters/bb/accounts/current.ts";
import { registerRegistryRoutes } from "./src/adapters/bb/registry/routes.ts";
import { registerTaxArchiveRoutes, type ArchivePrepare, type ArchivePreview } from "./src/adapters/bb/tax-archive/routes.ts";
import { asIfFiled, whileFiling } from "./src/adapters/bb/tax-archive/pending.ts";
import { recordReplacement } from "./src/adapters/bb/tax-archive/replacement.ts";
import type { ArchiveDeclaration } from "./src/core/cashflow/view.ts";
import { quarterCode } from "./src/adapters/bb/cashflow/source.ts";
import type { VatQuarterView } from "./src/core/spain-tax/contract.ts";
import { TaxArchiveError, validateDeclarationEnded, validateDeclarationPeriod } from "./src/core/tax-archive/model.ts";
import { dataVersion } from "./src/adapters/bb/data-version.ts";
import { agentToolSelection } from "./src/adapters/bb/composition/agent-tools.ts";
import { radarCalculations } from "./src/adapters/bb/radar/calculations.ts";
import { openRadar } from "./src/adapters/bb/composition/radar.ts";
import { openContractReview } from "./src/adapters/bb/composition/contract-review.ts";
import type { RegistryRecord } from "./src/core/registry/model.ts";
import { openFamilyStore } from "./src/adapters/bb/irpf/family.ts";
import { openSettlements } from "./src/adapters/bb/composition/settlements.ts";
import { clientBalances, type ClientBalance } from "./src/adapters/bb/settlements/receivables.ts";
import { settlementWarning } from "./src/adapters/bb/settlements/pending.ts";

import { ledgerConfig } from "./src/adapters/bb/composition/config.ts";
import { guardJira, ledgerTimeZone, resolveLedgerTarget } from "./src/adapters/bb/composition/time.ts";
import { financials, issuedBilling, registerQuarterExports } from "./src/adapters/bb/composition/financials.ts";
import { registerExpenseMarks } from "./src/adapters/bb/composition/expense-marks.ts";
import { openExpenseStore } from "./src/adapters/bb/expenses/store.ts";
import { openBillingStore } from "./src/adapters/bb/billing/store.ts";
import { registerBillingRoutes } from "./src/adapters/bb/billing/routes.ts";
import { createRegistryStore } from "./src/adapters/bb/registry/store.ts";
import { createQuarterExport } from "./src/adapters/bb/export/service.ts";
import { createTaxArchiveStore } from "./src/adapters/bb/tax-archive/store.ts";
import { registerTaxPlanningRoutes } from "./src/adapters/bb/tax-planning/routes.ts";
import { createTimeStore } from "./src/adapters/bb/time/store.ts";
import { registerTimeRpc } from "./src/adapters/bb/time/rpc.ts";
import { contractWork } from "./src/adapters/bb/time/work.ts";
import { calendarSnapshotSchedule, registerMeetingRpc } from "./src/adapters/bb/meetings/rpc.ts";
import { meetingsSource, MeetingsUnavailable } from "./src/adapters/bb/meetings/source.ts";
import { createJiraGateway } from "./src/adapters/bb/jira/gateway.ts";
import { vaultJiraKeys } from "./src/adapters/bb/jira/keys.ts";
import { registryJiraView } from "./src/adapters/bb/jira/registry-view.ts";
import { registerJiraConnections } from "./src/adapters/bb/jira/rpc.ts";
import { lastWorkingDate } from "./src/core/billing-fx/calendar.ts";
import { manualRateMessage, manualRequirement, selection as billingSelection } from "./src/core/billing/contracts.ts";
import { civilDay } from "./src/core/time/calendar.ts";
import { timeSchemas } from "./src/core/time/contract.ts";

export default function plugin(host: BbPluginApi) {
  // «Диагностика»: the owner's calls and the schedules' runs by name and time.
  const measure = createMeasure({ now: () => performance.now(), clock: () => new Date().toISOString(), warn: message => host.log.warn(message) });
  const bb = timedSchedules(host, measure);
  const sha256 = process.env.LEDGER_OWNER_VERIFIER_SHA256;
  const access = registerLedgerAccess(bb, sha256 === undefined ? undefined : {
    sha256, scopes: ["registry", "expenses", "time", "archive", "telegram", "git-backup"],
  }, process.env.LEDGER_TRUST_LOCAL_BB === "1");
  const owner = createOwnerRpc(bb, access, measure.run);
  // The plugin's one agent configuration: the Telegram result tool and the radar's tools for their own threads.
  const agentTools = agentToolSelection(bb);
  const actor = { id: "ledger-owner", role: "owner" as const };
  function resolveOwner(scope: LedgerScope) {
    return () => {
      access.requireScope(owner.token(), scope);
      return actor;
    };
  }
  const requireTime = resolveOwner("time");
  const requireExpenses = resolveOwner("expenses");
  const requireArchive = resolveOwner("archive");
  owner.scoped("archive").rpc.register(defineRpcContract(diagnosticsRpcSchemas), {
    "diagnostics.timings": () => {
      requireArchive();
      return { rows: measure.list() };
    },
  });
  const config = ledgerConfig();
  const storage = bb.storage.database();
  const db = {
    exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const directory = join(bb.server.experimental_dataDir, "plugins", "makosh-ledger", "mactower-import");
  const importer = createImporter(db, directory);
  // «Юридическая оценка договора» opens below: a signed file attached to a contract version queues its assessment.
  let registryAdded: ((record: RegistryRecord) => void) | undefined;
  // What follows the registry's writes and the statements' imports (bound once the accounts open below): never a read.
  let followRegistry: (() => void) | undefined;
  // The account of a settlement key a write has just replaced (bound once the accounts open below).
  let retireReplaced: ((accountId: string) => void) | undefined;
  // Ledger's zone follows the business card (bound below, once the registry is open).
  let followZone: (() => void) | undefined;
  // The payslips not parsed yet are parsed and kept by the registry's writes and at the start (bound once payroll opens).
  let rememberPayslips: (() => Promise<void>) | undefined;
  const { registry, available: registryAvailable, registryDb } =
    registerRegistryRoutes(owner.scoped("registry"), resolveOwner("registry"), { added: record => registryAdded?.(record),
      changed: () => { followZone?.(); followRegistry?.(); }, replaced: accountId => retireReplaced?.(accountId),
      payslipUploaded: async () => { await rememberPayslips?.(); } });
  const accounting = accountingContext(registryDb, registry, actor);
  // New statement operations pass the owner's labelling rules right after the import (bound once personal opens below).
  let labelNew: (() => void) | undefined;
  // Statement rows ZenMoney already brought are counted `same` and remembered as its twins.
  const zenmoney = openZenmoney(db);
  const bank = createReconciliation(db, { accounting, issuedArchive: config.archive },
    { stored: () => { followRegistry?.(); labelNew?.(); }, warn: message => bb.log.warn(message),
      twins: (account, incoming) => zenmoney.ledger.twins(account, incoming),
      recordTwins: (account, twins, incoming) => zenmoney.ledger.recordTwins(account, twins as ReturnType<typeof zenmoney.ledger.twins>, incoming) });
  const expenses = openExpenseStore(storage);
  const archive = createTaxArchiveStore(db);
  const billing = issuedBilling(openBillingStore(db), registry, actor, config, db);

  // The business card's zone (the fallback without one). Read again when the registry changes and after a restore (review
  // of K3d-3): `today` and the days below read it at the moment they count, never the zone of the start.
  let timeZone = ledgerTimeZone(registry, actor);
  // K3c-3: the day of a quarter's close in the period gate's texts — in this zone (the writers ask the gate without it).
  useLedgerZone(timeZone);
  followZone = () => {
    const zone = ledgerTimeZone(registry, actor);
    if (zone === timeZone) return;
    timeZone = zone;
    useLedgerZone(zone);
  };
  const resolveTarget = registryAvailable ? resolveLedgerTarget(registry, actor) : () => [];
  const jiraKeys = vaultJiraKeys(bb.sdk.plugins);
  const jiraRegistry = registryJiraView(registry, actor, registryAvailable);
  const jiraProjects = () => jiraRegistry.projects();
  const jira = createJiraGateway({
    // Tails of K3, move 2: the readers made at the start read the zone when they count (it follows a restore, a card's edit).
    registry: jiraRegistry, keys: jiraKeys, file: config.jira, timeZone: () => timeZone,
    warn: message => bb.log.warn(message),
  });
  const time = registerTimeRpc(owner.scoped("time", "time.calendar"), {
    timeZone: () => timeZone,
    resolve(query) {
      requireTime();
      return resolveTarget(query);
    },
    jira: guardJira(jira.time, requireTime),
  });
  const meetingSource = meetingsSource(bb.sdk.plugins);
  const meetingQueue = registerMeetingRpc(owner.scoped("time"), {
    timeZone: () => timeZone, source: meetingSource, authorize: requireTime,
    resolve(query) {
      requireTime();
      return resolveTarget(query);
    },
  });
  bb.background.schedule("meetings-calendar", calendarSnapshotSchedule, async () => {
    for (const problem of await meetingQueue.refresh()) bb.log.warn(problem);
  });
  registerJiraConnections(owner.scoped("registry"), owner.scoped("time"), {
    registry, keys: jiraKeys, gateway: jira, actor: resolveOwner("registry"),
  });
  const timeCatalog = z.object({
    meetings: z.array(z.object({ id: z.string(), title: z.string(), endedAt: z.number().nullable(), recordingStartedAt: z.number().nullable() })),
  });
  const timeStore = createTimeStore(db);
  owner.scoped("time").rpc.register(defineRpcContract({
    "workspace.time": {
      input: z.strictObject({ taskId: z.string().max(200).optional(), on: z.iso.date().optional(),
        startedAt: timeSchemas["time.manual"].input.shape.startedAt.optional() }), output: z.json(),
    },
  }), {
    async "workspace.time"({ taskId, on, startedAt }, context) {
      const day = on ?? civilDay(startedAt ? new Date(startedAt) : new Date(), timeZone);
      if (taskId) return { targets: resolveTarget({ day, taskId }).map(target => ({ target })) };
      // The catalog answers from known Jira state; the calendar read on the screen asks Jira itself.
      const calendar = timeSchemas["time.calendar"].output.parse(await jira.withoutNetwork(async () => owner.invoke(
        "time.calendar", { view: "month", anchor: day }, context.experimental_signal)));
      const targets = new Map<string, { target: NonNullable<typeof calendar.entries[number]["target"]> }>();
      for (const row of calendar.entries) {
        const choices = row.target ? [row.target] : row.jira
          ? resolveTarget({ day: row.day, jira: row.jira }) : [];
        for (const target of choices) targets.set(JSON.stringify(target), { target });
      }
      let meetingsProblem: string | null = null;
      const meetings = await Promise.resolve().then(() => bb.sdk.plugins.callRpc({
        pluginId: "meetings", method: "meetings.list", input: { filter: "past", limit: 50 }, outputSchema: timeCatalog,
      })).then(response => response.meetings.flatMap(({ id, title, endedAt, recordingStartedAt }) =>
        endedAt !== null && recordingStartedAt !== null ? [{ id, title, startedAt: new Date(recordingStartedAt).toISOString() }] : []),
      // The screen still opens without Meetings, and says why its meeting list is empty.
      error => {
        meetingsProblem = MeetingsUnavailable.explain(error);
        return [];
      });
      const { notices: jiraNotices, unusable: jiraUnavailable } = await jira.known(context.experimental_signal);
      requireTime();
      context.experimental_signal.throwIfAborted();
      const timer = timeStore.all().find(row => row.state === "running");
      return { meetings, meetingsProblem, targets: [...targets.values()], jiraUnavailable, jiraNotices,
        ...(timer ? { runningTimer: { id: timer.id, startedAt: timer.startedAt } } : {}) };
    },
  });
  function permittedSession(token: string) {
    try {
      access.requireScope(token, "archive");
      return true;
    } catch {
      return false;
    }
  }
  function permitted(scope: LedgerScope) {
    // The warming counts for the owner outside a session: in full, as the owner's own read does.
    if (owner.isOwnWork()) return true;
    try {
      access.requireScope(owner.token(), scope);
      return true;
    } catch (error) {
      if (error instanceof experimental_PluginRpcRefusal && error.code === "forbidden") return false;
      throw error;
    }
  }
  const workspace = registerWorkspaceActivity(owner, db, accounting, () => timeZone, permitted, meetingQueue);
  const settlements = openSettlements(owner.scoped("archive"), { db, accounting, resolveActor: requireArchive, warn: message => bb.log.warn(message) });
  const expenseMarks = registerExpenseMarks(owner.scoped("expenses"), db, expenses);
  registerBillingRoutes(owner.scoped("time", "billing.preview"), {
    archive: config.archive, resolveActor: requireTime, registry,
    billingCalendar: config.calendar,
    compensationSummary: (month, contractId) => permitted("expenses") ? expenseMarks.summary(month, contractId)
      : { compensationEurMinor: null, compensationNeedsConversion: false },
    async jiraGate(clientId, incomplete, signal) {
      const own = new Set(jiraProjects().flatMap(project => project.clientId === clientId && project.jiraInstance ? [project.jiraInstance] : []));
      if (incomplete && !incomplete.some(instance => own.has(instance))) return { complete: true };
      return { complete: false, reason: await jira.blocker(clientId, signal) };
    },
    beforeClose(month, settlement) {
      if (workspace.monthChecks(month, settlement.contractId, settlement).some(check => !check.completed)) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Завершите открытые проверки месяца." });
      }
    },
    async readCalendar(month, signal) {
      const input = { view: "month", anchor: `${month}-01` };
      return timeSchemas["time.calendar"].output.parse(await owner.invoke("time.calendar", input, signal));
    },
    afterAttach: settlements.post,
  });
  owner.scoped("time").rpc.register(defineRpcContract({
    "billing.manualRequirement": { input: billingSelection, output: manualRequirement },
  }), {
    async "billing.manualRequirement"(input, context) {
      try {
        await owner.invoke("billing.preview", input, context.experimental_signal);
        return { required: false, date: null };
      } catch (error) {
        if (!(error instanceof experimental_PluginRpcRefusal) || error.code !== "conflict"
            || error.message !== manualRateMessage) throw error;
        return { required: true, date: lastWorkingDate(input.month, config.calendar(input.month)) ?? null };
      }
    },
  });
  registerTaxPlanningRoutes(owner.scoped("archive"), {
    resolveActor: requireArchive, bank, accounting, financials: financials(config, billing),
    today: () => civilDay(new Date(), "Europe/Madrid"),
  });
  const quarterContractId = config.contractId;
  function quarterAccounting() {
    const selection = accounting.contract(quarterContractId);
    return selection && { ...selection, settlement: accounting.current(selection) };
  }

  registerQuarterExports(owner.scoped("archive"), actor, createQuarterExport(db, {
    expenses, taxArchive: archive, billing,
    reconciliation: { unmatched: account => {
      const current = quarterAccounting();
      return bank.unmatched(account, current?.settlement ? current : undefined);
    } },
  }, scope => {
    const current = quarterAccounting();
    if (scope.projectId !== config.billingProjectId || current?.taxpayerId !== scope.taxpayerId ||
      (current.settlement && (current.settlement.contour !== "autonomo" || current.settlement.currency !== "EUR"))) return false;
    const project = db.prepare("SELECT json_extract(body, '$.clientId') AS clientId FROM ledger_registry_records WHERE kind='project' AND id=?")
      .get(scope.projectId);
    if ((project && project.clientId !== current.clientId) || (!project && current.settlement)) return false;
    if (!("accounts" in scope) || !Array.isArray(scope.accounts)) return true;
    if (scope.accounts.length > 1) return false;
    return scope.accounts.every(account => {
      if (!current.settlement) {
        return accounting.legacy(account) && db.prepare(
          "SELECT DISTINCT currency FROM ledger_bank_operations WHERE account=? LIMIT 2",
        ).all(account).length <= 1;
      }
      return account === current.settlement.accountId && !db.prepare(
        `SELECT 1 FROM ledger_bank_operations b LEFT JOIN ledger_bank_payments p USING(account,id)
          WHERE b.account=? AND (b.currency<>? OR (p.archive IS NOT NULL AND p.archive<>?)) LIMIT 1`,
      ).get(account, current.settlement.currency, config.archive);
    });
  }));

  // The expenses scope grants the owner access to project expenses and the reserved general ledger.
  registerExpenseRoutes(owner.scoped("expenses"), () => requireExpenses().role === "owner", {
    beforeOriginalWrite: requireExpenses,
    locked: expenseMarks.locked,
    placeExists: projectId => expensePlaceExists(db, projectId),
    telegramSession: owner.token,
    authorizeTelegramThread: (scope, token) => access.allowsTelegramThread(token, scope),
    agentTools,
  });
  // «IRPF» opens below: a filed 130 or 100 closes its period and freezes the write-off decisions of its assets.
  let journalMoved: Promise<string | null> = Promise.resolve(null);
  let archiveAdded: ((record: { kind: string; model?: string }, actorId: string, prepared: unknown) => void) | undefined;
  let archiveSettled: ((record: { kind: string; model?: string }, actorId: string) => Promise<void>) | undefined;
  let archivePrepare: ArchivePrepare | undefined;
  let archivePreview: ArchivePreview | undefined;
  registerTaxArchiveRoutes(owner.scoped("archive"), requireArchive, (record, actor, prepared) => archiveAdded?.(record, actor?.id ?? "owner", prepared),
    async (record, actor) => archiveSettled?.(record, actor?.id ?? "owner"), input => archivePrepare?.(input) ?? Promise.resolve(null),
    input => archivePreview!(input));
  registerDocumentRoutes(owner.scoped("archive"), db, requireArchive);
  registerBank(owner.scoped("archive"), bank, requireArchive, settlements.post);
  const payroll = createPayroll({ db, registry, accounting, bank, today: () => civilDay(new Date(), timeZone) });
  registerPayroll(owner.scoped("archive"), payroll, requireArchive);
  rememberPayslips = () => payroll.rememberPayslips(actor).catch((error: unknown) =>
    bb.log.warn(error instanceof Error ? error.message : `Листки не разобраны: ${String(error)}`));
  // In the background: the start does not wait for the payslips of earlier versions.
  void rememberPayslips();
  // The owner's accounts: every settlement or statement key of earlier versions becomes an account on start.
  const accounts = openAccountStore(db);
  retireReplaced = accountId => {
    try {
      accounts.retire(accountId);
    } catch (error) {
      bb.log.warn(`Счёт прежнего ключа не убран в архив: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  followRegistry = () => {
    try {
      accounts.sync();
    } catch (error) {
      bb.log.warn(`Счета владельца не перенесены: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  try {
    for (const problem of accounts.sync()) bb.log.warn(problem);
    const masked = maskStoredCards(db, actor.id);
    if (masked) bb.log.info(`Номера карт скрыты в описаниях операций: ${masked}.`);
  } catch (error) {
    bb.log.warn(`Счета владельца не перенесены: ${error instanceof Error ? error.message : String(error)}`);
  }
  const transfers = openTransfers(db, () => zenmoney.ledger.transferPairs());
  // The one source of an account's balance (the owner's word of 11.12.2026): every screen and calculation takes it here.
  const accountBalances = openAccountBalances({ store: accounts, zenmoney: views => zenmoneyBalanceFacts(db, zenmoney.store, views) });
  const money = moneyAccounts(accounts, accountBalances);
  /** Who the accounts journal names for an account the ZenMoney sync made. */
  const zenmoneyAccountActor = { id: "zenmoney:auto", role: "owner" as const };
  registerAccounts(owner.scoped("archive"), {
    db, store: accounts, transfers, resolveActor: requireArchive,
    exchange: async () => {
      const sides = await exchangeSides();
      return key => sides.has(`${key.account}\u0000${key.id}`);
    },
    imports: createAccountImport({ store: accounts, bank, accounting }), stored: () => { followRegistry?.(); labelNew?.(); },
    balances: accountBalances,
  });
  let zenmoneyHints: ReturnType<typeof registerZenmoneyScreen>["personal"] | undefined;
  // Bound once the subscriptions open below: «Личные финансы» show each operation's subscription.
  let subscriptionIndex: ReturnType<typeof openSubscriptions>["index"] | undefined;
  let recentSubscriptionIndex: ReturnType<typeof openSubscriptions>["recentIndex"] | undefined;
  const personal = openPersonal(db, accounts, payroll, actor, {
    hints: () => zenmoneyHints?.hints() ?? new Map(), hidden: () => zenmoneyHints?.hidden() ?? new Set(),
  }, rows => subscriptionIndex?.(rows) ?? new Map(), () => recentSubscriptionIndex?.() ?? new Map());
  // Expected exchange credits close right after new operations are stored (small slice 18), bound once the budget opens.
  let settleExchanges: (() => void) | undefined;
  labelNew = () => { personal.labelNew(); settleExchanges?.(); };
  /**
   * Small slices 16.1–16.2: the operations «обмен» by the owner's labels, as «Личные финансы» count them. A sync asks it
   * after `labelNew` (the rules' labels, then the deals closed), so the confirmation sees the deals' spheres too.
   */
  async function exchangeSides(): Promise<ReadonlySet<string>> {
    return new Set((await personal.all()).filter(row => row.sphere === "exchange").map(row => `${row.account}\u0000${row.id}`));
  }
  registerPersonalRpc(owner.scoped("archive"), personal, requireArchive);
  const subscriptions = openSubscriptions(db, { personal, accounts, today: () => civilDay(new Date(), timeZone),
    waiting: () => zenmoneyHints?.waiting() ?? new Set() });
  subscriptionIndex = subscriptions.index;
  recentSubscriptionIndex = subscriptions.recentIndex;
  registerSubscriptionsRpc(owner.scoped("archive"), subscriptions, requireArchive);
  const spainTax = openSpainTaxRpc(owner.scoped("archive"), { db, today: () => civilDay(new Date(), timeZone), accounts: money, personal,
    schedule: (name, cron, run) => bb.background.schedule(name, cron, run),
    subscriptions, tax: config.tax, expenses, billing: openBillingStore(db) }, requireArchive);
  const irpf = openIrpfRpc(owner.scoped("archive"), { db, today: () => civilDay(new Date(), timeZone), get timeZone() { return timeZone; }, accounts: money, personal, subscriptions,
    tax: config.tax, spainTax, payroll, actor, schedule: (name, cron, run) => bb.background.schedule(name, cron, run) }, requireArchive);
  // «Книги» (K2a): the record books posted by the owner from the documents 303, 349 and the IRPF of the year count now,
  // reconciled with those calculations; the calculations do not read them yet.
  const books = openBooksRpc(owner.scoped("archive"), { db, today: () => civilDay(new Date(), timeZone), accounts: money, personal, subscriptions,
    tax: config.tax, spainTax, irpf, actor }, requireArchive);
  // «Периоды» (K3a): the one state of the periods from the freezes Ledger keeps, and its guard — reading only.
  const periods = createPeriods({ db, today: () => civilDay(new Date(), timeZone), actor, get timeZone() { return timeZone; },
    quarter: (year, quarter) => spainTax.quarter(year, quarter), deductions: year => irpf.deductions(year), annual: (who, year) => irpf.annual(who, year),
    quarterIncome: (year, quarter) => irpf.quarterIncome(year, quarter),
    // K3c-7 review: the owner's «Снять остатки закрытия года» (a year reopened by a build before) — preview and action.
    leftovers: { preview: (who, year) => irpf.previewReleaseLeftovers(who, year), release: (who, year, confirmation) => irpf.releaseLeftovers(who, year, confirmation) },
    pendingDocuments: () => books.pendingDocuments(), moved: () => journalMoved, incomeAfterFiling: year => irpf.incomeAfterFiling(year),
    // The work of a month: the time the month's calculation counts, by the calendar's own rule (K3b, the probe).
    work: () => contractWork(time.store, resolveTarget, timeZone) });
  registerPeriods(owner.scoped("archive"), periods, requireArchive);
  // «С прошлого визита»: kept in the host's key-value rows; the count of operations leaves the wallets' counts out.
  registerVisits(owner.scoped("archive"), { kv: bb.storage.kv, now: () => new Date(), resolveActor: requireArchive,
    operations: () => db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_bank_operations'").get()
      ? Number((db.prepare("SELECT COUNT(*) AS n FROM ledger_bank_operations WHERE id NOT LIKE 'count:%'").get() as { n: number | bigint }).n) : 0 });
  // «Фискальный радар»: agents find and verify changes of the law; a rule version only through the thresholds' preview.
  openRadar(bb, owner.scoped("archive"), { db, agentTools, resolveActor: requireArchive, thresholds: {
    previewRule: rule => irpf.previewRule(rule), saveRule: (who, rule, within) => irpf.saveRule(who, rule, within),
    previewEnd: (ids, until) => irpf.previewEnd(ids, until), endRules: (who, ids, until, within) => irpf.endRules(who, ids, until, within),
    versions: () => irpf.rules().rows.map(({ effectiveFrom: _from, ...rule }) => rule), closedThrough: () => irpf.rules().closedThrough },
    // R2: the opportunities read the family questionnaire, the previous and today's year of «IRPF», the IRPF and VAT
    // profiles and the monthly payments. A year Ledger does not count gives no figures, never a zero.
    family: openFamilyStore(db),
    calculations: radarCalculations({ db, today: () => civilDay(new Date(), timeZone), annual: year => irpf.annual(actor, year) }),
    payments: async () => (await subscriptions.full()).subscriptions.filter(row => row.period === "month" && row.currency === "EUR"
      && !row.hidden && row.state === "active").map(row => ({ id: row.id, title: row.title, expectedMinor: row.expectedMinor, currency: row.currency })),
  });
  // «Юридическая оценка договора»: the strongest model assesses a contract file, an independent reviewer checks it; nothing
  // is applied, nothing is sent to the counterparty.
  if (registryAvailable) {
    const review = openContractReview(bb, owner.scoped("registry"), { db, registry, actor, agentTools, authorize: resolveOwner("registry") });
    registryAdded = review.added;
  }
  // K3d-6a: a declaration and what it holds are one transaction. A step that fails leaves the archive without the
  // declaration; the owner reads which step (the raw text goes to the log).
  const archiveStep = <T>(model: string, name: string, run: () => T): T => {
    try {
      return run();
    } catch (error) {
      if (error instanceof TaxArchiveError) throw error;
      bb.log.warn(`Архив AEAT: шаг «${name}» не выполнен: ${error instanceof Error ? error.message : String(error)}`);
      throw new TaxArchiveError("conflict", `Декларация ${model} не сохранена в архив: шаг «${name}» не выполнен, ничего не записано. `
        + "Загрузите её снова; если отказ повторится, причина записана в журнал Ledger.");
    }
  };
  type ArchiveCount = { declaration: ArchiveDeclaration; filed130: Awaited<ReturnType<typeof irpf.prepareFiled>>;
    lists: Awaited<ReturnType<typeof spainTax.prepareProvisional>> };
  archivePrepare = async input => {
    if (input.kind !== "declaration" || !["130", "303", "349"].includes(input.model)) return null;
    const period = db.prepare("SELECT json_extract(body, '$.year') AS year, json_extract(body, '$.code') AS code FROM ledger_tax_archive WHERE id=? AND kind='period'")
      .get(input.periodId);
    // An unknown period: the archive refuses the record itself.
    if (!period) return null;
    await filedMigration;
    const version = dataVersion(db);
    const declaration = { id: input.id, model: input.model, year: Number(period.year), quarter: quarterCode(period.code) };
    const steps = async (): Promise<ArchiveCount> => ({
      declaration,
      filed130: input.model === "130" ? await archiveStepAsync(input.model, "строки поданной 130", () => irpf.prepareFiled()) : [],
      lists: input.model === "303" || input.model === "349"
        ? await archiveStepAsync(input.model, `предварительный список ${input.model}`, () => spainTax.prepareProvisional(input.id)) : [],
    });
    const prepared = await asIfFiled({ declaration, documentId: input.documentId }, steps);
    // Named: the freshness check of the archive's count (a test's substituted source finds it by its name).
    return { prepared, fresh: function archiveCountStands() { return dataVersion(db) === version; } };
  };
  // K3d-6b, decision 1: what the load of a declaration would fix, take off and find — counted as the load counts it.
  archivePreview = async input => {
    const period = db.prepare("SELECT json_extract(body, '$.year') AS year, json_extract(body, '$.code') AS code FROM ledger_tax_archive WHERE id=? AND kind='period'")
      .get(input.periodId);
    if (!period) throw new TaxArchiveError("not_found", "Налоговый период архива не найден.");
    const year = Number(period.year);
    const code = String(period.code);
    validateDeclarationPeriod(input.model, { year, code });
    validateDeclarationEnded(input.model, { year, code }, civilDay(new Date(), "Europe/Madrid"));
    const title = `Загрузить декларацию Modelo ${input.model} за ${code} ${year}`;
    const earlier = db.prepare(`SELECT 1 FROM ledger_tax_archive d JOIN ledger_tax_archive p ON p.id = d.period_id AND p.kind = 'period'
      WHERE d.kind = 'declaration' AND d.id <> ? AND json_extract(d.body, '$.model') = ? AND json_extract(p.body, '$.year') = ? AND json_extract(p.body, '$.code') = ?`)
      .get(input.id, input.model, year, code);
    if (earlier) return { title, fixed: [], superseded: null, findings: [`Декларация-замена: Modelo ${input.model} за ${code} ${year} уже в архиве. `
      + "Состав квартала остаётся по первой декларации — после загрузки сверьте состав с заменой"
      // AEAT, model 130: casilla 19 = 17 − 18; 303 and 349 replace otherwise — a question to the accountant (review of move 1, 2).
      + (input.model === "130" ? ". Результат замены — то, что она добавляет (casilla 19 = 17 − 18)." : " по поданной форме.")] };
    if (input.model === "100") return { title, fixed: [`${year} год закрывается моделью 100: входы года и оценка 100 фиксируются на день загрузки.`], superseded: null, findings: [] };
    const quarter = quarterCode(code);
    const counted = (await archivePrepare!(input))?.prepared as ArchiveCount | undefined;
    if (!quarter || !counted) return { title, fixed: [], superseded: null, findings: [] };
    const model = input.model as "130" | "303" | "349";
    const rows = counted.filed130.find(row => row.year === year && row.quarter === quarter);
    const list = counted.lists[0]?.value;
    const shown = await periods.declarationPreview(year, quarter, model, model === "130" ? { deductions: rows?.value ?? [], income: rows?.income ?? [] }
      : model === "303" ? { vat: list as VatQuarterView } : { form349: list as VatQuarterView["form349"] });
    return { title, ...shown };
  };
  const archiveStepAsync = async <T>(model: string, name: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      return archiveStep(model, name, () => { throw error; });
    }
  };
  archiveAdded = (record, actorId, prepared) => {
    if (record.kind !== "declaration") return;
    const model = record.model ?? "";
    // K3d-6b, decision 2: a second declaration of the model and period is a replacement — journalled, the first one's
    // composition stays.
    archiveStep(model, "запись декларации-замены", () => recordReplacement(db, (record as { id?: string }).id ?? "", actorId));
    // The earlier freezes the journal lacks enter it as the move first (the declaration itself is the owner's).
    archiveStep(model, "журнал периода", () => moveJournal(db, new Set([`archive:${(record as { id?: string }).id ?? ""}`])));
    // K3d-3: a 130's quarter is filed by its rows, written later in this transaction — the write-offs it freezes read the
    // closed date with it.
    const counted = prepared as ArchiveCount | null;
    if (model === "130" || model === "100") archiveStep(model, "заморозка списаний", () => counted
      ? whileFiling(counted.declaration, () => irpf.freezeClosedPeriods(actorId)) : irpf.freezeClosedPeriods(actorId));
    // K3b: the declaration (and the year it closes, the write-offs it freezes) enter the period journal in the archive's
    // own transaction.
    archiveStep(model, "журнал периода", () => followJournal(db, { actor: actorId, at: new Date().toISOString(), reason: null }));
    // K3d-6a: what it holds, counted before, in the same transaction — journalled by «ledger» as before.
    if (counted?.filed130.length) archiveStep(model, "строки поданной 130", () => irpf.commitFiled(counted.filed130, "declaration"));
    if (counted?.lists.length) archiveStep(model, `предварительный список ${model}`, () => spainTax.commitProvisional(counted.lists));
  };
  // After the archive's transaction, before the answer: a filed 130 or 303 keeps its quarter as counted now; a filed 100
  // keeps its year's estimate beside the inputs fixed in the transaction.
  // Quarters and years filed before this version: fixed with what the data says at this start, before any new filing.
  const filedMigration = (async () => {
    await irpf.freezeFiled("migration");
    // K3b: a 130 filed before the income snapshot gets it once, as Ledger counts the income at this start.
    await irpf.fixFiledIncome();
    // 303 and 349: a quarter is filed by the filing the owner records (review 3 of the K1 audit); quarters fixed before
    // keep their record. A declaration in the archive without either gets its provisional list (review 4).
    await spainTax.provisionalFilings("migration");
    // Years closed before: their estimate fixed from the inputs fixed at this start.
    await irpf.fixClosedViews(actor);
  })().catch(error => bb.log.warn(`Поданные кварталы не зафиксированы при запуске: ${error instanceof Error ? error.name : "ошибка"}.`));
  // K3b: the freezes kept before the period journal enter it once, dated by their own records — a named write of the start,
  // after the filed quarters are fixed (a second start finds nothing to add). «Периоды» waits for it; a refusal is logged
  // and said by its guard, never swallowed.
  journalMoved = filedMigration.then(() => {
    try {
      registryTransaction(db, () => followJournal(db, { actor: "ledger", at: new Date().toISOString(), reason: "migration" }));
      return null;
    } catch (error) {
      bb.log.warn(`Журнал периода не заполнен при запуске: ${error instanceof Error ? error.name : "ошибка"}.`);
      return "failed";
    }
  }).then(async moved => {
    // K3c-3: a quarter closed without filing before this version — its composition fixed once (`migration`); a refusal is
    // logged and said by the guard of «Периоды» (the quarter without its snapshot).
    try {
      await periods.fixCloseSnapshots();
    } catch (error) {
      bb.log.warn(`Состав закрытых кварталов не зафиксирован при запуске: ${error instanceof Error ? error.name : "ошибка"}.`);
    }
    return moved;
  });
  // K3c-3.1, K3d-R: a copy restored into this running profile gets what the start writes from the data, by the start's own
  // steps in its order — the closed years' inputs, the filed quarters and their income, the provisional lists, the closed
  // years' estimates, the journal's move, the closing snapshots — so its answers are those after a restart, before the
  // restore answers. Reads wait for it; a failed step fails the restore (said to the owner) and the next start finishes it.
  const fixAfterRestore = async () => {
    // Each step named for the owner: a failure says which one is left for the next start (the raw text goes to the log).
    const steps: [string, () => unknown][] = [
      // The start's steps outside the periods first, as at the start: card numbers of the copy's operations masked, the
      // radar's note of the threads an older copy names.
      ["пояс Ledger", () => followZone?.()],
      ["скрытие номеров карт в операциях", () => maskStoredCards(db, actor.id)],
      ["заметка радара о прежних тредах", () => openRadarStore(db).noteEarlierThreads()],
      ["входы закрытых лет IRPF", () => registryTransaction(db, () => irpf.fixClosedInputs())],
      ["строки поданных 130", () => irpf.freezeFiled("migration")],
      ["доход поданных 130", () => irpf.fixFiledIncome()],
      ["предварительные списки 303 и 349", () => spainTax.provisionalFilings("migration")],
      ["оценки закрытых лет", () => irpf.fixClosedViews(actor)],
      ["перенос журнала периодов", () => registryTransaction(db, () => followJournal(db, { actor: "ledger", at: new Date().toISOString(), reason: "migration" }))],
      ["состав закрытых кварталов", () => periods.fixCloseSnapshots()],
    ];
    const done = journalMoved.then(async moved => {
      for (const [name, step] of steps) {
        try {
          await step();
        } catch (error) {
          bb.log.warn(`Восстановление: шаг «${name}» не выполнен: ${error instanceof Error ? error.message : String(error)}`);
          throw new Error(`Копия восстановлена, но шаг «${name}» не выполнен — его доделает следующий запуск Ledger.`);
        }
      }
      return moved;
    });
    journalMoved = done.catch(() => "failed");
    await done;
  };
  // The restore comes through this plugin's handle or the host's database itself (the backup routes, a test's stand).
  afterRestore(db, fixAfterRestore);
  afterRestore(storage as unknown as typeof db, fixAfterRestore);
  archiveSettled = async (record, _actorId) => {
    await filedMigration;
    if (record.kind !== "declaration") return;
    // K3d-6a: a 130 and a 303 or 349 wrote what they hold in the archive's transaction; a 100 keeps its year's estimate.
    if (record.model !== "100") return;
    try {
      await irpf.fixClosedViews(actor);
    } catch (error) {
      // The declaration, the year's row and the frozen write-offs are in (its transaction); only the year's view is left —
      // the next reading of the year counts it (review of K3d-6a, 2).
      bb.log.warn(`Архив AEAT: расчёт года по декларации 100 не досчитан: ${error instanceof Error ? error.message : String(error)}`);
      const year = db.prepare("SELECT json_extract(per.body, '$.year') AS year FROM ledger_tax_archive d JOIN ledger_tax_archive per ON per.id = d.period_id WHERE d.id=?")
        .get((record as { id?: string }).id ?? "")?.year;
      throw new TaxArchiveError("conflict", `Декларация 100 сохранена, ${String(year)} год закрыт; расчёт года не досчитан — он будет досчитан при открытии годового расчёта IRPF. `
        + "Причина записана в журнал Ledger.");
    }
  };
  // What the shared counts take by the session's rights: the expenses a client owes. Their caches keep a count apart
  // for each answer, so a count made with fewer rights is never shown to a reader with more, nor the reverse.
  const expenseRights = () => permitted("expenses") ? "expenses" : "";
  const cashflow = registerCashflowRpc(owner.scoped("archive"), { db, today: () => civilDay(new Date(), timeZone), accounts: money, personal, subscriptions,
    tax: config.tax, due: clientId => permitted("expenses") ? expenseMarks.due(clientId) : { client: clientId, due: [] },
    rights: expenseRights,
    vatLine: input => spainTax.envelopeLine(input), targetExtras: input => irpf.targetExtras(input), vatQuarters: input => spainTax.openQuarters(input),
    annual: async (year, known) => (await irpf.annual(actor, year, known)).resultMinor,
    annualPayment: year => irpf.settings(year).annualPayment ?? null }, requireArchive);
  const budgetParts = registerBudgetRpc(owner.scoped("archive"), { db, today: () => civilDay(new Date(), timeZone), accounts: money, personal, subscriptions,
    tax: config.tax, vatLine: input => spainTax.envelopeLine(input), vatQuarters: input => spainTax.openQuarters(input), targetExtras: input => irpf.targetExtras(input),
    annual: async (year, known) => (await irpf.annual(actor, year, known)).resultMinor, cashflow, rights: expenseRights,
    payslips: () => payroll.payslipPayable(actor),
    transferSides: () => new Set(transfers.suggested().flatMap(pair => [`${pair.from.account}\u0000${pair.from.id}`, `${pair.to.account}\u0000${pair.to.id}`])),
    confirmedSides: () => new Set(transfers.decided().filter(pair => pair.state === "confirmed")
      .flatMap(pair => [`${pair.from.account}\u0000${pair.from.id}`, `${pair.to.account}\u0000${pair.to.id}`])) },
    requireArchive);
  settleExchanges = () => { budgetParts.exchangeDeals.settle(); };
  // P2: the read caches are warmed after the start, after background work that changed the data and when the day turns;
  // the open screen is told by a signal that carries the job's name and the time only.
  const warmer = createWarmer({ steps: [() => owner.asOwner(() => cashflow()), () => owner.asOwner(() => budgetParts.forecast.view())],
    pause: () => new Promise<void>(resolve => { setImmediate(resolve); }), warn: message => host.log.warn(message) });
  const warm = () => measure.run("фон: прогрев", warmer);
  const tellScreen = (source: string) => host.realtime.publish("ledger:data", { source, at: new Date().toISOString() });
  bb.follow(changeSignal({ version: () => dataVersion(db), warm, publish: tellScreen }));
  let warmedDay = civilDay(new Date(), timeZone);
  // Every hour, not at one midnight: the day is the registry's time zone's, the cron the server's.
  bb.background.schedule("day-rollover", "1 * * * *", async () => {
    const day = civilDay(new Date(), timeZone);
    if (day === warmedDay) return;
    warmedDay = day;
    await warm();
    tellScreen("day-rollover");
  });
  // After the start, never in its way; a service, so BB takes the delay away with the plugin when it is unloaded.
  bb.background.service("warm-start", startWarm({ delayMs: 5_000, warm }));
  zenmoneyHints = registerZenmoneyScreen(owner.scoped("archive"), {
    db, opened: zenmoney, accounts: () => accounts.views(), stored: () => { followRegistry?.(); labelNew?.(); }, resolveActor: requireArchive,
    session: () => owner.token(), sessionAlive: token => permittedSession(token), confirmTransfers: async () => {
      // Small slice 16.1: the effective sphere of every operation, as «Личные финансы» count it (the owner's labels, the
      // rules, later the exchange deals): a side that is «обмен» keeps its pair for the owner.
      return confirmByLabels(transfers, exchangeSides);
    },
    // The owner's word of 11.12.2026: ZenMoney accounts bound nowhere become Ledger accounts at the sync.
    autoAccounts: {
      create: input => accounts.createFromZenmoney(zenmoneyAccountActor, input),
      addCurrency: (account, currency) => { accounts.addCurrency(zenmoneyAccountActor, account, currency); },
    },
  }).personal;
  const backup = backupHost(bb, db);
  registerBackupRoutes({ owner, access, actor, ...backup });
  const backupDirectory = join(bb.server.experimental_dataDir, "plugins", bb.pluginId);
  registerGithubBackups(bb, owner.scoped("git-backup"), {
    enabled: process.env.LEDGER_GITHUB_BACKUP === "1",
    workDir: join(backupDirectory, "github-backup"),
  });
  owner.scoped("git-backup").rpc.register(defineRpcContract({
    "backup.restoredProfile": {
      input: z.strictObject({}), output: z.object({ targetId: z.uuidv4() }).nullable(),
    },
    "backup.readRestored": {
      input: z.strictObject({ targetId: z.uuidv4(), after: z.int().nonnegative().optional() }),
      output: z.json(),
    },
  }), {
    async "backup.restoredProfile"(_, context) {
      const profile = await backup.targets.selected();
      access.requireScope(owner.token(), "git-backup");
      context.experimental_signal.throwIfAborted();
      return profile && z.uuidv4().safeParse(restoredSnapshot(profile.db, profile.id)).success ? { targetId: profile.id } : null;
    },
    async "backup.readRestored"({ targetId, after }, context) {
      const profile = await backup.targets.find(targetId);
      access.requireScope(owner.token(), "git-backup");
      context.experimental_signal.throwIfAborted();
      if (!profile || !z.uuidv4().safeParse(restoredSnapshot(profile.db, targetId)).success) {
        throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Восстановленный профиль Ledger не найден." });
      }
      return { label: profile.label, ...createRegistryStore(profile.db).list(actor, "client", { after, limit: 50 }) };
    },
  });

  owner.scoped("registry").rpc.register(defineRpcContract({
    "workspace.registry": { input: z.strictObject({}), output: z.json() },
  }), {
    "workspace.registry"() {
      // K1: what each client owes by the settlements register, and the warning while it waits for a correction.
      const receivablesOfRegistry = (): { receivables: ClientBalance[]; receivablesWarning?: string } => {
        const warning = settlementWarning(db);
        return { receivables: clientBalances(db), ...warning ? { receivablesWarning: warning } : {} };
      };
      const records = (kind: "business" | "client" | "contract" | "project") => {
        let after: number | undefined;
        const items = [];
        do {
          const page = registry.list(actor, kind, { after, limit: 100 });
          items.push(...page.items);
          after = page.next ?? undefined;
        } while (after !== undefined);
        return items;
      };
      return { timeZone, businesses: records("business"), clients: records("client"), contracts: records("contract"), projects: records("project"),
        archive: config.archive,
        // K1: what each client owes by the settlements register; only with the archive right.
        ...permitted("archive") ? receivablesOfRegistry() : {} };
    },
  });
  owner.scoped("archive").rpc.register(defineRpcContract({
    "workspace.reporting": {
      input: z.union([z.strictObject({}), z.strictObject({ clientId: id, contractId: id })]), output: reportingSchema,
    },
  }), {
    "workspace.reporting"(input) {
      const selection = input.clientId === undefined ? undefined
        : { clientId: input.clientId, contractId: input.contractId };
      const owner = selection && accounting.contract(selection.contractId);
      if (selection && owner?.clientId !== selection.clientId) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Договор не относится к выбранному клиенту." });
      }
      const current = selection && accounting.current(selection);
      const taxpayer = selection ? (current?.contour === "autonomo" && owner ? owner.taxpayerId : null) : undefined;
      const invoiceArchive = selection ? accounting.invoiceArchive(selection) : null;
      const { invoices, conflicts } = bank.invoiceCatalog(selection);
      const legacyAccounts = () => db.prepare("SELECT DISTINCT account FROM ledger_bank_operations ORDER BY account").all()
        .map(row => String(row.account)).filter(accounting.legacy).slice(0, 100);
      const periods = [];
      let after: number | undefined;
      do {
        const page = archive.list(actor, { kind: "period", after, limit: 100 });
        periods.push(...page.items.filter(row => row.kind === "period" && (taxpayer === undefined
          ? accounting.taxSelection(row.taxpayerId) === null
          : row.taxpayerId === taxpayer && Boolean(accounting.taxSelection(row.taxpayerId, selection?.clientId)))));
        after = page.next ?? undefined;
      } while (after !== undefined);
      return {
        periods,
        accounts: selection ? (current ? [current.accountId] : []) : legacyAccounts(),
        invoices: invoices.slice(0, 100),
        invoiceConflicts: conflicts.slice(0, 100),
        taxDates: config.tax.filter(row => taxpayer === undefined ? accounting.taxSelection(row.taxpayerId) === null
          : row.taxpayerId === taxpayer && Boolean(accounting.taxSelection(row.taxpayerId, selection?.clientId)))
          .map(row => ({ taxpayerId: row.taxpayerId, on: row.through })),
        settlement: current ?? null,
        insights: current ? workspace.confirmedInsights(current, invoiceArchive, config.archive) : [],
      };
    },
  });

  // The owner's overview: one read of what the plugin already keeps for a contract's month. It needs the registry to
  // know the contract; each part needs its own right (archive for money and the bank, time for the close and meetings).
  owner.scoped("registry").rpc.register(defineRpcContract({
    "workspace.overview": { input: overviewInput, output: overviewSummary },
  }), {
    async "workspace.overview"(input) {
      const permitted = (scope: LedgerScope) => {
        try {
          access.requireScope(owner.token(), scope);
          return true;
        } catch (error) {
          if (error instanceof experimental_PluginRpcRefusal && error.code === "forbidden") return false;
          throw error;
        }
      };
      // An employment contract's receipts come from its payroll reconciliation, read before the overview's own parts.
      const salary = permitted("archive") ? await payroll.overview(input, actor, input.month).catch((error: unknown) =>
        error instanceof Error ? error : new Error(String(error))) : null;
      const payrollRead = () => {
        if (salary instanceof Error) throw salary;
        return salary;
      };
      return overviewOf({
        db, timeZone, permitted, compensationDue: clientId => expenseMarks.due(clientId),
        receivable: binding => clientBalances(db, binding).map(({ currency, minor, advanceMinor }) => ({ currency, minor, advanceMinor })),
        receivableWarning: () => settlementWarning(db),
        settlement(clientId, contractId) {
          const owned = accounting.contract(contractId);
          return owned?.clientId === clientId ? accounting.current({ clientId, contractId }) ?? null : null;
        },
        received(binding) {
          if (binding.contour === "employment") return payrollRead()?.received ?? new Map();
          const selection = { clientId: binding.clientId, contractId: binding.contractId };
          const [insight] = workspace.confirmedInsights(binding, accounting.invoiceArchive(selection), config.archive);
          return new Map((insight?.periods ?? []).map(row => [row.id, BigInt(row.receivedMinor ?? "0")]));
        },
        unmatched: (account, binding) => binding.contour === "employment" ? []
          : bank.unmatched(account, { clientId: binding.clientId, contractId: binding.contractId }),
        payroll: () => payrollRead()?.pending,
        monthChecks: workspace.monthChecks,
        unsettledMeetings: meetingQueue.unsettled,
      }, input);
    },
  });

  const telegram = defineRpcContract({
    "telegram.bindThread": {
      input: z.strictObject({ projectId: z.string().min(1).max(256), threadId: z.string().min(1).max(256) }),
      output: z.boolean(),
    },
  });
  owner.scoped("telegram").rpc.register(telegram, {
    async "telegram.bindThread"(scope, context) {
      const thread = await bb.sdk.threads.get({ threadId: scope.threadId });
      context.experimental_signal.throwIfAborted();
      if (thread?.projectId !== scope.projectId) {
        throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Тред не относится к выбранному проекту." });
      }
      access.allowTelegramThread(owner.token(), scope);
      return true;
    },
  });

  function importAction<T>(run: () => T) {
    try {
      return run();
    } catch (error) {
      throw new experimental_PluginRpcRefusal({ code: error instanceof StaleImport ? "conflict" : "invalid", message: error instanceof ImportError
        ? error.message : "Операция импорта не выполнена." });
    }
  }

  const mappingInput = z.strictObject({ mapping: mappingSchema.optional() });
  owner.scoped("archive").rpc.register(defineRpcContract({
    "import.source": { input: z.strictObject({}), output: z.json() },
    "import.preview": { input: mappingInput, output: z.json() },
    "import.apply": { input: mappingInput.extend({ confirmation: z.hash("sha256") }), output: z.json() },
    "import.journal": { input: z.strictObject({}), output: z.json() },
  }), {
    "import.source": () => importAction(() => importSource(directory, config.archive)),
    "import.preview": ({ mapping }) => importAction(() => importer.preview(mapping)),
    "import.apply": ({ confirmation, mapping }) => importAction(() => {
      const applied = importer.apply(confirmation, mapping);
      settlements.post();
      return applied;
    }),
    "import.journal": () => importAction(importer.journal),
  });
}
