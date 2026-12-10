import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Brief } from "../core/brief";

type Stages = Brief["stages"];

// Keep surviving prerequisites when a stage in the middle of a chain is removed.
function removeStage(stages: Stages, stage: number): Stages {
  const predecessors = stages[stage - 1].dependsOn ?? [];
  return stages
    .filter((_, i) => i + 1 !== stage)
    .map((remaining) => {
      if (!remaining.dependsOn?.length) return remaining;
      const dependencies = remaining.dependsOn.flatMap((id) =>
        id === stage ? predecessors : [id],
      );
      const renumbered = dependencies.map((id) => (id > stage ? id - 1 : id));
      return {
        ...remaining,
        dependsOn: [...new Set(renumbered)].sort((a, b) => a - b),
      };
    });
}

export function StageEditor({
  stages,
  team,
  change,
  onRemove,
}: {
  stages: Stages;
  team: boolean;
  change: (stages: Stages) => void;
  onRemove: () => void;
}) {
  const update = (index: number, patch: Partial<Stages[number]>) =>
    change(stages.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  return (
    <fieldset className="space-y-2">
      <legend>Этапы</legend>
      {team && (
        <p className="text-xs text-muted-foreground">
          Независимые этапы запускаются параллельно. Для зависимых выберите,
          какие этапы должны пройти проверку первыми.
        </p>
      )}
      {stages.map((s, i) => (
        <div key={i}>
          <div className="flex items-center gap-1">
            {team && <span aria-hidden="true" className="shrink-0 whitespace-nowrap">{i + 1}.</span>}
            <Input
              aria-label={`Название этапа ${i + 1}`}
              value={s.name}
              maxLength={256}
              onChange={(e) => update(i, { name: e.target.value })}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Убрать этап ${i + 1}`}
              onClick={() => {
                onRemove();
                change(removeStage(stages, i + 1));
              }}
            >
              Убрать
            </Button>
          </div>
          {team && i > 0 && (
            <details className="px-1 text-xs">
              <summary className="cursor-pointer py-1">
                {s.dependsOn?.length
                  ? "После этапов " + s.dependsOn.join(", ")
                  : "Без зависимостей"}
              </summary>
              <fieldset>
                <legend className="sr-only">
                  Предшественники этапа {i + 1}
                </legend>
                {stages.slice(0, i).map((candidate, j) => {
                  const deps = s.dependsOn ?? [];
                  return (
                    <label key={j} className="flex items-center gap-2 py-0.5">
                      <input
                        type="checkbox"
                        checked={deps.includes(j + 1)}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...deps, j + 1].sort((a, b) => a - b)
                            : deps.filter((id) => id !== j + 1);
                          update(i, { dependsOn: next });
                        }}
                      />
                      {j + 1}. {candidate.name || "Без названия"}
                    </label>
                  );
                })}
              </fieldset>
            </details>
          )}
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        disabled={stages.length >= 32}
        onClick={() => change([...stages, { name: "", adrs: [] }])}
      >
        Добавить этап
      </Button>
    </fieldset>
  );
}
