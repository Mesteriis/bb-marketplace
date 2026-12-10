import { TeamProgress } from "./TeamProgress";
import { ExecutionStages } from "./ExecutionStages";
import React, { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { briefSchema, blankBrief, type Brief, type Pin } from "../core/brief";
import { differences, type View } from "../core/view";
import { BriefEditor, type Catalog } from "./BriefEditor";
import { Choice } from "./Choice";
import { AdrPicker } from "./AdrPicker";
import { BriefDetails } from "./BriefDetails";
import { BriefReview } from "./BriefReview";
import { BriefDocumentField, type DocumentField } from "./BriefDocumentField";
type Edition = { revision: number; brief: Brief };
type EditMode = "full" | DocumentField | "adrs";
type Draft = Edition & { mode: EditMode };
const decisionLabels = {
  pending: "Форма открыта в карточке треда проверки",
  stale: "Ответ относится к устаревшей версии",
  cancelled: "Форма закрыта",
  interrupted: "Показ формы прерван",
  unverified: "Ответ записан. Ожидает подтверждения владельца",
};
type Props = {
  state: View;
  title?: string;
  save: (base: number, b: Brief) => Promise<Edition>;
  show: (v: number) => void;
  models: Catalog;
  adrs: () => Promise<Pin[]>;
  request: (revision: number) => Promise<unknown>;
  reconcile: (revision: number) => Promise<unknown>;
  execute: (revision: number) => Promise<unknown>;
  resumeTeam: (revision: number) => Promise<unknown>;
  resumeStage: (revision: number, stage: number, attempt: number, answer: string) => Promise<unknown>;
  decision: (revision: number) => Promise<unknown>;
  card: (
    revision: number,
    id: string,
  ) => Promise<{ revision: number; content: string }>;
  openReviewer: (id: string) => void;
  discuss: React.ReactNode;
};
export function BriefPanel({
  state,
  title,
  save,
  show,
  models,
  adrs,
  request,
  reconcile,
  decision,
  execute,
  resumeTeam,
  resumeStage,
  discuss,
  card,
  openReviewer,
}: Props) {
  const { current, shown, review } = state;
  const reviewBlock = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isCurrent = !!shown && shown.revision === current?.revision;
  const conflict = !!draft && draft.revision !== (current?.revision ?? 0);
  const editable = isCurrent && !draft && !busy;
  const changes = differences(state);

  async function action(run: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function edit(mode: EditMode) {
    setError("");
    setDraft({ ...(current ?? { revision: 0, brief: blankBrief() }), mode });
  }

  function rebaseDraft() {
    if (!draft || !current) return;
    const field = draft.mode;
    const brief =
      field === "full"
        ? draft.brief
        : { ...current.brief, [field]: draft.brief[field] };
    setDraft({ ...draft, revision: current.revision, brief });
    setError("");
  }

  function saveDraft() {
    if (!draft || conflict) return;
    void action(async () => {
      const saved = await save(draft.revision, draft.brief);
      setDraft((latest) =>
        latest && latest !== draft
          ? { ...latest, revision: saved.revision }
          : null,
      );
    });
  }

  const status = state.decision
    ? decisionLabels[state.decision]
    : review?.status === "retryable"
      ? "BB отклонил запуск. Можно повторить ревью"
      : review?.status === "uncertain"
        ? "Нужна сверка"
        : review?.report
          ? null
          : review
            ? "Ожидаем отчёт модели"
            : state.teamRun ? null : "Бриф у автора";
  const canRequest =
    isCurrent && (!review || review.status === "retryable") && !draft;

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-auto bg-background text-sm text-foreground [overflow-wrap:anywhere]">
      <article className="mx-auto w-full max-w-2xl flex-1 space-y-5 px-4 py-4">
        <header className="space-y-2 border-b border-border pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-primary">
              Бриф цели
            </span>
            {shown && current && (
              <div className="[&>div]:flex [&>div]:items-center [&>div]:gap-1.5 [&_button]:w-auto [&_label]:text-xs [&_label]:text-muted-foreground">
                <Choice
                  label="Редакция"
                  value={String(shown.revision)}
                  disabled={!!draft || busy}
                  options={Array.from({ length: current.revision }, (_, i) => ({
                    id: String(current.revision - i),
                    label: "v" + (current.revision - i),
                  }))}
                  change={(v) => {
                    setError("");
                    show(Number(v));
                  }}
                />
              </div>
            )}
          </div>
          <h2 className="font-serif text-3xl font-normal leading-tight tracking-tight">
            {title || "Бриф задачи"}
          </h2>
          {shown && !isCurrent && (
            <p className="text-xs text-muted-foreground">
              Архивная редакция · текущая v{current?.revision}
            </p>
          )}
          {!!state.activeTeamRevision && shown?.revision !== state.activeTeamRevision && (
            <Button size="sm" variant="link" disabled={!!draft || busy} onClick={() => show(state.activeTeamRevision!)}>
              Открыть выполняемую v{state.activeTeamRevision}
            </Button>
          )}
          {shown && review?.report && draft?.mode !== "full" && (
            <button
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              aria-label={`Перейти к ревью v${review.revision}`}
              onClick={() => reviewBlock.current?.focus()}
            >
              {review.report.verdict === "ready"
                ? "Готов к согласованию"
                : "Нужны правки"}{" "}
              ↓
            </button>
          )}
          {shown && status && (
            <p role="status" className="text-xs text-muted-foreground">
              {status}
            </p>
          )}
          {shown && isCurrent && !draft && !state.execution && !state.teamRun && (
            <Button disabled={busy} onClick={() => action(() => execute(shown.revision))}>
              {shown.brief.team ? "Запустить команду" : "Выполнить бриф"} v{shown.revision}
            </Button>
          )}
          {state.execution && !state.teamRun && (
            <p role="status">{state.execution === "sent" ? "Запрос на выполнение передан в чат" : "Отправка пока не подтверждена. Проверьте очередь треда."}</p>
          )}
        </header>
        {state.teamRun && shown ? <TeamProgress
          key={shown.revision} run={state.teamRun} active={state.teamRun.active ?? isCurrent}
          busy={busy} open={openReviewer}
          resume={() => void action(() => resumeTeam(shown.revision))}
          answer={(stage, attempt, answer) => void action(() => resumeStage(shown.revision, stage, attempt, answer))}
        /> : !!state.progress?.length && <ExecutionStages stages={state.progress} />}

        {draft?.mode === "full" ? (
          <BriefEditor
            brief={draft.brief}
            change={(brief) => setDraft({ ...draft, brief })}
            models={models}
            adrs={adrs}
          />
        ) : shown ? (
          <>
            {(["outcome", "criteria"] as const).map((field) => (
              <BriefDocumentField
                key={field}
                field={field}
                value={
                  draft?.mode === field
                    ? draft.brief[field]
                    : shown.brief[field]
                }
                edit={editable ? () => edit(field) : undefined}
                change={
                  draft?.mode === field
                    ? (value) =>
                        setDraft({
                          ...draft,
                          brief: { ...draft.brief, [field]: value },
                        })
                    : undefined
                }
              />
            ))}

            {review?.fallback && (
              <p role="alert">
                Провайдер сообщил о замене модели на {review.fallback}.
              </p>
            )}
            {review?.detail && <p>{review.detail}</p>}
            {review?.report ? (
              <div
                ref={reviewBlock}
                tabIndex={-1}
                className="scroll-mt-3 rounded-sm focus-visible:outline-ring"
              >
                <BriefReview
                  key={review.id}
                  revision={review.revision}
                  report={review.report}
                  providerId={shown.brief.providerId}
                  model={shown.brief.model}
                  onEditCriteria={editable ? () => edit("criteria") : undefined}
                />
              </div>
            ) : (
              review && (
                <p className="text-xs text-muted-foreground">
                  Запрошена модель {shown.brief.model} ·{" "}
                  {shown.brief.providerId}
                </p>
              )
            )}
            {review?.threadId && (
              <Button
                variant="link"
                size="sm"
                onClick={() => openReviewer(review.threadId!)}
              >
                Открыть тред проверки
              </Button>
            )}
            {canRequest && (
              <div className="space-y-1">
                <Button
                  variant="outline"
                  disabled={
                    busy || !shown.brief.model || !shown.brief.providerId
                  }
                  onClick={() => action(() => request(shown.revision))}
                >
                  Передать на ревью
                </Button>
                {(!shown.brief.model || !shown.brief.providerId) && (
                  <p>Для ревью выберите модель в брифе.</p>
                )}
              </div>
            )}
            {review?.status === "uncertain" && (
              <Button
                disabled={busy}
                onClick={() => action(() => reconcile(shown.revision))}
              >
                Сверить назначение
              </Button>
            )}
            {isCurrent && (!draft || draft.mode === "adrs") && (
              <AdrPicker
                label="Связанные ADR"
                scope={-1}
                brief={draft?.brief ?? shown.brief}
                catalog={adrs}
                change={(brief) =>
                  setDraft({
                    mode: "adrs",
                    revision: draft?.revision ?? shown.revision,
                    brief,
                  })
                }
              />
            )}
            <BriefDetails
              brief={shown.brief}
              revision={shown.revision}
              card={card}
            />
            {changes.length > 0 && (
              <details>
                <summary className="cursor-pointer">
                  Изменения с v{shown.revision - 1}
                </summary>
                {changes.map((c) => (
                  <div key={c.field} className="mt-2">
                    <strong>{c.field}</strong>
                    <p>
                      {JSON.stringify(c.before)} → {JSON.stringify(c.after)}
                    </p>
                  </div>
                ))}
              </details>
            )}
            {editable &&
              review?.report &&
              state.decision !== "unverified" &&
              state.decision !== "pending" && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setError("");
                    void decision(shown.revision).catch((e) =>
                      setError(String(e)),
                    );
                  }}
                >
                  Согласовать v{shown.revision} в чате
                </Button>
              )}
          </>
        ) : (
          <Button onClick={() => edit("full")}>Начать цель</Button>
        )}

        {conflict && current && (
          <div
            role="status"
            className="space-y-2 rounded-md border border-border p-3"
          >
            Уже есть v{current.revision}. Ваш текст сохранён в редакторе.
            <details>
              <summary>Сравнить с текущей редакцией</summary>
              <pre className="whitespace-pre-wrap">
                {JSON.stringify(current.brief, null, 2)}
              </pre>
            </details>
            <Button size="sm" variant="outline" onClick={rebaseDraft}>
              Применить мой черновик поверх v{current.revision}
            </Button>
          </div>
        )}
      </article>
      {(shown || draft) && (
        <footer className="sticky bottom-0 z-10 shrink-0 space-y-1 border-t border-border bg-background px-3 py-2">
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {draft ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraft(null);
                    setError("");
                  }}
                >
                  Отмена
                </Button>
                <Button
                  size="sm"
                  disabled={
                    busy ||
                    conflict ||
                    !briefSchema.safeParse(draft.brief).success
                  }
                  onClick={saveDraft}
                >
                  Сохранить
                </Button>
              </>
            ) : (
              <>
                {discuss}
                {editable && (
                  <Button
                    size="sm"
                    className="flex-1"
                    onClick={() => edit("full")}
                  >
                    Изменить бриф
                  </Button>
                )}
              </>
            )}
          </div>
        </footer>
      )}
    </section>
  );
}
