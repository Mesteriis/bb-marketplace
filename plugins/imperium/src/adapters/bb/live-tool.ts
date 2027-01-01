import type { PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { LiveEvidencePort } from "../../core/ports/live.ts";
import { CheckCommand } from "../../core/domain/pipeline-commands.ts";
import { livePath } from "../../core/domain/project-passport.ts";
import { liveFailureLabels } from "../../core/domain/live.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { createHostReader } from "./host-read.ts";
import { liveAccess, liveProvider, type ReadLiveAttempt } from "./live-access.ts";
import { LIVE_TOOL, LiveAct, LiveReply, liveHostContract, liveRefusal, type LiveAnswer } from "./live-contract.ts";
import { createLiveController, type LiveActor, type LiveCommand, type LiveHostPort } from "./live-controller.ts";
import { livePassport } from "./live-passport.ts";
import { readLivePrograms } from "./live-program.ts";
import { createRequestBranch } from "./request-branch.ts";
import { SHA } from "./request-branch-git.ts";
import { registerImperiumTool } from "./tools.ts";

const read = createHostReader({ defaultTimeoutMs: 5_000 });
export type LiveWiring = { readonly readAttempt: ReadLiveAttempt; readonly evidence: LiveEvidencePort };
const fields = z.strictObject({ action: z.enum(["start", "wait", "act", "stop"]), head: z.string().regex(SHA),
  command: CheckCommand.optional(), ready: livePath.optional(),
  stop: CheckCommand.nullable().optional(), act: LiveAct.optional() });

function parse(input: unknown): LiveCommand | undefined {
  const parsed = fields.safeParse(input);
  if (!parsed.success) return undefined;
  const { action, head, command, ready, stop, act } = parsed.data;
  if (action === "start" && act === undefined) return { action, head,
    ...(command === undefined ? {} : { command }), ...(ready === undefined ? {} : { ready }), ...(stop === undefined ? {} : { stop }) };
  if (command !== undefined || ready !== undefined || stop !== undefined) return undefined;
  if (action === "act" && act) return { action, head, act };
  if ((action === "wait" || action === "stop") && act === undefined) return { action, head };
  return undefined;
}

function liveHost(context: TransportsContext): LiveHostPort {
  type Method = keyof typeof liveHostContract;
  async function call<M extends Method>(hostId: string, name: M, input: z.input<(typeof liveHostContract)[M]["input"]>, timeoutMs: number, signal?: AbortSignal): Promise<LiveAnswer> {
    const reply = await read({ ...(signal ? { signal } : {}), timeoutMs }, abort =>
      context.bb.hosts.experimental_client({ contract: liveHostContract }).call(name, input as never, { hostId, timeoutMs, signal: abort }));
    if (!reply.ok) return liveRefusal("host_unavailable");
    const parsed = LiveReply.safeParse(reply.value);
    return parsed.success ? parsed.data : liveRefusal("invalid_host_reply");
  }
  return {
    async start(where, input, signal) {
      const programs = await readLivePrograms().catch(() => undefined);
      return programs ? call(where.hostId, "liveStart", { ...input, programs }, 21_500, signal) : liveRefusal("program_unavailable");
    },
    wait: (where, id, signal) => call(where.hostId, "liveWait", { id }, 21_500, signal),
    act: (where, input, signal) => call(where.hostId, "liveAct", input, 15_000, signal),
    beat: (where, id) => call(where.hostId, "liveBeat", { id }, 3_000),
    stop: (where, id) => call(where.hostId, "liveStop", { id }, 12_000),
  };
}

function text(value: { ok: boolean; reason?: string }): PluginAgentToolResult {
  const reason = value.reason;
  const message = !value.ok && reason && Object.hasOwn(liveFailureLabels, reason) ? liveFailureLabels[reason] : undefined;
  return { content: [{ type: "text", text: JSON.stringify(message === undefined ? value : { ...value, message }) }], isError: !value.ok };
}

async function namedProvider(context: TransportsContext, { threadId, projectId }: LiveActor, signal: AbortSignal) {
  const seen = await read({ signal, timeoutMs: 1_500 }, abort => context.bb.sdk.threads.get({ threadId, signal: abort }));
  return seen.ok && seen.value.id === threadId && seen.value.projectId === projectId && liveProvider(seen.value.providerId);
}

export function registerLiveTool(context: TransportsContext, wiring?: LiveWiring): void {
  const branch = createRequestBranch(context.bb);
  const controller = createLiveController({
    access: actor => liveAccess(context, wiring?.readAttempt, actor), host: liveHost(context),
    clean: text => { const clean = cleanerOf(context.storage.uow); return clean ? clean.tryText(text) : null; },
    now: context.clock.now,
    launch: (grant, input) => livePassport(context, grant, input),
    ...(wiring ? { evidence: wiring.evidence } : {}),
    locate: async (actor, signal) => {
      const copy = await branch.workspaceOf(actor.threadId, { signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]), timeoutMs: 2_000 });
      return copy.ok ? { hostId: copy.value.hostId, path: copy.value.path } : undefined;
    },
  });
  const execute = async (input: unknown, caller: PluginAgentToolContext): Promise<PluginAgentToolResult> => {
    const command = parse(input);
    if (!command) return text(liveRefusal("invalid_input"));
    if (!liveAccess(context, wiring?.readAttempt, caller) || !await namedProvider(context, caller, caller.signal)) return text(liveRefusal("not_current_acceptor"));
    return text(await controller.call(caller, command, caller.signal));
  };
  registerImperiumTool(context.bb.agents, { name: LIVE_TOOL, description: "Живая приёмка текущего коммита: start запускает сервер, wait проверяет готовность после starting, act проверяет loopback (http с method, type и body) или снимает окно, stop убирает стенд. Диалоги Chrome приняты автоматически, ответ act передаёт их текст в dialog.",
    parameters: fields }, (input, caller) => execute(input, caller).catch(() => text(liveRefusal("live_unavailable"))));
  // SDK снимает подписку при выгрузке. Между началом остановки и выгрузкой обработчик уже ничего не делает.
  context.bb.events.on("experimental_thread.settled", event => {
    const id = event?.thread?.id;
    if (!context.stopping() && typeof id === "string") return controller.threadEnded(id);
  });
  const timer = setInterval(() => { void controller.sweep().catch(() => undefined); }, 1_500);
  timer.unref();
  context.bb.onDispose(async () => { clearInterval(timer); await controller.close(); });
}
