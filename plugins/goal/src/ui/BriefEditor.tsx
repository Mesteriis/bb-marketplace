import React, { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { type Brief, type Pin } from "../core/brief";
import { Choice, type Option } from "./Choice";
import { AdrPicker } from "./AdrPicker";

export const fields = {
  outcome: "Ожидаемый результат",
  scope: "Границы",
  assumptions: "Допущения",
  criteria: "Критерии готовности",
  questions: "Открытые вопросы",
} as const;
export type Catalog = (
  providerId?: string,
) => Promise<{ providers: Option[]; models: Option[] }>;
export function BriefEditor({
  brief,
  change,
  models,
  adrs,
}: {
  brief: Brief;
  change: (v: Brief) => void;
  models: Catalog;
  adrs: () => Promise<Pin[]>;
}) {
  const [scope, setScope] = useState(-1),
    [catalog, setCatalog] = useState<{ providers: Option[]; models: Option[] }>(
      { providers: [], models: [] },
    );
  const [loadError, setLoadError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const lastModels = useRef(models);
  lastModels.current = models;
  useEffect(() => {
    let active = true;
    setLoadError("");
    setCatalog((prev) => ({ ...prev, models: [] }));
    lastModels.current(brief.providerId || undefined).then(
      (v) => {
        if (active) setCatalog(v);
      },
      (e) => {
        if (active) setLoadError(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [brief.providerId, attempt]);
  const at = scope < brief.stages.length ? scope : -1;
  return (
    <div className="space-y-3">
      {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
        <label key={k} className="block text-sm">
          {fields[k]}
          <textarea
            className="block min-h-14 w-full rounded-md border border-input bg-background p-2 text-foreground"
            maxLength={8000}
            value={brief[k]}
            onChange={(e) => change({ ...brief, [k]: e.target.value })}
          />
        </label>
      ))}
      <fieldset>
        <legend>Этапы</legend>
        {brief.stages.map((s, i) => (
          <div key={i} className="flex items-center gap-1">
            <Input
              aria-label={`Название этапа ${i + 1}`}
              value={s.name}
              onChange={(e) =>
                change({
                  ...brief,
                  stages: brief.stages.map((row, n) =>
                    n === i ? { ...row, name: e.target.value } : row,
                  ),
                })
              }
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Убрать этап ${i + 1}`}
              onClick={() => {
                setScope(-1);
                change({
                  ...brief,
                  stages: brief.stages.filter((_, n) => n !== i),
                });
              }}
            >
              Убрать
            </Button>
          </div>
        ))}
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            change({
              ...brief,
              stages: [...brief.stages, { name: "", adrs: [] }],
            })
          }
        >
          Добавить этап
        </Button>
      </fieldset>
      <Choice
        label="Область действия ADR"
        value={String(at)}
        change={(s) => setScope(Number(s))}
        options={[
          { id: "-1", label: "Вся цель" },
          ...brief.stages.map((s, i) => ({
            id: String(i),
            label: s.name || `Этап ${i + 1}`,
          })),
        ]}
      />
      <AdrPicker brief={brief} change={change} scope={at} catalog={adrs} />
      <fieldset>
        <legend>Обязательные проверки</legend>
        {[
          "Тесты",
          "Сборка",
          "Ревью",
          "Проверка интерфейса",
          ...brief.checks.filter(
            (c) =>
              !["Тесты", "Сборка", "Ревью", "Проверка интерфейса"].includes(c),
          ),
        ].map((c) => (
          <label key={c} className="flex items-center gap-2">
            <Checkbox
              checked={brief.checks.includes(c)}
              onCheckedChange={(v) =>
                change({
                  ...brief,
                  checks:
                    v === true
                      ? [...brief.checks, c]
                      : brief.checks.filter((s) => s !== c),
                })
              }
            />
            {c}
          </label>
        ))}
      </fieldset>
      <Choice
        label="Провайдер ревью"
        value={brief.providerId}
        options={catalog.providers}
        change={(id) => change({ ...brief, providerId: id, model: "" })}
      />
      <Choice
        label="Модель ревью"
        value={brief.model}
        options={brief.providerId ? catalog.models : []}
        disabled={!brief.providerId}
        change={(id) => change({ ...brief, model: id })}
      />
      {loadError && (
        <p role="alert">
          {loadError}{" "}
          <button onClick={() => setAttempt((n) => n + 1)}>
            Повторить загрузку моделей
          </button>
        </p>
      )}
    </div>
  );
}
