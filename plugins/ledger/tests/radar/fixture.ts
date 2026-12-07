// A radar profile on the fake host: a stubbed `threads.spawn` (no real agent), a stubbed push, the agents' tools
// called as their threads would. Synthetic norms only.
import type { TestContext } from "node:test";
import type { SubmittedFinding } from "../../src/core/radar/model.ts";
import { setup } from "../server/fixture.ts";
import { checkSpawn, listProjects, personalProjectId } from "../support/bb-projects.ts";

/** Where the radar's threads open: BB's personal project (the fake BB refuses a personal workspace anywhere else). */
export const projectId = personalProjectId;
export const boe = (id: string, quote = "Se eleva el importe a 600 euros por unidad.") => ({
  url: `https://www.boe.es/diario_boe/txt.php?id=${id}`, authority: "BOE", publicationId: id, publishedOn: "2026-12-10", quote });

export const lowValueLaw = (over: Partial<SubmittedFinding> = {}): SubmittedFinding => ({
  topic: "depreciation", title: "Порог escaso valor 600 € (синтетика)", summary: "Порог списания за единицу поднимается до 600 €.",
  sources: [boe("BOE-A-2026-90001")], effect: { scope: "period", from: "2027-01-01", until: null },
  impact: { rules: ["irpf.low-value"], text: "Средства до 600 € списываются сразу.", minor: "6000" },
  legal: { status: "in_force", since: "2026-12-11", provisional: false }, continues: null, ...over,
});
export const scaleLaw = (over: Partial<SubmittedFinding> = {}): SubmittedFinding => ({
  topic: "irpf", title: "Новая государственная шкала (синтетика)", summary: "Первая ступень 9 %.",
  sources: [boe("BOE-A-2026-90002", "El tipo del primer tramo será del 9 por ciento.")], effect: { scope: "date", from: "2027-02-01", until: null },
  impact: { rules: ["irpf.scale.state-2026"], text: "Cuota меньше на первой ступени.", minor: "2500" },
  legal: { status: "published", since: "2026-12-10", provisional: false }, continues: null, ...over,
});

