import { UNREADABLE_MANIFEST } from "./copy-manifest.ts";
import { buildDigest } from "./digest.ts";
import { newAgentPrompt, oldAgentPrompt } from "./prompts.ts";
import type { ThreadInfo, TransferPorts, TransferState, TransferStep } from "./transfer-ports.ts";
import type { Diagnosis } from "./types.ts";

export const OLD_AGENT_TIMEOUT_MS = 300_000;
export const COPY_TIMEOUT_MS = 1_800_000;
/** After `stop`, the old thread gets this long to settle before the new thread is spawned. */
export const STOP_SETTLE_TIMEOUT_MS = 30_000;

const BUSY_ERROR = "Тред выполняет ход. Остановите его и повторите.";
const NOT_STARTED = "Перенос не начат";
const NOT_STOPPED = "Старый тред не остановился. Дождитесь остановки и повторите перенос.";
const NO_NEW_THREAD = "Нет нового треда для перепривязки";
const NEW_THREAD_FAILED = "Новый тред завершился сбоем";
const TERMINAL: readonly TransferStep[] = ["archived", "moved", "failed"];

function join(root: string, name: string): string {
  return `${root.replace(/\/+$/, "")}/${name}`;
}

async function save(ports: TransferPorts, state: TransferState): Promise<TransferState> {
  await ports.store.save(state);
  return state;
}

// A port exception ends in `failed`; the saved state keeps its other fields
// (newThreadId in particular), because every change is saved before the next action.
async function guarded(
  fallback: TransferState,
  ports: TransferPorts,
  run: () => Promise<TransferState>,
): Promise<TransferState> {
  try {
    return await run();
  } catch (error) {
    const latest = (await ports.store.load(fallback.threadId)) ?? fallback;
    const message = error instanceof Error ? error.message : String(error);
    return save(ports, { ...latest, step: "failed", error: message });
  }
}

function routeFor(diagnosis: Diagnosis): TransferState["route"] {
  const critical = diagnosis.signs.some(
    (sign) => (sign.id === "heavy-history" || sign.id === "stream-drops") && sign.severity === "critical",
  );
  return critical ? "new-agent" : "old-agent";
}

// Waits for the old agent; `send` is false on a resume, so the prompt is never sent twice.
// The handoff counts only after a turn that ended idle: a file left by earlier work or cut off
// by `stop` is never handed to the new agent.
async function askOld(state: TransferState, info: ThreadInfo, ports: TransferPorts, send: boolean): Promise<TransferState> {
  const { threads, files } = ports;
  if (send && state.handoffPath !== null) {
    await threads.sendPrompt(state.threadId, oldAgentPrompt({ handoffPath: state.handoffPath }));
  }
  const outcome = await threads.waitIdle(state.threadId, OLD_AGENT_TIMEOUT_MS);
  if (outcome === "timeout") {
    await threads.stop(state.threadId);
    // Spawning next to a still running old agent would let two agents work on one environment.
    if ((await threads.waitIdle(state.threadId, STOP_SETTLE_TIMEOUT_MS)) === "timeout") {
      return save(ports, { ...state, step: "failed", error: NOT_STOPPED });
    }
  }
  const written =
    outcome === "idle" && state.handoffPath !== null && (await files.exists(info.hostId, state.handoffPath));
  return save(ports, {
    ...state,
    step: "spawning",
    route: written ? "old-agent" : "new-agent",
    handoffPath: written ? state.handoffPath : null,
  });
}

async function spawnNew(state: TransferState, info: ThreadInfo, ports: TransferPorts): Promise<TransferState> {
  const { threads, files } = ports;
  const oldRoot = info.storageRoot.replace(/\/+$/, "");
  let digestPath: string | null = null;
  if (state.handoffPath === null) {
    digestPath = join(oldRoot, "thread-health/digest.md");
    const entries = await threads.digestEntries(state.threadId);
    await files.writeText(info.hostId, digestPath, buildDigest(entries, { fieldLimit: 4000, maxEntries: 400 }));
  }
  const spawned = await threads.spawn({
    projectId: info.projectId,
    environmentId: info.environmentId,
    providerId: info.providerId,
    model: info.model,
    title: `${info.title} (продолжение)`,
    prompt: newAgentPrompt({
      handoffPath: state.handoffPath,
      digestPath,
      oldStorageRoot: oldRoot,
      oldThreadTitle: info.title,
    }),
    parentThreadId: info.parentThreadId,
    sectionId: info.sectionId,
  });
  return save(ports, {
    ...state,
    step: "waiting-copy",
    digestPath,
    newThreadId: spawned.threadId,
    copyDeadlineAt: ports.now() + COPY_TIMEOUT_MS,
  });
}

// asking-old and spawning run back to back until the state reaches waiting-copy.
async function runToWaiting(state: TransferState, info: ThreadInfo, ports: TransferPorts, send: boolean): Promise<TransferState> {
  let current = state;
  if (current.step === "asking-old") current = await askOld(current, info, ports, send);
  if (current.step === "spawning") current = await spawnNew(current, info, ports);
  return current;
}

function moved(ports: TransferPorts, state: TransferState, blockedBy: string[]): Promise<TransferState> {
  return save(ports, { ...state, step: "moved", blockedBy });
}

