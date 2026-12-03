import { useCallback } from "react";
import { z } from "zod";
import { target } from "../../../core/time/contract.ts";
import { jiraNotice } from "../jira/contract.ts";
import { LedgerWorkScreen } from "../work-screen/index.tsx";
import type { LedgerWorkScreenProps } from "../work-screen/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const targets = z.array(z.object({ target }));
const catalog = z.object({
  targets, meetings: z.array(z.object({ id: z.string(), title: z.string(), startedAt: z.iso.datetime().optional() })),
  jiraUnavailable: z.boolean(), jiraNotices: z.array(jiraNotice).optional(), runningTimer: z.object({ id: z.string(), startedAt: z.string() }).optional(),
});

export function ConnectedWork({ call, screen, clientSelected, ...props }: LedgerWorkScreenProps & Pick<LedgerScreenProps, "call"> & {
  clientSelected: boolean;
}) {
  const { data } = useFinanceData(async () => props.rights.time ? catalog.parse(await call("workspace.time", {})) : undefined);
  const loaded = data.status === "ready" ? data.value : undefined;
  const resolveTargets = useCallback(async (taskId: string, startedAt?: string) => {
    const result = await call("workspace.time", { taskId, ...(startedAt && { startedAt }) });
    return z.object({ targets }).parse(result).targets.map(row => row.target);
  }, [call]);

  return <LedgerWorkScreen {...loaded} {...props} screen={screen} resolveTargets={resolveTargets} targets={props.targets ?? loaded?.targets}
      runningTimer={clientSelected ? undefined : props.runningTimer ?? loaded?.runningTimer} />;
}
