export const CHOICES = ["use", "fork", "absorb", "own", "decline"] as const;

export interface Choice {
  readonly choice: (typeof CHOICES)[number];
  readonly shown_head: string;
  readonly note?: string | undefined;
  readonly source?: string | undefined;
  readonly integrate?: boolean | undefined;
}

export const CHOICE_LABELS: Readonly<Record<Choice["choice"], string>> = {
  use: "Готовое", fork: "Форк", absorb: "Поглощение", own: "Своё", decline: "Отказ от идеи",
};

export interface ChoiceMaterial {
  readonly brief: string;
  readonly objections: readonly string[];
}

export function recommendation(brief: string) {
  const lines = brief.split(/\r?\n/u);
  const field = (name: string) => lines.find((line) => line.startsWith(name))?.slice(name.length).trim() ?? "";
  const rejected = lines.flatMap((line) => /^Отклонено:\s+(.+ — .+)$/u.exec(line)?.[1] ?? []);
  return { candidate: field("Кандидат:"), source: field("Источник:"), weakSpot: field("Слабое место:"), rejected };
}

function sourceOf(choice: Choice, recommendedSource: string): string {
  return choice.source ?? (["use", "absorb"].includes(choice.choice) ? recommendedSource : "");
}

function rejections(choice: Choice, seen: ReturnType<typeof recommendation>, source: string): string[] {
  const split = ["own", "decline"].includes(choice.choice) || (!!source && !!seen.source && source !== seen.source);
  const reasons = seen.rejected.map((line) => `Отклонено ${line}`);
  const named = seen.rejected.some((line) => line.startsWith(`${seen.candidate} — `));
  if (split && seen.candidate && !named) reasons.push(`Отклонено ${seen.candidate} — ${choice.note?.trim() || "владелец выбрал другой способ"}`);
  return reasons;
}

function choiceLines(choice: Choice, material: ChoiceMaterial): string[] {
  const seen = recommendation(material.brief);
  const source = sourceOf(choice, seen.source);
  const proposed = choice.choice === "absorb" || (choice.choice === "use" && choice.integrate === true);
  const sourceLabel = proposed && choice.source === undefined ? "Источник, предложенный Штабом" : "Источник";
  return [
    `Способ: ${CHOICE_LABELS[choice.choice]}`,
    ...(source ? [`${sourceLabel}: ${source}`] : []),
    ...(choice.note?.trim() ? [`Замечание владельца: ${choice.note.trim()}`] : []),
    ...rejections(choice, seen, source),
  ];
}

const objectionsOf = (material: ChoiceMaterial): string[] =>
  material.objections.length === 0 ? [] : ["", "## Возражения", ...material.objections.map((line) => `- ${line}`)];

export function developmentBrief(id: string, choice: Choice, material: ChoiceMaterial, title?: string): string {
  const label = title?.replace(/\s+/gu, " ").trim().replace(/[\\\[\]]/gu, "\\$&") || `заявка ${id}`;
  return [
    `Обсуждение: [${label}](#run-${id}).`,
    "При расхождении с материалами обсуждения действует решение владельца.",
    "", ...choiceLines(choice, material), "", material.brief.trim(), ...objectionsOf(material),
  ].join("\n");
}

export function chosenResult(result: string, choice: Choice, material: ChoiceMaterial): string {
  const instruction = choice.choice === "use" && choice.integrate !== true
    ? ["", "## Подключение", "Используйте выбранный источник. При подключении сверьте сценарий и ограничения из материалов обсуждения.", "", material.brief.trim()]
    : [];
  return [result.trimEnd(), "", "## Решение владельца", "", ...choiceLines(choice, material),
    ...instruction, ...objectionsOf(material), ""].join("\n");
}