async function archiveOld(state: TransferState, ports: TransferPorts): Promise<TransferState> {
  const { threads } = ports;
  const { newThreadId } = state;
  if (newThreadId === null) throw new Error(NO_NEW_THREAD);
  for (const child of await threads.children(state.threadId)) {
    if (child !== newThreadId) await threads.reparent(child, newThreadId);
  }
  await threads.archive(state.threadId);
  return save(ports, { ...state, step: "archived", blockedBy: [] });
}

async function cascadeReason(threadId: string, ports: TransferPorts): Promise<string | null> {
  const others = (await ports.threads.archiveCascade(threadId)).filter((id) => id !== threadId);
  return others.length > 0 ? `Архивация заберёт другие треды: ${others.length}` : null;
}

async function checkCopy(
  state: TransferState,
  newInfo: ThreadInfo,
  oldInfo: ThreadInfo,
  ports: TransferPorts,
  expired: boolean,
): Promise<TransferState> {
  const { threads, files } = ports;
  const manifest = join(newInfo.storageRoot, "handoff-copied.json");
  const verification = await files.verifyCopies(
    newInfo.hostId,
    manifest,
    oldInfo.storageRoot.replace(/\/+$/, ""),
    newInfo.storageRoot.replace(/\/+$/, ""),
  );
  // A manifest that cannot be read yet may be mid-write: wait for it until the deadline.
  const unreadable = verification.problems.length === 1 && verification.problems[0] === UNREADABLE_MANIFEST;
  if (unreadable && !expired) return state;
  const blockedBy = [
    ...(verification.ok || verification.problems.length > 0 ? verification.problems : ["Сверка копирования не прошла"]),
    ...verification.skipped.map((item) => `Не скопировано: ${item.path} (${Math.floor(item.bytes / 1_000_000)} МБ)`),
  ];
  if (newInfo.failed) blockedBy.push(NEW_THREAD_FAILED);
  if (!(await threads.environmentThreads(oldInfo.environmentId)).includes(newInfo.id)) {
    blockedBy.push("Окружение не занято новым тредом");
  }
  const cascade = await cascadeReason(state.threadId, ports);
  if (cascade !== null) blockedBy.push(cascade);
  if (!ports.autoArchive) blockedBy.push("Автоархивация выключена");
  return blockedBy.length === 0 ? archiveOld(state, ports) : moved(ports, state, blockedBy);
}

async function waitCopy(state: TransferState, oldInfo: ThreadInfo, ports: TransferPorts): Promise<TransferState> {
  if (state.newThreadId === null) throw new Error("У состояния переноса нет нового треда");
  const newInfo = await ports.threads.get(state.newThreadId);
  const expired = ports.now() > (state.copyDeadlineAt ?? 0);
  const manifest = join(newInfo.storageRoot, "handoff-copied.json");
  if (!(await ports.files.exists(newInfo.hostId, manifest))) {
    // A failed status before the deadline may be a provider error the thread recovers from.
    if (!expired) return state;
    return moved(ports, state, [newInfo.failed ? NEW_THREAD_FAILED : "Новый тред не подтвердил копирование за 30 минут"]);
  }
  return checkCopy(state, newInfo, oldInfo, ports, expired);
}

export async function startTransfer(threadId: string, diagnosis: Diagnosis, ports: TransferPorts): Promise<TransferState> {
  const existing = await ports.store.load(threadId);
  if (existing !== null && existing.step !== "failed") return existing;
  if (existing !== null && existing.newThreadId !== null) {
    return save(ports, {
      ...existing,
      step: "waiting-copy",
      error: null,
      blockedBy: [],
      copyDeadlineAt: ports.now() + COPY_TIMEOUT_MS,
    });
  }
  const route = routeFor(diagnosis);
  const base: TransferState = {
    threadId,
    step: route === "old-agent" ? "asking-old" : "spawning",
    route,
    newThreadId: null,
    handoffPath: null,
    digestPath: null,
    blockedBy: [],
    error: null,
    startedAt: ports.now(),
    copyDeadlineAt: null,
  };
  return guarded(base, ports, async () => {
    const info = await ports.threads.get(threadId);
    if (info.busy) return save(ports, { ...base, step: "failed", error: BUSY_ERROR });
    const handoffPath = route === "old-agent" ? join(info.storageRoot, `handoff-${base.startedAt}.md`) : null;
    const state = await save(ports, { ...base, handoffPath });
    return runToWaiting(state, info, ports, true);
  });
}

export async function advanceTransfer(threadId: string, ports: TransferPorts): Promise<TransferState> {
  const state = await ports.store.load(threadId);
  if (state === null) throw new Error(NOT_STARTED);
  if (TERMINAL.includes(state.step)) return state;
  return guarded(state, ports, async () => {
    const info = await ports.threads.get(threadId);
    return state.step === "waiting-copy" ? waitCopy(state, info, ports) : runToWaiting(state, info, ports, false);
  });
}

export async function archiveMoved(threadId: string, ports: TransferPorts): Promise<TransferState> {
  const state = await ports.store.load(threadId);
  if (state === null) throw new Error(NOT_STARTED);
  if (state.step !== "moved") return state;
  return guarded(state, ports, async () => {
    const cascade = await cascadeReason(threadId, ports);
    return cascade !== null ? moved(ports, state, [cascade]) : archiveOld(state, ports);
  });
}
