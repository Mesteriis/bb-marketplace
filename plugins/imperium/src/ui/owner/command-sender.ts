// P4-01c, T1558: отправка команды панели. Команды уходят без подписи; приёмку задачи и итога заявки сервер может спросить фразой (окно поля, та же
// команда с доказательством) или окном Mac (команда ждёт ответа владельца). Ответ сервера отдаётся форме без изменений.
import { CONFIRMED_COMMANDS } from "../../core/application/assurance/confirmation.ts";
import type { OwnerProof } from "../../core/application/assurance/owner-proof.ts";
import type { CommandScope } from "../../core/application/envelope.ts";
import type { Result } from "../../core/application/result.ts";
import { commandIdSpent, newCommandId } from "../command-id.ts";
import type { NameOf } from "./command-words.ts";
import { confirmModeNow, hearConfirm } from "./confirm-mode.ts";
import type { OwnerRefusal } from "./confirm-proof.ts";
import type { Asked, Cleared, OwnerDesk, ReportState, Retry } from "./desk.ts";
import type { SignedCommand } from "./sign-approval.ts";

export interface PanelCommand {
  /** Ведёт форма: тот же, пока исход того же запроса неизвестен (D897, D914). */
  readonly commandId: string;
  readonly name: string;
  readonly scope: CommandScope;
  readonly payload: unknown;
  /** Ревизия, которую видел владелец; у создания нет. */
  readonly expectedRev?: number | undefined;
}

export type Recheck = (signal: AbortSignal) => Promise<ReportState>;

export interface SubmitOptions {
  /** Повтор приёмки разрешён только после сверки с показанным отчётом. */
  readonly recheck?: Recheck;
  /** Ревизия той же цели сейчас: другая, чем в команде, сбрасывает готовый ответ владельца. */
  readonly current: () => number | undefined;
  /** Перечитать область: состояние ушло вперёд. */
  readonly reload: () => void;
  /** Необратимое, нажатое в расчёте на окно: оно покажется до отправки (D1193, D1219). */
  readonly guarded?: boolean;
}

export type Sent =
  | { readonly kind: "answer"; readonly result: Result }
  /** Команда не уходила: отказ владельца либо состояние изменилось до отправки. */
  | { readonly kind: "not_sent"; readonly reason: OwnerRefusal };

export interface CommandSender {
  submit(command: PanelCommand, options: SubmitOptions): Promise<Sent>;
}

type Send = (command: SignedCommand, proof: OwnerProof | undefined) => Promise<Result>;

/** Приёмку задачи и итога заявки сервер спрашивает; прочие команды уходят без вопросов (D1204). */
const asks = ({ name }: { readonly name: string }): boolean => CONFIRMED_COMMANDS.has(name);
/** Сервер принял бы не то, что было на экране (T1566). */
const SHOWN_CHANGED = "acceptance_shown_changed";

const reasonOf = ({ error }: Result): string => (typeof error?.params.reason === "string" ? error.params.reason : "");
const stale = (result: Result): boolean =>
  (result.status === "conflict" && result.error?.code === "rev_conflict") || reasonOf(result) === "payload_mismatch";

const envelopeOf = ({ name, scope, payload, expectedRev }: PanelCommand, command_id: string): SignedCommand =>
  ({ command_id, name, scope, payload, ...(expectedRev === undefined ? {} : { expected_rev: expectedRev }) });

/** Чем сервер просит подтвердить эту команду; `undefined` — не просит. Неверная фраза — спросить ещё раз. */
function askedFor(result: Result, proof: OwnerProof | undefined): "phrase" | "touchid" | undefined {
  const reason = reasonOf(result);
  if (reason === "confirmation_required") return result.error!.params["method"] === "touchid" ? "touchid" : "phrase";
  return proof !== undefined && reason === "bad_signature" ? "phrase" : undefined;
}

function retryOf(result: Result): Retry | undefined {
  if (result.status !== "rejected") return undefined;
  const reason = reasonOf(result);
  const params = result.error?.params;
  if (reason === "confirmation_declined" || reason === "presence_failed" || reason === "confirmation_busy") {
    return { reason, asking: String(params?.["asking"] ?? "") };
  }
  const until = params?.["locked_until"];
  // Неверную фразу, с которой начинается пауза, сервер называет вместе с её концом: отсчёт идёт сразу.
  if ((reason === "owner_locked" || reason === "bad_signature") && typeof until === "number" && Number.isFinite(until)) return { reason: "owner_locked", until };
  return undefined;
}

