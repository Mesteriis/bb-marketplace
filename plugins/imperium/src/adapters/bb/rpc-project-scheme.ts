import { z } from "zod";
import { placeSchemeScene, readSchemeVariant } from "../../core/application/view/project-scheme.ts";
import { checkedId } from "../../core/application/transports/actor-resolution.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { ownerPanelAllowed, permitted } from "./panel-permissions.ts";
import type { RpcMethod } from "./panel.ts";
import { createSchemeLayout } from "./scheme-layout.ts";

const input = z.strictObject({
  projectId: z.string().refine(value => checkedId(value) !== undefined),
  selection: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("block"), id: z.string().min(1) }),
    z.strictObject({ kind: z.literal("unassigned") }),
  ]).optional(),
  includeTests: z.boolean().default(false),
  variant: z.strictObject({
    kind: z.enum(["proposed", "difference"]),
    runId: z.string().refine(value => checkedId(value) !== undefined),
  }).optional(),
});
const missing = { ok: false, code: "not_found" } as const;

export function projectSchemeRpc(context: TransportsContext): RpcMethod {
  const { storage: { uow } } = context;
  const layout = createSchemeLayout();
  context.bb.onDispose(() => layout.dispose());
  return async (raw, signal) => {
    const parsed = input.safeParse(raw);
    if (!parsed.success) return { ok: false, code: "invalid_input" };
    const { projectId: project, selection, includeTests, variant } = parsed.data;
    const allowed = (reader: SqlReader) => permitted(context, reader, "projects.list", ["campaign.view"], { project });
    const result = uow.read(reader => allowed(reader) ? readSchemeVariant(reader, uow, project, selection, includeTests, variant) : undefined);
    if (result === undefined) return missing;
    const { scene, ...choices } = result;
    const view = await placeSchemeScene(scene, layout, signal);
    if (signal?.aborted || context.stopping()) return { ok: false, code: "storage_unavailable" };
    return uow.read(reader => allowed(reader) ? { ok: true, value: {
      ...view, ...choices, editable: ownerPanelAllowed(context, reader, "projects.map", "project.bind", { project }),
    } } : missing);
  };
}
