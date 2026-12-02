import { useCallback, useState } from "react";
import { z } from "zod";
import { target } from "../../../core/time/contract.ts";
import { LedgerWorkScreen } from "../work-screen/index.tsx";
import type { LedgerWorkScreenProps } from "../work-screen/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const targets = z.array(z.object({ target }));
const catalog = z.object({
  targets, meetings: z.array(z.object({ id: z.string(), title: z.string(), startedAt: z.iso.datetime().optional() })),
  jiraUnavailable: z.boolean(), runningTimer: z.object({ id: z.string(), startedAt: z.string() }).optional(),
});

export function ConnectedWork({ call, screen, clientSelected, ...props }: LedgerWorkScreenProps & Pick<LedgerScreenProps, "call"> & {
  clientSelected: boolean;
}) {
  const [picked, setPicked] = useState<z.infer<typeof targets>>([]);
  const [searchPast, setSearchPast] = useState(false);
  const [message, setMessage] = useState("");
  const { data } = useFinanceData(async () => props.rights.time ? catalog.parse(await call("workspace.time", {})) : undefined);
  const loaded = data.status === "ready" ? data.value : undefined;
  const choices = [...new Map([...(loaded?.targets ?? []), ...picked].map(row => [JSON.stringify(row.target), row])).values()];

  const resolveContracts = useCallback(async (taskId: string, projectId: string, startedAt?: string) => {
    const result = await call("workspace.time", { taskId, ...(startedAt && { startedAt }) });
    return z.object({ targets }).parse(result).targets.filter(row => row.target.projectId === projectId)
      .map(row => row.target.contractId);
  }, [call]);

  return <>
    {screen === "time" && props.rights.time && <form onSubmit={async event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const taskId = String(fields.get("task") ?? "").trim();
      const on = fields.get("on");
      try {
        const result = await call("workspace.time", { taskId, ...(on && { on }) });
        const rows = z.object({ targets }).parse(result).targets;
        setPicked(previous => [...previous, ...rows]);
        setSearchPast(!rows.length);
        setMessage(rows.length ? "Задача добавлена в список выбора." : "Для этой задачи нет проекта с действующей ставкой.");
      } catch {
        setMessage("Не удалось загрузить задачу.");
      }
    }}>
      <label>Ключ задачи Jira или идентификатор локальной задачи <input name="task" required maxLength={200} onChange={() => setSearchPast(false)} /></label>
      {searchPast && <label>Искать задачу на дату <input name="on" type="date" /></label>}
      <button type="submit">Найти задачу</button>
      {message && <p role="status">{message}</p>}
    </form>}
    <LedgerWorkScreen {...loaded} {...props} screen={screen} resolveContracts={resolveContracts} targets={props.targets ?? choices}
      runningTimer={clientSelected ? undefined : props.runningTimer ?? loaded?.runningTimer} />
  </>;
}
