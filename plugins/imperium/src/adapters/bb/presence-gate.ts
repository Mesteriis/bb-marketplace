// T1556 (D1204): при включённой защите заведомо невозможную приёмку отклоняют до вопроса; в режиме отпечатка сервер
// показывает окно системы с названием задачи или заявки. «Да» выдаёт границе свидетельство именно этой команды.
import { admit, foreseenRefusal, type AdmissionDeps, type AdmissionRule } from "../../core/application/admission.ts";
import { confirmationOf, readConfirmMode } from "../../core/application/assurance/confirmation.ts";
import type { ChannelEvidence, CommandEnvelope } from "../../core/application/envelope.ts";
import { operationError } from "../../core/application/errors.ts";
import { actionOf } from "../../core/application/ops/operation-actions.ts";
import { choiceTarget } from "../../core/application/ops/pipeline-choice.ts";
import { acceptRunTarget } from "../../core/application/ops/pipeline-run.ts";
import { acceptTarget } from "../../core/application/ops/task.ts";
import type { Result } from "../../core/application/result.ts";
import { pipelineRunsPort } from "../../core/orchestration/pipeline/run-port.ts";
import { findCommand } from "../../core/storage/command-log.ts";
import { canonicalJson } from "../../core/storage/hash-chain.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { PresenceAnswer } from "./owner-presence.ts";
import { refused } from "./panel.ts";
import type { WindowAnswer } from "./presence-window.ts";

type Sent = Pick<CommandEnvelope, "command_id" | "name" | "scope" | "payload" | "expected_rev">;
const MAX_TITLE = 80;
/** Команды с подтверждением (`CONFIRMED_COMMANDS`): что проверить до вопроса и что показать в окне системы. */
interface Asking {
  readonly rule: AdmissionRule;
  /** `undefined` — объекта нет. */
  readonly reason: (context: TransportsContext, sent: Sent) => string | undefined;
}

/** Отказ окна системы словами команды и чтения. */
export const PRESENCE_REFUSALS: Readonly<Record<Exclude<PresenceAnswer, "confirmed">, string>> = {
  declined: "confirmation_declined", unavailable: "presence_unavailable", failed: "presence_failed",
};

/** Название задачи одной строкой и не длиннее окна системы. */
function shown(title: string): string {
  const line = [...title.replace(/[\p{C}\s]+/gu, " ").trim()];
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE).join("")}…` : line.join("");
}

const recorded = (context: TransportsContext, { command_id }: Sent): boolean =>
  context.storage.uow.read((reader) => findCommand(reader, command_id) !== undefined);

function titleOf(context: TransportsContext, table: "task" | "campaign", id: string | undefined): string | undefined {
  const row = context.storage.uow.read((reader) => reader.get<{ title: string }>(`SELECT title FROM ${table} WHERE id = ?`, [id ?? ""]));
  return row === undefined ? undefined : shown(row.title);
}

const ASKING: Readonly<Record<string, Asking>> = {
  "task.accept": {
    rule: { name: "task.accept", action: actionOf("task.accept"), goal: acceptTarget },
    reason: (context, { scope }) => {
      const title = titleOf(context, "task", scope.task);
      return title === undefined ? undefined : `Империум: принять «${title}»`;
    },
  },
  "pipeline.run.choose": {
    rule: { name: "pipeline.run.choose", action: actionOf("pipeline.run.choose"), goal: (ctx) => void choiceTarget(ctx, { runs: pipelineRunsPort }) },
    reason: (context, { scope }) => {
      const title = titleOf(context, "campaign", scope.campaign);
      return title === undefined ? undefined : `Империум: подтвердить выбор для «${title}»`;
    },
  },
  "pipeline.run.accept": {
    rule: { name: "pipeline.run.accept", action: actionOf("pipeline.run.accept"), goal: (ctx) => void acceptRunTarget(ctx, { runs: pipelineRunsPort }) },
    reason: (context, { scope, payload }) => {
      const title = titleOf(context, "campaign", scope.campaign);
      const how = (payload as { merge?: unknown } | null)?.merge === true ? " и влить" : ", ветку оставить";
      return title === undefined ? undefined : `Империум: принять итог «${title}»${how}`;
    },
  },
};

const admissionOf = (context: TransportsContext): AdmissionDeps => ({
  read: (fn) => context.storage.uow.read(fn), boundary: context.boundary!, ownerProof: context.ownerProof,
  guard: context.permissions.forExecute, now: () => context.clock.now(),
});

/** Отказ, который приёмка получит при любом ответе окна: спрашивать о ней незачем. */
const hopeless = (context: TransportsContext, rule: AdmissionRule, sent: Sent, evidence: ChannelEvidence): Result | undefined =>
  foreseenRefusal(admissionOf(context), rule, sent, evidence);

/** Пройдёт ли команда с этим подтверждением — до необратимого действия на host. Ничего не пишет и не расходует. */
export function passes(context: TransportsContext, raw: unknown, sent: Pick<Sent, "command_id" | "name"> & { readonly scope: CommandEnvelope["scope"] }, evidence: ChannelEvidence): boolean {
  if (!admit(admissionOf(context), ASKING[sent.name]!.rule, raw, evidence)) return false;
  return context.storage.uow.read((reader) => {
    const found = context.boundary!.establish(reader, evidence, sent.scope);
    return found.ok && confirmationOf(reader, sent.name, sent.command_id, found.subject).kind !== "required";
  });
}

const refusalOf = (answer: Exclude<WindowAnswer, "confirmed">): Result => refused(typeof answer === "string"
  ? operationError("permission_denied", { reason: PRESENCE_REFUSALS[answer] })
  : operationError("permission_denied", { reason: "confirmation_busy", asking: answer.asking }, { retryable: true }));

export async function presenceGate(
  context: TransportsContext, sent: Sent, evidence: ChannelEvidence, signal: AbortSignal | undefined,
): Promise<{ readonly evidence: ChannelEvidence } | { readonly refusal: Result }> {
  const passed = { evidence };
  const mode = context.storage.uow.read(readConfirmMode);
  const asking = ASKING[sent.name];
  // Спрашивать не о чем: защита выключена либо команда уже исполнена — отвечает ядро.
  if (asking === undefined || mode === "none" || recorded(context, sent)) return passed;
  // Ни фразу, ни палец не просят ради приёмки, которая всё равно не пройдёт.
  const refusal = hopeless(context, asking.rule, sent, evidence);
  if (refusal !== undefined) return { refusal };
  if (mode !== "touchid") return passed;
  const reason = asking.reason(context, sent);
  if (reason === undefined) return passed;
  const { command_id, name, scope, payload, expected_rev = null } = sent;
  const answer = await context.presence.ask(canonicalJson({ command_id, name, scope, payload, expected_rev }), reason, signal);
  if (answer === "confirmed") return { evidence: context.boundary!.confirmed(evidence, command_id)! };
  // Пока спрашивали, команда могла исполниться: тогда отвечает записанный исход, а не отказ окна.
  return recorded(context, sent) ? passed : { refusal: refusalOf(answer) };
}
