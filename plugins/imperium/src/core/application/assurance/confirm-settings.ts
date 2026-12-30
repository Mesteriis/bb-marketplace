// T1556 (D1204): смена режима подтверждения и фразы. Из выключенной защиты — без вопросов (старый ключ заменяется); включённую
// меняет нынешняя фраза либо окно системы (отпечаток или пароль Mac, оно же — сброс забытой фразы).
import { z } from "zod";
import { appendEvent } from "../../storage/journal.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import type { CommandEnvelope } from "../envelope.ts";
import { fingerprintOf, publicKeyValid, putMetaValue } from "./setup.ts";
import { CONFIRM_MODE_KEY, readConfirmMode } from "./confirmation.ts";
import type { OwnerConfirm } from "./levels.ts";
import { kdfParamsValid, recordProofFailure, settleApproval, verifyOwnerProofTx, type OwnerProof, type ProofFailure, type TxVerifierDeps } from "./owner-proof.ts";

const Payload = z.strictObject({
  mode: z.enum(["none", "phrase", "touchid"]),
  phrase: z.strictObject({ public_key: z.string(), kdf_params: z.unknown() }).optional(),
  by: z.literal("system").optional(),
});
export type ConfirmPayload = z.infer<typeof Payload>;

/** Тело команды или `undefined`: фраза есть ровно при режиме `phrase`, ключ и параметры вывода годны. */
export function parseConfirmPayload(payload: unknown): ConfirmPayload | undefined {
  const parsed = Payload.safeParse(payload);
  if (!parsed.success) return undefined;
  const { mode, phrase } = parsed.data;
  if ((mode === "phrase") !== (phrase !== undefined)) return undefined;
  return phrase === undefined || (publicKeyValid(phrase.public_key) && kdfParamsValid(phrase.kdf_params)) ? parsed.data : undefined;
}

/** Чем подтверждается смена из режима `from`. */
export const changeMethod = (from: OwnerConfirm, by: ConfirmPayload["by"]): "none" | "phrase" | "system" =>
  from === "none" ? "none" : from === "touchid" || by === "system" ? "system" : "phrase";

export interface ConfirmChange {
  readonly envelope: CommandEnvelope;
  readonly payload: ConfirmPayload;
  readonly proof: OwnerProof | undefined;
  /** Окно системы ответило «да» на эту самую команду. */
  readonly systemConfirmed: boolean;
}

export interface ConfirmSettingsDeps extends TxVerifierDeps {
  readonly uow: UnitOfWork;
}

export type ConfirmChanged =
  | { readonly ok: true; readonly mode: OwnerConfirm }
  | { readonly ok: false; readonly code: string; readonly params?: Readonly<Record<string, string>>; readonly locked_until?: number };

/** Исход уже записанной смены с этим `command_id`: повтор и второй ждавший того же окна получают его, ничего не меняя. */
export function appliedConfirm(reader: SqlReader, commandId: string, payload: ConfirmPayload): ConfirmChanged | undefined {
  const done = reader.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE command_id = ? AND action = 'owner.confirm_changed'", [commandId]);
  if (done === undefined) return undefined;
  const { to, fingerprint } = JSON.parse(done.payload_json) as { readonly to?: unknown; readonly fingerprint?: unknown };
  const same = to === payload.mode && fingerprint === (payload.phrase === undefined ? undefined : fingerprintOf(payload.phrase.public_key));
  return same ? { ok: true, mode: payload.mode } : { ok: false, code: "command_id_reused" };
}

const required = (method: "phrase" | "touchid"): ConfirmChanged => ({ ok: false, code: "confirmation_required", params: { method } });

/** Отказ подписи нынешней фразой; при неверной подписи — ещё и данные счётчика. `undefined` — подпись принята и израсходована. */
function phraseRefusal(tx: Tx, deps: TxVerifierDeps, { envelope, proof }: ConfirmChange, now: number):
  { readonly refusal: ConfirmChanged; readonly failure?: ProofFailure } | undefined {
  if (proof?.kind !== "primary") return { refusal: required("phrase") };
  const checked = verifyOwnerProofTx(tx, deps, proof, envelope, "owner.rotate", now);
  if (checked.ok) {
    settleApproval(tx, envelope.command_id, "ok", now);
    return undefined;
  }
  const until = "locked_until" in checked && checked.locked_until !== undefined ? { locked_until: checked.locked_until } : {};
  return { refusal: { ok: false, code: checked.code, ...until }, ...("failure" in checked ? { failure: checked.failure } : {}) };
}

/** Действующий ключ один: прежний, в том числе из восьми слов, отзывается. */
function replaceKey(tx: Tx, id: string, phrase: NonNullable<ConfirmPayload["phrase"]>, owner: string, now: number): void {
  tx.run("UPDATE owner_credential SET revoked_at = ?, updated_at = ? WHERE revoked_at IS NULL", [now, now]);
  tx.run(
    "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES (?, 'passphrase_scrypt', ?, ?, NULL, ?, ?, ?)",
    [id, phrase.public_key, JSON.stringify(phrase.kdf_params), now, now, owner],
  );
}

/** Неверная подпись считается вне единицы смены: её откат не должен стирать счётчик. Начавшаяся пауза называется в ответе. */
function counted({ uow, originNodeId, newId }: ConfirmSettingsDeps, failure: ProofFailure | undefined, answer: ConfirmChanged, now: number): ConfirmChanged {
  if (failure === undefined) return answer;
  const until = recordProofFailure({ uow, originNodeId, newId }, failure, now)?.lockedUntil;
  return until === undefined ? answer : { ...answer, locked_until: until } as ConfirmChanged;
}

export function changeConfirm({ uow, ...deps }: ConfirmSettingsDeps, change: ConfirmChange, now: number): ConfirmChanged {
  const { envelope, payload } = change;
  let failure: ProofFailure | undefined;
  const run = uow.run((tx): ConfirmChanged => {
    const from = readConfirmMode(tx);
    const method = changeMethod(from, payload.by);
    if (method === "system" && !change.systemConfirmed) return required("touchid");
    const unproved = method === "phrase" ? phraseRefusal(tx, deps, change, now) : undefined;
    if (unproved !== undefined) {
      failure = unproved.failure;
      return unproved.refusal;
    }
    const owner = envelope.actor.id;
    if (payload.phrase !== undefined) replaceKey(tx, `owner-${deps.newId()}`, payload.phrase, owner, now);
    putMetaValue(tx, CONFIRM_MODE_KEY, payload.mode, now, owner);
    appendEvent(tx, {
      id: deps.newId(), originNodeId: deps.originNodeId, sourceTs: now, receivedTs: now, confidence: "observed",
      actor: { kind: envelope.actor.kind, id: owner }, action: "owner.confirm_changed", commandId: envelope.command_id,
      correlationId: envelope.correlation_id, entityRefs: [], result: "ok",
      payload: { from, to: payload.mode, confirmed_by: method, ...(payload.phrase === undefined ? {} : { fingerprint: fingerprintOf(payload.phrase.public_key) }) },
    });
    return { ok: true, mode: payload.mode };
  });
  return counted({ uow, ...deps }, failure, run.ok ? run.value : { ok: false, code: "storage_unavailable" }, now);
}
