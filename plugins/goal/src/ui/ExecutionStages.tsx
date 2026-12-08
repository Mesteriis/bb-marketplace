import type { View } from "../core/view";

export function ExecutionStages({ stages }: { stages: NonNullable<View["progress"]> }) {
  return (
    <section aria-label="Выполнение брифа" className="space-y-2">
      <h3 className="font-semibold">Выполнение брифа · {stages.filter(s => s.verdict === "approve").length}/{stages.length}</h3>
      <ol className="space-y-2">
        {stages.map(s => (
          <li key={s.stage} className="rounded-md border border-border p-3">
            <strong>{s.stage}. {s.name}</strong>
            <p className="text-muted-foreground">{s.verdict ? ({
              approve: "Проверка пройдена", rework: "На доработке", escalate: "Нужен ответ в чате",
            })[s.verdict] + " · попытка " + s.attempt : "Ожидает проверки"}</p>
            {s.evidence && <p className="whitespace-pre-wrap">{s.evidence}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
