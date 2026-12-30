import { recordWait, type WaitWindow } from "./pipeline-wait-events.ts";
// К8 (T1575, ревью T1590): на каких провайдерах новых пусков сейчас нет. Читают и такт конвейера, и окно заявки.
import { putMeta } from "./meta.ts";
import type { Tx } from "./unit-of-work.ts";
import type { SqlReader } from "./sql-port.ts";

/** При стольких стоящих вопросах о лимите новых пусков на провайдере нет. */
const HALT_AT = 3;
/** Дольше вопрос о лимите провайдера не закрывает: лимит мог восстановиться, а вопросы остаться без ответа. */
const HALT_MS = 15 * 60_000;

/** Провайдеры, у чьих трёх карточек стоит свежий вопрос о лимите. Карточки заявок на паузе, закрытых и задач не в счёт. */
export function limitedProviders(reader: SqlReader, now: number, campaign?: string): ReadonlySet<string> {
  const rows = reader.all<{ params: string }>(
    "SELECT c.wait_params_json AS params FROM pipeline_card c JOIN task t ON t.id = c.task_id JOIN pipeline_run r ON r.campaign_id = c.campaign_id " +
      "WHERE c.wait_reason = 'thread_failed' AND c.asked_round = c.round AND t.phase NOT IN ('accepted', 'cancelled', 'archived') " +
      "AND r.state IN ('running', 'waiting_owner') AND c.wait_since >= ?",
    [now - HALT_MS],
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    const { limit } = JSON.parse(row.params) as { limit?: string };
    if (limit !== undefined) counts.set(limit, (counts.get(limit) ?? 0) + 1);
  }
  const halted = [...counts].flatMap(([provider, count]) => count >= HALT_AT ? [provider] : []);
  if (campaign !== undefined) halted.push(...temporaryProviders(reader, now, campaign));
  return new Set(halted);
}

interface TemporaryLimit {
  readonly provider: string;
  readonly failures: number;
  readonly rejectedAt: number;
  readonly until: number;
  readonly owner?: string;
}

const LIMIT_PREFIX = "watch:limit:";
const scope = (campaign: string) => `${LIMIT_PREFIX}${campaign}:`;
const keyOf = (campaign: string, provider: string) => scope(campaign) + provider;

export function temporaryLimit(reader: SqlReader, campaign: string, provider: string): TemporaryLimit | undefined {
  const value = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [keyOf(campaign, provider)])?.value;
  return value === undefined ? undefined : JSON.parse(value) as TemporaryLimit;
}

export function answerTemporaryLimit(tx: Tx, campaign: string, provider: string, owner: string, now: number): void {
  const prior = temporaryLimit(tx, campaign, provider);
  if (prior?.owner === owner) {
    recordWait(tx, { runId: campaign, scope: "run", kind: "provider_limit", provider, at: now, before: limitWindow(prior), after: null });
    tx.run("DELETE FROM meta WHERE key = ?", [keyOf(campaign, provider)]);
  }
}

const limitQuestion = (owner: string, provider: string): string =>
  `SELECT 1 FROM pipeline_card c JOIN task t ON t.id = c.task_id
   WHERE c.task_id = ${owner} AND c.asked_round = c.round AND c.wait_reason = 'thread_failed'
     AND json_extract(c.wait_params_json, '$.rate_limit') = ${provider} AND t.phase IN ('work', 'review', 'ready')`;

/** Пока у живой карточки открыт общий вопрос, повторов на этом провайдере в заявке нет. */
export function waitingOnLimit(reader: SqlReader, limit: TemporaryLimit): boolean {
  return limit.owner !== undefined && reader.get(limitQuestion("?", "?"), [limit.owner, limit.provider]) !== undefined;
}

function localLimits(reader: SqlReader, campaign: string): TemporaryLimit[] {
  const prefix = scope(campaign);
  return reader.all<{ value: string }>(
    "SELECT m.value FROM meta m JOIN pipeline_run r ON r.campaign_id = ? WHERE substr(m.key, 1, ?) = ? AND r.state IN ('running', 'waiting_owner')",
    [campaign, prefix.length, prefix],
  ).map(({ value }) => JSON.parse(value) as TemporaryLimit);
}

