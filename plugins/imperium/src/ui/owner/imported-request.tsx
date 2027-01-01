import type { ReactNode } from "react";
import type { TransferDoc } from "../../core/domain/transfer-fields.ts";
import type { RequestSnapshot } from "../../core/domain/request-transfer.ts";
import { t } from "../i18n/translator.ts";
import { stateText } from "../right-pane/tab-frame.tsx";
import { LiveEvidence } from "../pipeline/live-evidence.tsx";
import type { LiveShotRead } from "../pipeline/port.ts";

function Section({ title, children }: { title: string; children: readonly ReactNode[] }) {
  if (children.length === 0) return null;
  return <details>
    <summary>{title}</summary>
    <ul>{children.map((child, i) => <li key={i}>{child}</li>)}</ul>
  </details>;
}

const text = (value: string | TransferDoc | null) => value && <p className="ip-question-text">{
  typeof value === "string" ? value : value.map((field) => String(field.value)).join("\n")
}</p>;

function Planning({ data }: { data: RequestSnapshot }) {
  return <>
    <Section title={t("backup.history.cards")}>{data.cards.map((card) => <>
      <strong>{card.number === null ? card.title : `№${card.number} · ${card.title}`}</strong>
      {text(card.description)}{text(card.plan)}{text(card.verdictText ?? card.verdict)}{text(card.returnCause)}
    </>)}</Section>
    <Section title={t("backup.history.requirements")}>{[
      ...data.requirements.map(({ code, text: value }) => <p>{code} · {value}</p>),
      ...data.contracts.map(({ revision, purpose, scope, exclusions, acceptance }) => <><b>№{revision} {purpose}</b>{text(scope)}{text(exclusions)}{text(acceptance)}</>),
      ...data.requirementHistory.map(({ body }) => text(body)),
      ...data.questions.map((question) => <>{question.text}{text(question.options)}{text(question.recommendation)}</>),
    ]}</Section>
    <Section title={t("backup.history.plan")}>{[...data.plans.map(({ revision, changes }) => <><b>№{revision}</b>{text(changes)}</>),
      ...data.changes.map(({ kind, impact }) => <>{kind}{text(impact)}</>)]}</Section>
    <Section title={t("backup.history.decisions")}>{[
      ...data.decisions.map(({ kind, subject, basis, affected }) => <><b>{kind}</b>{text(subject)}{text(basis)}{text(affected)}</>),
      ...data.ownerNotes.map(({ stage, text: note }) => <><b>{stage}</b>{text(note)}</>),
    ]}</Section>
  </>;
}

function Results({ data }: { data: RequestSnapshot }) {
  return <>
    <Section title={t("backup.history.checks")}>{[
      ...data.checkResults.map(({ text: value, result, reason }) => <>{value} · {result}{text(reason)}</>),
      ...data.stageChecks.map(({ step, round, outcome, commit }) => <>{step}/{round} · {outcome} · {commit}</>),
      ...data.acceptance.map(({ taskId, result }) => <>{taskId} · {result}</>),
    ]}</Section>
    <Section title={t("backup.history.files")}>{[
      ...data.files.map(({ path, sha256 }) => <>{path} · {sha256 ?? t("backup.history.hash_missing")}</>),
      ...data.artifacts.map(({ kind, sha256 }) => <>{kind} · {sha256}</>),
    ]}</Section>
    <Section title={t("backup.history.journal")}>{data.journal.map(({ at, action, actor }) =>
      <><time>{new Date(at).toLocaleString("ru-RU")}</time> · {action} · {actor}</>,
    )}</Section>
    <Section title={t("backup.history.versions")}>{[
      ...[...data.roles, ...data.pipelines, ...data.profiles].map(({ id, version, body }) => <><b>{id} · {version}</b>{text(body)}</>),
      ...data.executions.map(({ model, config }) => <>{model}{text(config)}</>),
      ...data.specialists.map(({ taskId, body }) => <>{taskId}{text(body)}</>),
    ]}</Section>
  </>;
}

/** Снимок не совместим с живыми портами карточки: показываем факты теми же элементами окна, без интерактивного журнала. */
export function ImportedRequest({ data, liveShot }: { data: RequestSnapshot; liveShot?: LiveShotRead }) {
  const rows = [...(data.liveReport?.rows ?? [])].sort((a, b) => Number(b.state === "unchecked") - Number(a.state === "unchecked"));
  return <article aria-label={data.request.title}>
    <h3>{data.request.title}</h3>
    {stateText(t("backup.history.mark"))}
    {data.project && <p>{data.project.title}</p>}
    {text(data.request.goal)}
    <Section title="Живая приёмка">{rows.map(row => <>
      <b>{row.id} · {{ pass: "Выполнено", fail: "Не сделано", unchecked: "Не проверено" }[row.state]}</b>
      {row.reason && <p>{row.reason}</p>}
      <LiveEvidence row={row} runId={data.request.id} read={liveShot}/>
    </>)}</Section>
    <Planning data={data} />
    <Results data={data} />
  </article>;
}
