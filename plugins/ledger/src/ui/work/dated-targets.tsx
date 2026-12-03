import { useEffect, useState } from "react";
import type { RegistryRecord } from "../../core/registry/model.ts";
import type { Target } from "../../core/time/contract.ts";
import type { WorkScreensProps } from "./types.ts";
import { Field } from "../kit/field.tsx";

type Project = Extract<RegistryRecord, { kind: "project" }>;
type Selection = { startedAt?: string; targets: Target[]; project: string; contract: string; failed?: boolean };

function contractIds(targets: readonly Target[], project: string) {
  return [...new Set(targets.filter(row => row.projectId === project).map(row => row.contractId))];
}

function selectId(ids: string[], previous = "") {
  if (ids.length === 1) return ids[0];
  return ids.includes(previous) ? previous : "";
}

export function DatedTargets({ taskId, startedAt, resolve, projects }: {
  taskId: string; startedAt?: string; projects: readonly Project[];
  resolve: NonNullable<WorkScreensProps["time"]["resolveTargets"]>;
}) {
  // The enclosing form remounts when the client or selected project scope changes.
  const [scope] = useState(() => new Set(projects.map(project => project.id)));
  const [selection, setSelection] = useState<Selection>();
  useEffect(() => {
    let current = true;
    resolve(taskId, startedAt).then(rows => {
      if (!current) return;
      const targets = rows.filter(row => scope.has(row.projectId));
      const ids = [...new Set(targets.map(row => row.projectId))];
      setSelection(previous => {
        const project = selectId(ids, previous?.project);
        const contract = selectId(contractIds(targets, project), previous?.project === project ? previous.contract : "");
        return { startedAt, targets, project, contract };
      });
    }, () => {
      if (current) setSelection({ startedAt, targets: [], project: "", contract: "", failed: true });
    });
    return () => { current = false; };
  }, [resolve, taskId, startedAt, scope]);

  const result = selection?.startedAt === startedAt ? selection : undefined;
  const ids = [...new Set(result?.targets.map(row => row.projectId))];
  const contracts = result ? contractIds(result.targets, result.project) : [];
  const prompt = !result ? "Загрузка проектов…" : result.failed ? "Не удалось загрузить проекты" :
    !ids.length ? "На эту дату нет ставки" : "Выберите проект";
  return <>
    <Field label="Проект">{control => <select {...control} required name="project" value={result?.project ?? ""} onChange={event => {
      const project = event.currentTarget.value;
      if (result) setSelection({ ...result, project, contract: selectId(contractIds(result.targets, project)) });
    }}>
      <option value="">{prompt}</option>
      {ids.map(id => <option key={id} value={id}>{projects.find(project => project.id === id)?.name ?? id}</option>)}
    </select>}</Field>
    {result && contracts.length > 1 && <Field label="Договор">{control => <select {...control} required name="contract" value={result.contract}
      onChange={event => setSelection({ ...result, contract: event.currentTarget.value })}>
      <option value="">Выберите договор</option>
      {contracts.map(id => <option key={id} value={id}>{id}</option>)}
    </select>}</Field>}
  </>;
}
