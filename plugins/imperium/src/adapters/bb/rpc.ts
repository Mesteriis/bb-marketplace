import { inChangeOrder } from "./pipeline-change-order.ts";
// P3C-06: RPC панели. Регистрируются подключённые пары операций (`connected.ts`) и вспомогательные RPC: вход операции — в
// разбор ядра, свидетельство канала — только от границы этого запуска, субъекта обёртка не устанавливает. `owner_proof`
// снимается до разбора и уходит в свидетельство как пришёл: проверяет его единица команды.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { CONFIRMED_COMMANDS } from "../../core/application/assurance/confirmation.ts";
import { operationError } from "../../core/application/errors.ts";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import type { Result } from "../../core/application/result.ts";
import { CONNECTED } from "../../core/application/transports/connected.ts";
import { parseRpcCall, type TransportIds } from "../../core/application/transports/rpc-schemas.ts";
import type { PublicTransportsContext, TransportsContext } from "./imperium-start.ts";
import { outward, oversized, panelEvidence, refused, unknownOutcome, type RpcMethod } from "./panel.ts";
import { presenceGate } from "./presence-gate.ts";
import { createAuxiliaryRpc, type ReadSources, type ProjectsConnection } from "./rpc-auxiliary.ts";

/** Внешняя схема хоста: объект как есть. Закрытые поля разбирает ядро, доказательство — непрозрачный объект. */
const INPUT = z.looseObject({ owner_proof: z.looseObject({}).optional() });
const OUTPUT = z.unknown();

/**
 * Команда, до которой собираются наблюдения хоста (привязка, пуск, проверка): чтения долгие, поэтому после них она
 * спрашивает, ждёт ли ещё вызывающий.
 */
export type Prepared = (envelope: unknown, evidence: ChannelEvidence, cancelled: () => boolean, signal?: AbortSignal) => Result | Promise<Result>;

function operation(context: TransportsContext, ids: TransportIds, name: string, before?: Prepared): RpcMethod {
  return (input, signal) => {
    const { owner_proof, ...call } = input;
    const parsed = parseRpcCall(name, call, ids);
    if (!parsed.ok) return refused(parsed.error);
    const cancelled = () => signal?.aborted === true || context.stopping();
    const execute = (evidence: ChannelEvidence) => before === undefined
      ? context.application.execute(parsed.envelope, evidence)
      : before(parsed.envelope, evidence, cancelled, signal);
    const run = (evidence: ChannelEvidence) => {
      const campaign = parsed.envelope.scope.campaign;
      return name === "change.decide" && campaign !== undefined
        ? inChangeOrder(context.storage.uow, campaign, () => cancelled() ? unknownOutcome() : execute(evidence))
        : execute(evidence);
    };
    const sent = panelEvidence(context, owner_proof);
    if (!CONFIRMED_COMMANDS.has(name)) return run(sent);
    // Подтверждение отпечатком получают до чтений host: пока владелец думает, ничего не наблюдается и не пишется.
    return presenceGate(context, parsed.envelope, sent, signal).then((asked) => ("refusal" in asked ? asked.refusal : run(asked.evidence)));
  };
}

/** Форма отказа метода: у операции — как у приложения, у вспомогательного — `ok: false` с кодом. */
type Refusal = (error: NonNullable<Result["error"]>) => unknown;
const commandRefusal: Refusal = (error) => refused(error);
const readRefusal: Refusal = ({ code, params }) => ({ ok: false, code, ...(Object.keys(params).length === 0 ? {} : { params }) });

interface Call {
  readonly experimental_caller?: { readonly kind: string };
  readonly experimental_signal?: AbortSignal;
}

/**
 * Вход каждого метода. Панель и CLI пользователя приходят видом `client`; другой плагин, незнакомый и пустой вид — не
 * панель. Тело за пределом не разбирается, сбой хранилища наружу текстом не идёт: `broken` — ответ вместо него.
 */
const guarded = (method: RpcMethod, refusal: Refusal, broken: () => unknown) =>
  async (input: Readonly<Record<string, unknown>>, call: Call) => {
    if (call.experimental_caller?.kind !== "client") throw new Error("transport_not_allowed");
    const tooLarge = oversized(input);
    if (tooLarge !== undefined) return refusal(tooLarge);
    try {
      return outward(await method(input, call.experimental_signal));
    } catch {
      return broken();
    }
  };

/** Повтор команды возвращает ту же квитанцию приёма; текущее состояние читается в заявке. */
const changeReceipt = (method: RpcMethod): RpcMethod => async (input, signal) => {
  const result = await method(input, signal) as Result;
  const ref = result.entity_refs.find(({ type }) => type === "change_request");
  return result.status === "ok" && ref ? { ...result, change: { id: ref.id, state: "received" } } : result;
};

export function registerRpc(
  context: PublicTransportsContext, projects: ProjectsConnection, sources: ReadSources, host: Readonly<Record<string, Prepared>>, ids: TransportIds,
): void {
  const methods: Record<string, RpcMethod> = createAuxiliaryRpc(context, projects, sources, ids);
  // Привязка идёт через обёртку проектов: она собирает факты репозитория до команды (P3B-09).
  const prepared: Readonly<Partial<Record<string, Prepared>>> = { ...host, "project.bind": projects.bind };
  for (const name of CONNECTED.rpc) {
    const before = prepared[name];
    const forwardsSignal = name === "pipeline.run.start" || name === "pipeline.run.create" ||
      name === "attempt.start" || name === "check.run" || name === "task.accept";
    const prepare: Prepared | undefined = name === "project.introduce" ? projects.introduce
      : forwardsSignal ? before : before === undefined ? undefined : (raw, evidence, cancelled) => before(raw, evidence, cancelled);
    methods[name] = operation(context, ids, name, prepare);
  }
  methods["change.create"] = changeReceipt(methods["change.create"]!);
  const contract = Object.fromEntries(Object.keys(methods).map((name) => [name, { input: INPUT, output: OUTPUT }]));
  const operations: ReadonlySet<string> = new Set(CONNECTED.rpc);
  const handlers = Object.fromEntries(Object.entries(methods).map(([name, method]) => [
    name, operations.has(name)
      ? guarded(method, commandRefusal, unknownOutcome)
      : guarded(method, readRefusal, () => readRefusal(operationError("storage_unavailable"))),
  ]));
  context.bb.rpc.register(defineRpcContract(contract), handlers);
  for (const name of CONNECTED.rpc) context.declare("rpc", name);
}