/** `now: null` — the clock is already mocked (a second profile in the same test). */
export async function radarProfile(t: TestContext, now: string | null = "2026-12-15T10:00:00Z", apis: ("Date" | "setTimeout")[] = ["Date"]) {
  if (now) t.mock.timers.enable({ apis, now: new Date(now) });
  const { bb, harness, rpc, unlock } = await setup(t);
  let token = await unlock();
  const call = <T = any>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  /** After a long tick of the clock the owner's session has ended: enter again. */
  const relogin = async () => { token = await unlock(); };
  const spawned: { id: string; args: any }[] = [];
  const pushes: any[] = [];
  /** The radar's main chats (apart from the runs' threads), the messages sent into them, archived and gone threads. */
  const mains: { id: string; args: any }[] = [];
  const sent: { threadId: string; text: string; mentions: any[] }[] = [];
  const cleared: string[] = [];
  const archived = new Set<string>();
  /** Threads whose archiving BB refuses for now (a temporary error), and how many archive calls came. */
  const refuseArchive = new Set<string>();
  /** Threads whose archiving BB refuses for good (a definite answer, not a failure of the moment). */
  const forbidArchive = new Set<string>();
  /** Threads whose archiving fails with no code at all (an error BB does not explain). */
  const silentArchive = new Set<string>();
  const archiveCalls: string[] = [];
  const gone = new Set<string>();
  /** Threads BB does not answer about for now, and threads whose agent is working. */
  const flaky = new Set<string>();
  const working = new Set<string>();
  const opened: string[] = [];
  /** Threads hidden in BB's list; the visibility changes Ledger asked for; threads whose change BB refuses. */
  const hidden = new Set<string>();
  const updates: { threadId: string; visibility: string }[] = [];
  const refuseUpdate = new Set<string>();
  harness.inspection.sdk.stub("threads.update", ((args: any) => {
    if (refuseUpdate.has(args.threadId)) throw new Error("BB refused");
    updates.push({ threadId: args.threadId, visibility: args.visibility });
    if (args.visibility === "hidden") hidden.add(args.threadId);
    else hidden.delete(args.threadId);
    return { id: args.threadId };
  }) as never);
  const unpinned: string[] = [];
  harness.inspection.sdk.stub("threads.unpin", ((args: any) => { unpinned.push(args.threadId); return { id: args.threadId }; }) as never);
  harness.inspection.sdk.stub("threads.spawn", ((args: any) => {
    checkSpawn(args);
    if (args.pluginMetadata?.radar?.role === "main") {
      const id = `main-${mains.length + 1}`;
      mains.push({ id, args });
      return { id, projectId: args.projectId };
    }
    const id = `thread-${spawned.length + 1}`;
    spawned.push({ id, args });
    return { id, projectId: args.projectId };
  }) as never);
  harness.inspection.sdk.stub("threads.get", ((args: any) => {
    if (gone.has(args.threadId)) throw Object.assign(new Error("Thread not found"), { code: "not_found" });
    if (flaky.has(args.threadId)) throw new Error("BB is restarting");
    return { id: args.threadId, status: working.has(args.threadId) ? "active" : "idle", archivedAt: archived.has(args.threadId) ? 1 : null, deletedAt: null,
      visibility: hidden.has(args.threadId) ? "hidden" : "visible" };
  }) as never);
  harness.inspection.sdk.stub("threads.clearContext", ((args: any) => { cleared.push(args.threadId); return { ok: true }; }) as never);
  harness.inspection.sdk.stub("threads.send", ((args: any) => {
    sent.push({ threadId: args.threadId, text: args.input[0].text, mentions: args.input[0].mentions });
    return { ok: true, delivery: "sent", messageSequence: sent.length };
  }) as never);
  harness.inspection.sdk.stub("threads.archive", ((args: any) => {
    archiveCalls.push(args.threadId);
    if (refuseArchive.has(args.threadId)) throw Object.assign(new Error("temporarily unavailable"), { code: "unavailable" });
    if (forbidArchive.has(args.threadId)) throw Object.assign(new Error("archiving refused"), { code: "forbidden" });
    if (silentArchive.has(args.threadId)) throw new Error("archive failed");
    archived.add(args.threadId);
    return { ok: true };
  }) as never);
  harness.inspection.sdk.stub("threads.open", ((args: any) => { opened.push(args.threadId); return { ok: true }; }) as never);
  harness.inspection.sdk.stub("projects.list", listProjects as never);
  harness.inspection.sdk.stub("threads.stop", (() => ({ ok: true })) as never);
  harness.inspection.sdk.stub("plugins.callRpc", ((args: any) => {
    if (args.pluginId !== "push-notifications") throw new Error(`unexpected ${args.pluginId}`);
    pushes.push(args.input);
    return { ok: true, channels: ["web"] };
  }) as never);
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const tool = (name: string, input: unknown, threadId: string, project = projectId) =>
    harness.behavior.callAgentTool(name, input, { threadId, projectId: project });
  const requestOf = (thread: number) => spawned[thread].args.pluginMetadata.radar.requestId as string;
  async function configure(extra: object = {}) {
    const { settings } = await call("radar.runs");
    await call("radar.saveSettings", { ...settings, ...extra });
  }
  /** One whole run: the researcher submits, the verifier confirms everything it received. */
  async function fullRun(findings: SubmittedFinding[]) {
    const run = await call("radar.runNow");
    const researcher = spawned.length - 1;
    await tool("ledger_radar_findings", { requestId: requestOf(researcher), findings, final: true }, spawned[researcher].id);
    const verifier = spawned.length - 1;
    const proposals = (await call("radar.runs")).runs.find((row: any) => row.id === run.id).proposals.filter((row: any) => row.state === "proposed");
    await tool("ledger_radar_verdicts", { requestId: requestOf(verifier), final: true, verdicts: proposals.map((row: any) => ({ proposalId: row.id,
      verdict: "confirmed", note: "Открыл первоисточник.", sources: [{ url: findings.find(item => item.title === row.title)!.sources
        .find(source => !source.url.includes("/buscar/act.php"))!.url,
        opened: true, confirms: true, note: "Совпадает." }] })) }, spawned[verifier].id);
    return run.id as string;
  }
  /** A version from a finding as the owner makes it: the preview first, then saving with its confirmation. */
  async function saveRule(id: string, rule: object) {
    const { confirmation } = await call("radar.previewRule", { id, rule });
    return call("radar.saveRule", { id, rule, confirmation });
  }
  async function endRule(id: string, until: string) {
    const { confirmation } = await call("radar.previewEnd", { id, until });
    return call("radar.endRule", { id, until, confirmation });
  }
  /** Lets the main chat's summary, refreshed in the background, settle. */
  const settle = () => new Promise(resolve => setImmediate(resolve)).then(() => new Promise(resolve => setImmediate(resolve)));
  return { bb, harness, call, relogin, db, saveRule, endRule, spawned, pushes, tool, requestOf, configure, fullRun, mains, sent, cleared, archived, refuseArchive, forbidArchive, silentArchive, archiveCalls, gone,
    hidden, updates, refuseUpdate, unpinned,
    flaky, working, opened, settle };
}

/** Every row of the radar's tables, to see that a read wrote nothing. */
export const radarRows = (db: { prepare(sql: string): { all(): unknown[] } }) => JSON.stringify(
  ["ledger_radar_findings", "ledger_radar_proposals", "ledger_radar_runs", "ledger_radar_journal", "ledger_radar_settings"]
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()));
