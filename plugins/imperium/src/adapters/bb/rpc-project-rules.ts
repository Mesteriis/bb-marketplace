import { randomUUID } from "node:crypto";
import { z } from "zod";
import { checkedId } from "../../core/application/transports/actor-resolution.ts";
import { PassportCommand } from "../../core/domain/project-passport.ts";
import { ruleText } from "../../core/domain/project-rule.ts";
import { readProjectRules, saveProjectRule } from "../../core/storage/project-rules.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { RpcMethod } from "./panel.ts";
import { ownerPanelAllowed, permitted, transferOwner } from "./panel-permissions.ts";

const Id = z.string().refine(value => checkedId(value) !== undefined);
const View = z.strictObject({ projectId: Id });
const content = { text: ruleText, command: PassportCommand.optional() };
const current = { id: Id, rev: z.int().positive() };
const proposed = { id: Id, hash: z.string().regex(/^[a-f0-9]{64}$/u) };
const Set = z.discriminatedUnion("action", [
  View.extend({ action: z.literal("add"), ...content }),
  View.extend({ action: z.literal("edit"), ...current, ...content }),
  View.extend({ action: z.literal("remove"), ...current }),
  View.extend({ action: z.literal("accept"), ...proposed }),
  View.extend({ action: z.literal("dismiss"), ...proposed }),
]);
const fail = (code: string) => ({ ok: false as const, code });
const success = <T>(value: T) => ({ ok: true as const, value });

export function projectRulesRpc(context: TransportsContext): Record<"view.project.rules" | "project.rule.save", RpcMethod> {
  const { uow } = context.storage;
  return {
    "view.project.rules": raw => {
      const parsed = View.safeParse(raw);
      if (!parsed.success) return fail("invalid_input");
      const { projectId } = parsed.data;
      return uow.read(reader => transferOwner(context, reader) && permitted(context, reader, "view.project.rules", ["campaign.view"], { project: projectId })
        && reader.get("SELECT 1 FROM project WHERE id=?", [projectId]) ? success(readProjectRules(reader, projectId)) : fail("not_found"));
    },
    "project.rule.save": (raw, signal) => {
      const parsed = Set.safeParse(raw);
      if (!parsed.success) return fail("invalid_input");
      if (context.stopping() || signal?.aborted) return fail("storage_unavailable");
      const { projectId, ...edit } = parsed.data;
      const saved = uow.run(tx => {
        if (!ownerPanelAllowed(context, tx, "project.rule.save", "project.bind", { project: projectId })
          || !transferOwner(context, tx)) return fail("permission_denied");
        if (!tx.get("SELECT 1 FROM project WHERE id=?", [projectId])) return fail("not_found");
        const rejected = saveProjectRule(tx, projectId, edit, randomUUID);
        return rejected ? fail(rejected) : success(readProjectRules(tx, projectId));
      }, { immediate: true });
      return saved.ok ? saved.value : fail(saved.error.code);
    },
  };
}
