import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { View } from "../core/view";

type Run = NonNullable<View["teamRun"]>;

const stageStatus = {
  waiting: "В очереди",
  working: "В работе",
  reviewing: "На проверке",
  rework: "На доработке",
  approved: "Проверка пройдена",
  escalated: "Нужно решение",
};
const finalStatus = {
  waiting: "Ожидает проверки этапов",
  ready: "Готово к приёмке в главном треде",
  accepted: "Работа принята",
  escalated: "Нужно решение в главном треде",
};

function StageAnswer({
  stage,
  busy,
  submit,
}: {
  stage: number;
  busy: boolean;
  submit: (answer: string) => void;
}) {
  const [answer, setAnswer] = useState("");
  return (
    <div className="mt-2 space-y-1">
      <label className="block text-sm">
        Решение по этапу {stage}
        <textarea
          className="block w-full rounded-md border border-input bg-background p-2"
          rows={2}
          maxLength={4000}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
        />
      </label>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || !answer.trim()}
        onClick={() => submit(answer.trim())}
      >
        Вернуть этап в работу
      </Button>
    </div>
  );
}

export function TeamProgress({
  run,
  active,
  busy,
  open,
  resume,
  answer,
}: {
  run: Run;
  active: boolean;
  busy: boolean;
  open: (id: string) => void;
  resume: () => void;
  answer: (stage: number, attempt: number, text: string) => void;
}) {
  return (
    <section aria-label="Команда по этапам" className="space-y-2">
      <h3 className="font-semibold">
        Команда · принято{" "}
        {run.stages.filter((s) => s.state === "approved").length} из{" "}
        {run.stages.length}
      </h3>
      <ol className="space-y-2">
        {run.stages.map((s) => (
          <li key={s.stage} className="rounded-md border border-border p-3">
            <strong>
              {s.stage}. {s.name}
            </strong>
            <p className="text-muted-foreground">
              {s.sourceRevision
                ? "Принято в v" + s.sourceRevision
                : stageStatus[s.state]}
              {s.attempt > 0 && " · попытка " + s.attempt}
            </p>
            {s.evidence && <p className="whitespace-pre-wrap">{s.evidence}</p>}
            <div className="flex flex-wrap gap-2">
              {s.workerThreadId && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => open(s.workerThreadId!)}
                >
                  Тред исполнителя
                </Button>
              )}
              {s.reviewerThreadId && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => open(s.reviewerThreadId!)}
                >
                  Тред ревьюера
                </Button>
              )}
            </div>
            {active && s.state === "escalated" && (
              <StageAnswer
                key={s.attempt}
                stage={s.stage}
                busy={busy}
                submit={(text) => answer(s.stage, s.attempt, text)}
              />
            )}
          </li>
        ))}
      </ol>
      <h4 className="font-semibold">Финальная приёмка</h4>
      <p>{finalStatus[run.final]}</p>
      {run.evidence && <p className="whitespace-pre-wrap">{run.evidence}</p>}
      {run.issue && (
        <div className="space-y-1">
          <p role="alert">{run.issue}</p>
          {active && (
            <>
              <p className="text-xs text-muted-foreground">
                Проверьте доставку в треде. При повторе сообщение может прийти
                ещё раз.
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={resume}
              >
                Сверить и продолжить
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