/** Все действующие временные лимиты выбранных заявок за одно чтение, включая просроченные с открытым вопросом. */
export function temporaryProvidersByCampaign(reader: SqlReader, now: number, campaigns: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const providers = new Map<string, string[]>();
  if (campaigns.length === 0) return providers;
  const rows = reader.all<{ campaign: string; provider: string }>(
    `WITH limits AS (
      SELECT r.campaign_id AS campaign, json_extract(m.value, '$.provider') AS provider,
        json_extract(m.value, '$.owner') AS owner, json_extract(m.value, '$.until') AS until
      FROM json_each(?) j JOIN pipeline_run r ON r.campaign_id = j.value
      JOIN meta m ON m.key >= ? || r.campaign_id || ':' AND m.key < ? || r.campaign_id || ';'
      WHERE r.state IN ('running', 'waiting_owner')
    )
    SELECT campaign, provider FROM limits WHERE until > ? OR EXISTS (${limitQuestion("limits.owner", "limits.provider")})`,
    [JSON.stringify(campaigns), LIMIT_PREFIX, LIMIT_PREFIX, now],
  );
  for (const { campaign, provider } of rows) {
    const current = providers.get(campaign);
    if (current === undefined) providers.set(campaign, [provider]);
    else current.push(provider);
  }
  return providers;
}

export function temporaryProviders(reader: SqlReader, now: number, campaign: string): readonly string[] {
  return temporaryProvidersByCampaign(reader, now, [campaign]).get(campaign) ?? [];
}

export function limitDue(reader: SqlReader, campaign: string, now: number): number | undefined {
  const delays = localLimits(reader, campaign).flatMap((limit) =>
    limit.until > now && !waitingOnLimit(reader, limit) ? [limit.until - now] : []);
  return delays.length > 0 ? Math.min(...delays) : undefined;
}

function coolOff(now: number, retryAt: number | undefined, failures: number): number {
  const base = retryAt !== undefined && retryAt > now ? retryAt - now : HALT_MS;
  return Math.max(base, Math.min(60 * 60_000, base * 2 ** (failures - 1)));
}

export function recordLimit(tx: Tx, campaign: string, provider: string, now: number, retryAt: number | undefined, owner: string): boolean {
  const previous = temporaryLimit(tx, campaign, provider);
  const failures = (previous?.failures ?? 0) + 1;
  const until = Math.max(now + coolOff(now, retryAt, failures), previous?.until ?? 0);
  const question = failures >= HALT_AT;
  const next = { provider, failures, rejectedAt: now, until, ...(question ? { owner } : {}) };
  putMeta(tx, keyOf(campaign, provider), JSON.stringify(next), { now, createdBy: "pipeline" });
  if (previous?.until !== next.until || previous?.owner !== next.owner) {
    recordWait(tx, { runId: campaign, scope: "run", kind: "provider_limit", provider, at: now,
      before: previous === undefined ? null : limitWindow(previous), after: limitWindow(next) });
  }
  return question;
}

function limitWindow(limit: TemporaryLimit): WaitWindow {
  return { reason: limit.owner === undefined ? "provider_limit" : "provider_question", since: limit.rejectedAt, until: limit.owner === undefined ? limit.until : null };
}

export const forecastLimits = (reader: SqlReader, campaign: string) => localLimits(reader, campaign);

/** Состоявшаяся сдача сбрасывает предыдущую серию отказов провайдера в своей заявке. Сохранённые сроки продолжают идти. */
export function recordProviderSubmission(tx: Tx, task: string, submittedAt: number): void {
  const found = tx.get<{ provider: string | null; campaign: string }>(
    "SELECT a.provider_id AS provider, t.campaign_id AS campaign FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?", [task],
  );
  if (found?.provider == null) return;
  tx.run(
    `UPDATE meta SET value = json_set(value, '$.failures', 0)
     WHERE key = ?
       AND json_extract(value, '$.rejectedAt') <= ? AND json_extract(value, '$.failures') > 0`,
    [keyOf(found.campaign, found.provider), submittedAt],
  );
}
