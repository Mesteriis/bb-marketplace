// A contract-review profile on the fake host: stubbed `threads.spawn` (no real agent), a stubbed model list of BB, the
// agents' tools called as their threads would. Training contracts only (fixtures.ts).
import type { TestContext } from "node:test";
import { setup } from "../server/fixture.ts";
import { checkSpawn, listProjects, personalProjectId } from "../support/bb-projects.ts";

/** Where the review's threads open: BB's personal project (the fake BB refuses a personal workspace anywhere else). */
export const projectId = personalProjectId;

export async function reviewProfile(t: TestContext, options: { now?: string | null; models?: string[] } = {}) {
  if (options.now !== null) t.mock.timers.enable({ apis: ["Date"], now: new Date(options.now ?? "2026-12-06T10:00:00Z") });
  const { bb, harness, rpc, unlock, post } = await setup(t);
  let token = await unlock();
  /** After a long tick of the clock the owner's session has ended: enter again. */
  const relogin = async () => { token = await unlock(); };
  const call = <T = any>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const spawned: { id: string; args: any }[] = [];
  const stopped: string[] = [];
  /** The models BB offers; `null` — the provider fails to load them. */
  let models: string[] | null = options.models ?? ["claude-fable-5-2", "claude-opus-5-5"];
  let refuseSpawn = false;
  harness.inspection.sdk.stub("threads.spawn", ((args: any) => {
    if (refuseSpawn) throw new Error("BB refused");
    checkSpawn(args);
    const id = `thread-${spawned.length + 1}`;
    spawned.push({ id, args });
    return { id, projectId: args.projectId };
  }) as never);
  harness.inspection.sdk.stub("threads.stop", ((args: any) => { stopped.push(args.threadId); return { ok: true }; }) as never);
  harness.inspection.sdk.stub("projects.list", listProjects as never);
  harness.inspection.sdk.stub("providers.models", (() => models === null
    ? { modelLoadError: { code: "provider_unavailable", detail: null, providerId: "claude-code" }, models: [] }
    : { modelLoadError: null, models: models.map(model => ({ id: model, model, displayName: model, description: "", isDefault: false,
      defaultReasoningEffort: "medium", reasoningDiscovery: "known" })) }) as never);
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const tool = (name: string, input: unknown, threadId: string, project = projectId) =>
    harness.behavior.callAgentTool(name, input, { threadId, projectId: project });
  const requestOf = (thread: number) => spawned[thread].args.pluginMetadata.contractReview.requestId as string;

  /** A business, a client and a contract with its first version. */
  async function contract(id: string, extra: object = {}) {
    if (!(await call("registry.list", { kind: "business" })).items.length) {
      await call("registry.add", { kind: "business", id: "biz", name: "Учебное дело" });
    }
    await call("registry.add", { kind: "client", id: `${id}-client`, businessId: "biz", name: `Клиент ${id}`, legalName: `Учебный клиент ${id}`, taxKind: "non_eu_business" });
    await call("registry.add", { kind: "contract", id, clientId: `${id}-client`, reference: `Д-${id}`, ...extra });
    await call("registry.add", { kind: "contractVersion", id: `${id}-v1`, contractId: id, version: 1, startsOn: "2026-12-01", source: "Учебный договор" });
  }
  let files = 0;
  /** Attaches a signed file to a contract version (the trigger of an assessment). */
  async function attach(versionId: string, bytes: Uint8Array, name: string, contentType: string) {
    files += 1;
    return call("registry.add", { kind: "signedFile", id: `file-${files}`, versionId, name, contentType, signedOn: "2026-12-02",
      contentBase64: Buffer.from(bytes).toString("base64") });
  }
  /** The n-th agent thread (1-based) is opened and bound to its run: its tool calls are taken from now on. */
  const thread = (n: number) => until(() => spawned.length >= n && db.prepare(
    `SELECT 1 FROM ledger_contract_review_runs WHERE instr(body, ?) > 0`).get(`"threadId":"${spawned[n - 1].id}"`) !== undefined, `тред ${n}`);
  return { bb, harness, db, call, relogin, rpc, post, token: () => token, tool, spawned, stopped, requestOf, contract, attach, thread,
    setModels(value: string[] | null) { models = value; }, setRefuseSpawn(value: boolean) { refuseSpawn = value; } };
}

/** Waits until the queue's background steps (PDF reading in a child process, the thread start) have run. */
export async function until(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000) {
  const started = performance.now();
  while (!(await check())) {
    if (performance.now() - started > timeoutMs) throw new Error(`Не дождались: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/** The task as the model reads it: the JSON data line parsed (a line break in the contract is a real line break here). */
export function taskOf(prompt: string): { contractText: string; [key: string]: unknown } {
  return JSON.parse(prompt.trim().split("\n").at(-1)!);
}
/** Values and windows of 7 digits of identifiers found in a text (separators ignored). */
export function leaked(text: string, identifiers: readonly string[]) {
  const plain = text.replace(/[\s.\-/()\u00a0]/gu, "");
  return identifiers.filter(value => {
    const digits = value.replace(/\D/gu, "");
    const windows = digits.length < 7 ? [] : Array.from({ length: digits.length - 6 }, (_, index) => digits.slice(index, index + 7));
    return text.includes(value) || windows.some(window => plain.includes(window));
  });
}
