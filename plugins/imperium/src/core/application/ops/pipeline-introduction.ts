import { z } from "zod";
import { saveIntroductionWishes } from "../../storage/pipeline-introduction.ts";
import { runningCommand } from "../handler-context.ts";
import type { OperationContext } from "../registry.ts";
import { IntroductionStartError, type IntroductionOptions, type Inventory, wishLines } from "../../domain/introduction.ts";
import { composingScheme } from "../../storage/project-scheme.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { acceptInitialCampaignContract, type ContractTransitions } from "./campaign.ts";
import { reject, rejectTemporary } from "./codes.ts";
import type { RolePair } from "./pipeline-profiles.ts";
import { ownNodeOf } from "./roster.ts";

interface IntroductionStartInput {
  readonly projectId: string;
  readonly bindingId?: string;
  readonly sourceKey?: string;
  readonly map: boolean;
  readonly scheme?: boolean;
  readonly review: boolean;
  readonly inventory: Inventory;
  readonly owner: string;
  readonly now: number;
}

/** Порт работает в транзакции той же допущенной команды владельца, которая привязывает проект. */
interface IntroductionStartDeps {
  readonly bootId: () => string | undefined;
  readonly maskWish: (wish: string) => string;
  readonly startRun: (tx: Tx, input: { projectId: string; options: IntroductionOptions & { inventory: Inventory }; now: number; by: string },
    prepare: (runId: string) => void) => string;
  readonly profiles: (bootId: string, ctx: OperationContext, runId: string) => RolePair | null;
  readonly contract: ContractTransitions;
}

export function introductionStarter(deps: IntroductionStartDeps) {
  return {
    start(tx: Tx, input: IntroductionStartInput): string {
      const bootId = deps.bootId();
      const ctx = runningCommand(tx);
      if (bootId === undefined || ctx?.envelope.name !== "project.introduce" || ctx.actor.kind !== "user" ||
          ctx.actor.id !== input.owner || ctx.now !== input.now) return rejectTemporary("introduction_unavailable");
      const { projectId, map, review, inventory, owner, now } = input;
      if (input.scheme && composingScheme(tx, projectId)) return reject("scheme_already_running");
      const wishes = z.object({ wishes: z.array(z.string()) }).safeParse(ctx.envelope.payload).data?.wishes ?? [];
      try {
        const options = { map, review, commit: inventory.commit, inventory,
          ...(input.scheme ? { scheme: true } : {}),
          ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
          ...(input.sourceKey === undefined ? {} : { sourceKey: input.sourceKey }),
        };
        return deps.startRun(tx, { projectId, options, now, by: owner }, runId => {
          const goal = "Описать существующий проект по закреплённому коммиту в пределах выбранных стадий.";
          acceptInitialCampaignContract(ctx, { nodeId: ownNodeOf(ctx), contract: deps.contract }, runId, {
            basis: "Владелец добавил существующий проект",
            contract: {
              purpose: goal, scenarios: ["Разметка проекта и сдача отчётов выбранных стадий."], configurations: [],
              delivery: "Отчёты в ветке заявки.", authority: "Владелец проекта.",
              exclusions: ["Правки проекта, запуск его кода и обращения к сети."], acceptance: ["Отчёты относятся к закреплённому коммиту."],
            },
            requirement: { code: "R-1", text: goal },
          });
          const lines = wishLines(wishes).filter(Boolean).map(deps.maskWish);
          saveIntroductionWishes(tx, runId, lines, now, owner);
          const missing = deps.profiles(bootId, ctx, runId);
          if (missing !== null) reject("profile_unavailable", { role: missing.role, model: missing.model.model_id });
        });
      } catch (error) {
        if (error instanceof IntroductionStartError && error.code === "inventory_too_large") return reject(error.code);
        if (error instanceof IntroductionStartError) return rejectTemporary(error.code);
        throw error;
      }
    },
  };
}
