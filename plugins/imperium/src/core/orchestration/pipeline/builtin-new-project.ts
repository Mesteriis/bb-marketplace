// Этап 4: обсуждение нового проекта, от опроса до выбора владельца.
import type { ModelFamily } from "./builtin-development.ts";
import type { ModelRef, PipelineDefinition, StageRole, WorkStage } from "./types.ts";

const AUTHORS = ["task.view", "workspace.write", "command.run", "result.report", "task.update", "review.request"] as const;
const role = <Id extends string>(id: Id, name: string, permissions: readonly string[] = AUTHORS) =>
  ({ id, name, department: "mechanicus", permissions });

const staff = role("imperium-staff", "Штаб-аналитик");
const product = role("imperium-product", "Продуктовый аналитик");
const code = role("imperium-code", "Кодовый аналитик");
const tech = role("imperium-tech", "Технический аналитик");
const scout = role("imperium-scout", "Разведчик");
const opponent = role("imperium-opponent", "Оппонент", ["task.view", "result.report"]);
export const NEW_PROJECT_ROLES = [staff, product, code, tech, scout, opponent];
export const NEW_PROJECT_TITLE = "Новый проект";
export const RESEARCH_LABEL = "Анализ";

const file = (name: string) => `docs/imperium/{run}/${name}`;
type Given = Pick<WorkStage, "key" | "title" | "kind" | "roles"> & Partial<WorkStage>;
const work = (stage: Given): WorkStage => ({
  permissionMode: "accept-edits", parallel: 1, verify: [], waitOwner: false, returns: 1, cardMinutes: 10, ...stage,
});

export function newProjectPipeline(model: (family: ModelFamily) => ModelRef) {
  const seat = ({ id }: (typeof NEW_PROJECT_ROLES)[number], family: ModelFamily = "sonnet"): StageRole =>
    ({ role: id, model: model(family) });
  const staffSeat = seat(staff);
  const scoutSeat = seat(scout);
  const definition: PipelineDefinition = {
    stages: [
      work({ key: "np-questions", title: "Опрос", kind: "agent", roles: [staffSeat], produces: file("questions.md"), waitOwner: true }),
      work({ key: "np-plan", title: "План исследования", kind: "plan", roles: [staffSeat], produces: file("plan.json") }),
      work({ key: "np-analysis", title: RESEARCH_LABEL, kind: "fanout", roles: [seat(product, "haiku"), seat(code), seat(tech), scoutSeat], parallel: 3, verify: [{ kind: "commands" }] }),
      work({ key: "np-compare", title: "Сравнение", kind: "agent", roles: [staffSeat], produces: file("compare.md") }),
      work({ key: "np-trial", title: "Проба", kind: "agent", roles: [scoutSeat], produces: file("trial.md") }),
      work({ key: "np-proposal", title: "Предложение", kind: "agent", roles: [staffSeat], produces: file("brief.md"), verify: [{ kind: "commands" }] }),
      work({ key: "np-dispute", title: "Спор", kind: "agent", roles: [seat(opponent, "opus")] }),
      { key: "np-choice", title: "Выбор", kind: "owner", decision: "new-project", produces: file("RESULT.md") },
    ],
    limits: { cards: 16, runHours: 2 },
  };
  return { id: "new-project", name: NEW_PROJECT_TITLE, definition };
}
