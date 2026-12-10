import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { type Brief, type Pin } from "../core/brief";
import { Choice } from "./Choice";
import { ModelChoice, type Catalog } from "./ModelChoice";
import { StageEditor } from "./StageEditor";
import { AdrPicker } from "./AdrPicker";

export const fields = {
  outcome: "Ожидаемый результат",
  scope: "Границы",
  assumptions: "Допущения",
  criteria: "Критерии готовности",
  questions: "Открытые вопросы",
} as const;
export type { Catalog } from "./ModelChoice";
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
  const [scope, setScope] = useState(-1);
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
      <fieldset className="space-y-2">
        <legend>Исполнение</legend>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={!!brief.team}
            onCheckedChange={(checked) => {
              if (checked === true) {
                change({ ...brief, team: {
                  worker: { providerId: "", model: "" }, reviewer: { providerId: "", model: "" },
                } });
              } else {
                const { team: _team, ...single } = brief;
                change(single);
              }
            }}
          />
          Команда по этапам
        </label>
        {brief.team && (
          <>
            <ModelChoice
              role="исполнителя"
              selected={brief.team.worker}
              load={models}
              change={(worker) =>
                change({ ...brief, team: { ...brief.team!, worker } })
              }
            />
            <ModelChoice
              role="ревьюера этапа"
              selected={brief.team.reviewer}
              load={models}
              change={(reviewer) =>
                change({ ...brief, team: { ...brief.team!, reviewer } })
              }
            />
            <p className="text-xs text-muted-foreground">
              Финальную приёмку проводит модель главного треда.
            </p>
          </>
        )}
      </fieldset>
      <StageEditor
        stages={brief.stages}
        team={!!brief.team}
        change={(stages) => change({ ...brief, stages })}
        onRemove={() => setScope(-1)}
      />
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
      <ModelChoice
        role="ревью брифа"
        selected={brief}
        load={models}
        change={(selection) => change({ ...brief, ...selection })}
      />
    </div>
  );
}
