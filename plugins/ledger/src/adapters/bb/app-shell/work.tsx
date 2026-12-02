import { useState } from "react";
import { z } from "zod";
import { civilDay } from "../../../core/time/calendar.ts";
import { target } from "../../../core/time/contract.ts";
import { LedgerWorkScreen } from "../work-screen/index.tsx";
import type { LedgerWorkScreenProps } from "../work-screen/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const targets = z.array(z.object({ target }));
const catalog = z.object({
  targets, meetings: z.array(z.object({ id: z.string(), title: z.string() })),
  jiraUnavailable: z.boolean(), runningTimer: z.object({ id: z.string(), startedAt: z.string() }).optional(),
});

export function ConnectedWork({ call, screen, clientSelected, ...props }: LedgerWorkScreenProps & Pick<LedgerScreenProps, "call"> & {
  clientSelected: boolean;
}) {
  const [picked, setPicked] = useState<z.infer<typeof targets>>([]);
  const [message, setMessage] = useState("");
  const on = civilDay(new Date(), "Europe/Moscow");
  const { data } = useFinanceData(async () => props.rights.time ? catalog.parse(await call("workspace.time", { on })) : undefined);
  const loaded = data.status === "ready" ? data.value : undefined;
  const choices = [...new Map([...(loaded?.targets ?? []), ...picked].map(row => [JSON.stringify(row.target), row])).values()];

  return <>
    {screen === "time" && props.rights.time && <form onSubmit={async event => {
      event.preventDefault();
      const taskId = String(new FormData(event.currentTarget).get("task") ?? "").trim();
      try {
        const result = await call("workspace.time", { on, taskId });
        const rows = z.object({ targets }).parse(result).targets;
        setPicked(previous => [...previous, ...rows]);
        setMessage(rows.length ? "Задача добавлена в список выбора." : "Для этой задачи нет проекта с действующей ставкой.");
      } catch {
        setMessage("Не удалось загрузить задачу.");
      }
    }}>
      <label>Ключ задачи Jira <input name="task" required maxLength={200} /></label>
      <button type="submit">Найти задачу</button>
      {message && <p role="status">{message}</p>}
    </form>}
    <LedgerWorkScreen {...loaded} {...props} screen={screen} targets={props.targets ?? choices}
      runningTimer={clientSelected ? undefined : props.runningTimer ?? loaded?.runningTimer} />
  </>;
}
