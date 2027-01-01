// К1 (T1575, design.md §2): конвейер «Разработка» данными. Правится и копируется как любой другой: в коде нет ни его
// стадий, ни их порядка. Роли — с постоянными идентификаторами; в хранилище их ставит `seed.ts`.
import type { ModelRef, PipelineDefinition, StageRole, VerifyStep, WorkStage } from "./types.ts";
import { ARCHITECT_ROLE } from "./scheme-design.ts";

/** Семейство модели; точную версию называет каталог узла — см. `seed.ts`. */
export type ModelFamily = "sonnet" | "opus" | "haiku";
export const DEVELOPMENT_TITLE = "Разработка";
export const LIVE_ACCEPTOR_ROLE = "imperium-acceptor";

const AUTHOR = ["task.view", "workspace.write", "command.run", "result.report", "task.update", "review.request"] as const;
/** Ведомство и права названы явным перечнем, а не всем шаблоном: ревьюеру не нужны ни запись, ни команды. */
const role = <Id extends string>(id: Id, name: string, permissions: readonly string[] = AUTHOR) => ({ id, name, department: "mechanicus", permissions });

export const DEVELOPMENT_ROLES = [
  role("imperium-analyst", "Аналитик"),
  role("imperium-architect", "Архитектор"),
  role("imperium-lead", "Техлид"),
  role("imperium-developer", "Разработчик"),
  role("imperium-reviewer", "Ревьюер", ["task.view", "review.verify", "result.report", "task.update", "review.request"]),
  role("imperium-tester", "Тестировщик", [...AUTHOR, "review.verify"]),
  role(LIVE_ACCEPTOR_ROLE, "Приёмщик", ["task.view", "result.report"]),
];
type RoleId = "imperium-analyst" | "imperium-architect" | "imperium-lead" | "imperium-developer" | "imperium-reviewer" | "imperium-tester";

const file = (name: string): string => `docs/imperium/{run}/${name}`;

type Given = Pick<WorkStage, "key" | "title" | "kind" | "roles" | "verify"> & Partial<WorkStage>;
const work = (stage: Given): WorkStage => ({ permissionMode: "full", parallel: 1, waitOwner: false, returns: 3, cardMinutes: 60, ...stage });

/** Не меняет настройку живой приёмки при обновлении остальных встроенных стадий. */
export function withPinnedOwnerLive(next: PipelineDefinition, current: PipelineDefinition): PipelineDefinition {
  return { ...next, stages: next.stages.map(stage => {
    if (stage.kind !== "owner") return stage;
    const { live: _, ...rest } = stage;
    const previous = current.stages.find(item => item.kind === "owner" && item.key === stage.key);
    return previous?.kind === "owner" && previous.live ? { ...rest, live: previous.live } : rest;
  }) };
}

/** Стадии «Разработки» на моделях, которые назвал вызывающий. */
export function developmentPipeline(model: (family: ModelFamily) => ModelRef) {
  const author = (role: RoleId): StageRole => ({ role, model: model("sonnet") });
  const review: VerifyStep = { kind: "agent", role: "imperium-reviewer" satisfies RoleId, model: model("opus") };
  const trial: VerifyStep = { kind: "agent", role: "imperium-tester" satisfies RoleId, model: model("haiku") };
  const commands: VerifyStep = { kind: "commands" };
  const quality: VerifyStep = { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: { go: { complexity: 15 } } };
  const definition: PipelineDefinition = {
    stages: [
      work({ key: "dev-requirements", title: "Требования", kind: "agent", roles: [author("imperium-analyst")], produces: file("requirements.md"), verify: [review] }),
      work({ key: "dev-architecture", title: "Архитектура", kind: "agent", roles: [author(ARCHITECT_ROLE)], produces: file("design.md"), verify: [review] }),
      work({ key: "dev-plan", title: "План работ", kind: "plan", roles: [author("imperium-lead")], produces: file("plan.json"), verify: [review] }),
      // Команды дважды: тестировщик может добавить тесты.
      work({ key: "dev-build", title: "Исполнение", kind: "fanout", roles: [author("imperium-developer"), author("imperium-tester")], parallel: 5, verify: [commands, quality, review, trial, commands] }),
      { key: "dev-acceptance", title: "Приёмка", kind: "owner", produces: file("RESULT.md"),
        live: { role: LIVE_ACCEPTOR_ROLE, model: model("haiku"), returns: 2, cardMinutes: 30 } },
    ],
    limits: { cards: 40, runHours: 12 },
  };
  return { id: "development", name: DEVELOPMENT_TITLE, definition };
}