/** `nameOf` — названия объектов для окна вопроса; на сервер не уходят. */
export function createCommandSender(desk: OwnerDesk, send: Send, newId: () => string = newCommandId, nameOf?: NameOf): CommandSender {
  const outdated = (options: SubmitOptions): Sent => {
    desk.tell({ kind: "stale" });
    try {
      options.reload();
    } catch {
      // Ошибка формы не отнимает у неё уже полученный ответ сервера.
    }
    return { kind: "not_sent", reason: "changed" };
  };
  const moved = (command: PanelCommand, options: SubmitOptions): boolean => options.current() !== command.expectedRev;

  /** Отправка: пока сервер держит окно Mac, панель говорит об этом. */
  const deliver = (about: Asked, proof: OwnerProof | undefined): Promise<Result> =>
    asks(about.command) && confirmModeNow() === "touchid" ? desk.waiting(about, () => send(about.command, proof)) : send(about.command, proof);

  async function checkReport(about: Asked, options: SubmitOptions, epoch: number) {
    if (!options.recheck) return "changed";
    while (desk.epoch() === epoch) {
      const result = await desk.checking(about, options.recheck);
      if (desk.epoch() !== epoch || result === "cancelled") break;
      if (result === "same" || result === "changed") return result;
      if (!await desk.retry(about, { reason: "unread" })) break;
    }
    return "cancelled";
  }

  /** Сервер просит подтвердить: окно Mac — повторить и ждать; фраза — спрашивать, пока не подойдёт или не откажутся. */
  async function confirmed(command: PanelCommand, about: Asked, first: Result, options: SubmitOptions, given: OwnerProof | undefined, epoch: number): Promise<Sent> {
    let result = first;
    let current = about;
    let proof = given;
    let askedMac = false;
    while (asks(command) && result.status === "rejected" && desk.epoch() === epoch) {
      const retry = retryOf(result);
      let method = askedFor(result, proof);
      if (retry) {
        if (!await desk.retry(current, retry) || desk.epoch() !== epoch) break;
        if (commandIdSpent(result)) current = renamed(command, current);
        method = retry.reason === "owner_locked" ? "phrase" : "touchid";
        askedMac = false;
      }
      if (!method) break;
      if (method === "touchid") {
        if (askedMac) break;
        askedMac = true;
        hearConfirm({ confirm: "touchid" });
        proof = undefined;
      } else {
        hearConfirm({ confirm: "phrase" });
        if (reasonOf(result) === "bad_signature" && commandIdSpent(result)) current = renamed(command, current);
        const proved = await desk.prove(current, !retry && proof !== undefined);
        if (!proved.ok) {
          if (retry && proved.code === "cancelled") break;
          return { kind: "not_sent", reason: proved.code };
        }
        proof = proved.proof;
      }
      const checked = await checkReport(current, options, epoch);
      if (desk.epoch() !== epoch || checked === "cancelled") break;
      if (checked === "changed" || moved(command, options)) return outdated(options);
      result = await deliver(current, proof);
    }
    return { kind: "answer", result };
  }

  function renamed(command: PanelCommand, about: Asked): Asked {
    const id = newId();
    desk.wires.set(command.commandId, { id });
    return { ...about, command: envelopeOf(command, id) };
  }

  /** Что ответ говорит панели помимо формы. */
  async function heard(command: PanelCommand, result: Result, options: SubmitOptions): Promise<void> {
    const reason = reasonOf(result);
    if (stale(result)) {
      desk.wires.set(command.commandId, { id: newId() });
      outdated(options);
    }
    if (reason === "owner_locked" || retryOf(result)?.reason === "owner_locked") desk.tell({ kind: "refused", code: "owner_locked" });
    if (reason === "presence_unavailable") await desk.unavailable();
    if (reason === "confirmation_busy") desk.tell({ kind: "busy", asking: String(result.error!.params["asking"] ?? "") });
    // Окно Mac спрошено, а сервер просит его снова (задачи уже нет): второй раз не повторяется, задача перечитывается.
    if (reason === "confirmation_required") options.reload();
  }

  /** Разбор окончательного ответа. «Показанное изменилось» идёт тем же путём, что сверка перед отправкой: спросить заново. */
  async function answered(command: PanelCommand, about: Asked, sent: Sent, options: SubmitOptions, epoch: number): Promise<Sent> {
    if (sent.kind !== "answer" || desk.epoch() !== epoch) return sent;
    if (sent.result.error?.code === SHOWN_CHANGED) {
      await checkReport(about, options, epoch);
      return outdated(options);
    }
    await heard(command, sent.result, options);
    return sent;
  }

  async function run(input: PanelCommand, options: SubmitOptions): Promise<Sent> {
    // Копия до первого ожидания: уходит то, что было при нажатии.
    const command = { ...input, payload: structuredClone(input.payload) };
    const epoch = desk.epoch();
    desk.tell(null);
    const about: Asked = { command: envelopeOf(command, desk.wires.get(command.commandId)?.id ?? command.commandId), nameOf };
    const cleared: Cleared = options.guarded === true ? await desk.guard(about) : { ok: true };
    if (!cleared.ok) return cleared.code === "changed" ? outdated(options) : { kind: "not_sent", reason: cleared.code };
    // С доказательством режим только что прочитан вместе с контекстом подписи.
    if (asks(command) && cleared.proof === undefined) await desk.reread();
    if (desk.epoch() !== epoch) return { kind: "not_sent", reason: "cancelled" };
    if (asks(command) && cleared.proof !== undefined) {
      const checked = await checkReport(about, options, epoch);
      if (desk.epoch() !== epoch || checked === "cancelled") return { kind: "not_sent", reason: "cancelled" };
      if (checked === "changed") return outdated(options);
    }
    // Между этой проверкой и отправкой ожидания нет.
    if (moved(command, options)) return outdated(options);
    const first = await deliver(about, cleared.proof);
    const sent = await confirmed(command, about, first, options, cleared.proof, epoch);
    return answered(command, about, sent, options, epoch);
  }

  return {
    submit(command, options) {
      // Пока команда в пути или ждёт ответа владельца, повторное нажатие не начинает вторую отправку, а получает тот же исход.
      let going = desk.inflight.get(command.commandId) as Promise<Sent> | undefined;
      if (going && asks(command) && command.scope.task) desk.reopen(command.scope.task);
      if (going === undefined) {
        going = run(command, options).finally(() => desk.inflight.delete(command.commandId));
        desk.inflight.set(command.commandId, going);
      }
      return going;
    },
  };
}
