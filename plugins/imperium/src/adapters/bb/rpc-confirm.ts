// T1556 (D1204): чтение и смена подтверждения владельца. Окно системы показывает сервер, фраза приходит подписью окна.
import { appliedConfirm, changeConfirm, changeMethod, parseConfirmPayload, type ConfirmPayload } from "../../core/application/assurance/confirm-settings.ts";
import { readConfirmMode } from "../../core/application/assurance/confirmation.ts";
import type { OwnerConfirm } from "../../core/application/assurance/levels.ts";
import type { OwnerProof } from "../../core/application/assurance/owner-proof.ts";
import type { CommandEnvelope } from "../../core/application/envelope.ts";
import type { TransportIds } from "../../core/application/transports/rpc-schemas.ts";
import { isUuidV7 } from "../../core/domain/index.ts";
import { isClosedId } from "../../core/storage/closed-id.ts";
import { canonicalJson } from "../../core/storage/hash-chain.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { panelEvidence, type RpcMethod } from "./panel.ts";
import { PRESENCE_REFUSALS } from "./presence-gate.ts";

const DIALOG_REASONS: Readonly<Record<ConfirmPayload["mode"], string>> = {
  none: "Империум: отключить подтверждение приёмки",
  phrase: "Империум: задать новую фразу",
  touchid: "Империум: подтверждать отпечатком",
};
const INVALID = { ok: false, code: "invalid_input" } as const;
/** Имя команды, которую подписывает окно. Полем `name: "…"` не пишется: такую строку сторож транспортов считает операцией. */
const CHANGE = "owner.confirm.set";

/** Разобранный запрос смены от панели. */
interface Request {
  readonly command_id: string;
  readonly correlation_id: string;
  readonly owner: string;
  readonly payload: ConfirmPayload;
  /** Тело как пришло: его подписывали. */
  readonly sent: unknown;
  readonly proof: OwnerProof | undefined;
}

/** `undefined` — тело не того вида либо это не панель. */
function requestOf(context: TransportsContext, input: Readonly<Record<string, unknown>>): Request | undefined {
  const { command_id, correlation_id = command_id, owner_proof } = input;
  const payload = parseConfirmPayload(input.payload);
  const owner = context.boundary!.panelOwner(panelEvidence(context));
  if (payload === undefined || typeof command_id !== "string" || !isUuidV7(command_id) || !isClosedId(correlation_id) || owner === undefined) return undefined;
  return { command_id, correlation_id: correlation_id as string, owner, payload, sent: input.payload, proof: owner_proof as OwnerProof | undefined };
}

/** Отпечаток включают, только когда проверка присутствия есть: иначе владелец запер бы себе приёмку. */
async function unusable(context: TransportsContext, mode: ConfirmPayload["mode"], from: OwnerConfirm, signal: AbortSignal | undefined) {
  if (mode !== "touchid" || from === "touchid") return undefined;
  const seen = await context.presence.available(signal);
  return seen.available ? undefined : { ok: false, code: "presence_unavailable", params: { reason: seen.reason } };
}

/** Спрашивает окно системы; `undefined` — владелец сказал «да», иначе отказ. */
async function refusedByWindow(context: TransportsContext, { command_id, payload }: Request, signal: AbortSignal | undefined) {
  const answer = await context.presence.ask(canonicalJson({ command_id, name: CHANGE, payload }), DIALOG_REASONS[payload.mode], signal);
  if (answer === "confirmed") return undefined;
  if (typeof answer !== "string") return { ok: false, code: "confirmation_busy", params: { asking: answer.asking } };
  return { ok: false, code: PRESENCE_REFUSALS[answer] };
}

function apply(context: TransportsContext, ids: TransportIds, request: Request, systemConfirmed: boolean) {
  const signing = context.ownerProof;
  if (signing === undefined) return { ok: false, code: "storage_unavailable" };
  const { command_id, correlation_id, owner, payload, sent, proof } = request;
  const now = context.clock.now();
  const envelope: CommandEnvelope = {
    command_id, name: CHANGE, scope: {}, actor: { kind: "user", id: owner, via: "ui", assurance: "A2" },
    payload: sent, issued_at: now, correlation_id,
  };
  return changeConfirm(
    { ...signing, uow: context.storage.uow, originNodeId: context.nodeId, newId: ids.newCommandId },
    { envelope, payload, proof, systemConfirmed }, now,
  );
}

export function createConfirmRpc(context: TransportsContext, ids: TransportIds): Record<"owner.confirm.read" | "owner.confirm.set", RpcMethod> {
  const { uow } = context.storage;

  const set: RpcMethod = async (input, signal) => {
    const request = requestOf(context, input);
    if (request === undefined) return INVALID;
    const from = uow.read(readConfirmMode);
    const missing = await unusable(context, request.payload.mode, from, signal);
    if (missing !== undefined) return missing;
    const applied = () => uow.read((reader) => appliedConfirm(reader, request.command_id, request.payload));
    const before = applied();
    if (before !== undefined) return before;
    const system = changeMethod(from, request.payload.by) === "system";
    const refusal = system ? await refusedByWindow(context, request, signal) : undefined;
    // Пока спрашивали, смену мог записать ждавший того же ответа: тогда отвечает записанное.
    return (system ? applied() : undefined) ?? refusal ?? apply(context, ids, request, system);
  };

  return {
    "owner.confirm.read": async (_input, signal) => {
      const { mode, has_phrase } = uow.read((reader) => ({
        mode: readConfirmMode(reader), has_phrase: reader.get("SELECT 1 AS x FROM owner_credential WHERE revoked_at IS NULL") !== undefined,
      }));
      return { ok: true, mode, has_phrase, system: await context.presence.available(signal) };
    },
    "owner.confirm.set": set,
  };
}
