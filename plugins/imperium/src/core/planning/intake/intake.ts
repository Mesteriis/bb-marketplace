// P5-02: решение приёма сообщения Штаба (ADR-0006 §6, R08). Чистая синхронная функция от факта и читателя базы: ничего не
// пишет. Текст сообщения — недоверенные данные: переносится как есть, не разбирается и не исполняется.
// Порядок отказов — таблица исходов карточки, побеждает первая подходящая строка.
import type { SqlReader } from "../../storage/sql-port.ts";
import { classify, type Classification } from "./classify.ts";
import { intakeCommandId, type MessageRef } from "./dedupe.ts";

const OWN_PLUGIN_ID = "imperium";

export interface HqMessageFact extends MessageRef {
  readonly initiator: "user" | "agent" | "system";
  readonly origin: "app" | "cli" | "plugin" | "sdk" | null;
  readonly originPluginId: string | null;
  readonly senderThreadId: string | null;
  readonly createdAt: number;
  readonly text: string;
}

export type SkipReason =
  | "not_user_message" | "own_message" | "unbound_thread" | "ambiguous_thread" | "campaign_missing" | "campaign_closed" | "empty_message";

export interface IntakeDraft {
  readonly commandId: string;
  readonly campaignId: string;
  readonly kind: Classification["kind"];
  readonly state: Classification["state"];
  readonly message: MessageRef;
  readonly text: string;
  readonly sourceTs: number;
}

export type IntakeDecision =
  | { readonly register: false; readonly reason: SkipReason }
  | { readonly register: true; readonly draft: IntakeDraft };

const skip = (reason: SkipReason): IntakeDecision => ({ register: false, reason });

const authorRefusal = (fact: HqMessageFact): SkipReason | undefined => {
  if (fact.initiator !== "user") return "not_user_message";
  return fact.originPluginId === OWN_PLUGIN_ID ? "own_message" : undefined;
};

/** Кампании всех действующих сессий треда: индекс единственности — только по кампании, поэтому их может быть несколько. */
const boundCampaigns = (reader: SqlReader, { nodeId, threadId }: MessageRef): string[] => reader.all<{ campaign_id: string }>(
  "SELECT campaign_id FROM coordinator_session WHERE thread_node_id = ? AND thread_id = ? AND state = 'active'", [nodeId, threadId],
).map((row) => row.campaign_id);

/** Внешних ключей в схеме нет: сессия может указывать на кампанию без строки (строка 3б). */
const campaignRefusal = (reader: SqlReader, campaignId: string): SkipReason | undefined => {
  const campaign = reader.get<{ state: string }>("SELECT state FROM campaign WHERE id = ?", [campaignId]);
  if (campaign === undefined) return "campaign_missing";
  return campaign.state === "completed" || campaign.state === "cancelled" ? "campaign_closed" : undefined;
};

function draftOf(fact: HqMessageFact, campaignId: string): IntakeDraft {
  const { kind, state } = classify();
  const message = { nodeId: fact.nodeId, threadId: fact.threadId, messageId: fact.messageId };
  return { commandId: intakeCommandId(message), campaignId, kind, state, message, text: fact.text, sourceTs: fact.createdAt };
}

export function intake(fact: HqMessageFact, reader: SqlReader): IntakeDecision {
  const refusal = authorRefusal(fact);
  if (refusal !== undefined) return skip(refusal);
  const [campaignId, second] = boundCampaigns(reader, fact);
  if (campaignId === undefined) return skip("unbound_thread");
  if (second !== undefined) return skip("ambiguous_thread");
  return intakeBound(fact, reader, campaignId);
}

function intakeBound(fact: HqMessageFact, reader: SqlReader, campaignId: string): IntakeDecision {
  const closed = campaignRefusal(reader, campaignId);
  if (closed !== undefined) return skip(closed);
  if (fact.text.trim() === "") return skip("empty_message");
  return { register: true, draft: draftOf(fact, campaignId) };
}

/** Привязка проверена вызывающим по курсору главного треда заявки. */
export function intakePipelineMessage(fact: HqMessageFact, reader: SqlReader, runId: string): IntakeDecision {
  const refusal = authorRefusal(fact);
  return refusal === undefined ? intakeBound(fact, reader, runId) : skip(refusal);
}
