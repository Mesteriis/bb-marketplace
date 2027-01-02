import { z } from "zod";
import { checkedId } from "../../core/application/transports/actor-resolution.ts";
import { PassportCommand, passportRunInput } from "../../core/domain/project-passport.ts";
import { readPassport, savePassport } from "../../core/storage/project-passport.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { RpcMethod } from "./panel.ts";
import { ownerPanelAllowed, permitted, transferOwner } from "./panel-permissions.ts";

const View = z.strictObject({ projectId: z.string().refine(value => checkedId(value) !== undefined) });
const Set = View.extend({ check: PassportCommand.nullable().optional(), checkOff: z.boolean().optional(), run: passportRunInput.nullable().optional() })
  .refine(({ check, checkOff, run }) => check !== undefined || checkOff !== undefined || run !== undefined);
const fail = (code: string) => ({ ok: false as const, code });
const success = <T>(value: T) => ({ ok: true as const, value });

export function projectPassportRpc(context: TransportsContext): Record<"view.project.passport" | "project.passport.set", RpcMethod> {
  const { uow } = context.storage;
  return {
    "view.project.passport": raw => {
      const parsed = View.safeParse(raw);
      if (!parsed.success) return fail("invalid_input");
      const { projectId } = parsed.data;
      return uow.read(reader => transferOwner(context, reader) && permitted(context, reader, "view.project.passport", ["campaign.view"], { project: projectId })
        && reader.get("SELECT 1 FROM project WHERE id=?", [projectId]) ? success(readPassport(reader, projectId)) : fail("not_found"));
    },
    "project.passport.set": (raw, signal) => {
      const parsed = Set.safeParse(raw);
      if (!parsed.success) return fail("invalid_input");
      if (context.stopping() || signal?.aborted) return fail("storage_unavailable");
      const { projectId, check, checkOff, run } = parsed.data;
      const saved = uow.run(tx => {
        if (!ownerPanelAllowed(context, tx, "project.passport.set", "project.bind", { project: projectId })) return fail("permission_denied");
        const actor = transferOwner(context, tx);
        if (!actor) return fail("permission_denied");
        if (!tx.get("SELECT 1 FROM project WHERE id=?", [projectId])) return fail("not_found");
        savePassport(tx, projectId, {
          ...(check === undefined ? {} : { check: check === null ? null : { command: check, source: "Владелец", by: "owner" } }),
          ...(checkOff === undefined ? {} : { checkOff }),
          ...(run === undefined ? {} : { run: run === null ? null : { ...run, by: "owner" } }),
        }, actor, context.clock.now());
        return success(readPassport(tx, projectId));
      }, { immediate: true });
      return saved.ok ? saved.value : fail(saved.error.code);
    },
  };
}
