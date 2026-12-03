import { useState } from "react";
import type { QueueItemView } from "../../../core/meetings/contract.ts";
import type { RegistryRecord } from "../../../core/registry/model.ts";
import { Button } from "../../kit/button.tsx";
import { Field, FieldGrid } from "../../kit/field.tsx";
import { meetingSubject } from "./model.ts";
import { MeetingTasks, useMeetingTasks } from "./tasks.tsx";
import type { MeetingOperations } from "../types.ts";

type Project = Extract<RegistryRecord, { kind: "project" }>;
type Bind = MeetingOperations["meetingBind"];

/**
 * Pick the task for one meeting or its whole series: from the project's «Задачи для встреч» or by key.
 * The series choice is offered only when the meeting belongs to one.
 */
export function ChooseTask({ item, operations, projects, canEdit, bind }: {
  item: QueueItemView;
  operations: MeetingOperations;
  projects: readonly Project[];
  canEdit: boolean;
  bind: (input: Parameters<Bind>[0]) => Promise<boolean>;
}) {
  const matched = item.match.kind === "matched" ? item.match.target.projectId : undefined;
  const [projectId, setProjectId] = useState(matched ?? (projects.length === 1 ? projects[0].id : ""));
  const [revision, setRevision] = useState(0);
  const { tasks } = useMeetingTasks(operations, projectId || undefined, revision);
  const project = projects.find(row => row.id === projectId);
  return <div className="lw-stack">
    <form aria-label={`Задача для встречи «${item.title}»`} onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const typed = String(data.get("key") ?? "").trim().toUpperCase();
      const taskId = typed || String(data.get("task") ?? "");
      const scope = data.get("scope") === "series" && item.series ? "series" : "meeting";
      if (!taskId || !projectId) return;
      void bind({ scope, subject: scope === "series" ? item.series! : meetingSubject(item), taskId, projectId });
    }}>
      <FieldGrid>
        <Field label="Проект">{control => <select {...control} name="project" required value={projectId}
          onChange={event => setProjectId(event.currentTarget.value)}>
          <option value="">Выберите проект</option>
          {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>}</Field>
        <Field label="Задача для встреч">{control => <select {...control} name="task" disabled={!tasks?.length}>
          <option value="">{tasks?.length ? "Выберите задачу" : "Список задач для встреч пуст"}</option>
          {tasks?.map(task => <option key={task.key} value={task.key}>{task.key} · {task.title}</option>)}
        </select>}</Field>
        <Field label="Или ключ задачи">{control => <input {...control} name="key" maxLength={31} placeholder="ABC-12"
          pattern="[A-Za-z][A-Za-z0-9_]{1,19}-[1-9][0-9]{0,9}" />}</Field>
        <fieldset className="ledger-field ledger-field-wide ledger-choice">
          <legend className="ledger-field-label">Привязать</legend>
          <label><input type="radio" name="scope" value="meeting" defaultChecked /> Эта встреча</label>
          <label><input type="radio" name="scope" value="series" disabled={!item.series} /> Вся серия</label>
          {!item.series && <small className="ledger-field-hint">У этой встречи нет серии.</small>}
        </fieldset>
      </FieldGrid>
      <Button rank="primary" type="submit" disabled={!canEdit}>Сохранить привязку</Button>
    </form>
    {project && <details>
      <summary>Изменить задачи для встреч проекта «{project.name}»</summary>
      <MeetingTasks operations={operations} projectId={project.id} projectName={project.name} canEdit={canEdit}
        onChange={() => setRevision(value => value + 1)} />
    </details>}
  </div>;
}

/** Several tasks matched: the owner keeps one of them for this meeting. */
export function ChooseCandidate({ item, projects, bind }: {
  item: QueueItemView & { match: { kind: "ambiguous" } };
  projects: readonly Project[];
  bind: (input: Parameters<Bind>[0]) => Promise<boolean>;
}) {
  return <form aria-label={`Найденные задачи для встречи «${item.title}»`} onSubmit={event => {
    event.preventDefault();
    const index = Number(new FormData(event.currentTarget).get("candidate"));
    const target = item.match.candidates[index];
    if (target) void bind({ scope: "meeting", subject: meetingSubject(item), taskId: target.taskId,
      projectId: target.projectId, contractId: target.contractId });
  }}>
    <fieldset className="ledger-field ledger-choice">
      <legend className="ledger-field-label">Задача из найденных</legend>
      {item.match.candidates.map((target, index) => <label key={`${target.projectId}:${target.taskId}:${target.contractId}`}>
        <input type="radio" name="candidate" value={index} required />{" "}
        {target.taskId} · {projects.find(row => row.id === target.projectId)?.name ?? target.projectId}
      </label>)}
    </fieldset>
    <Button rank="primary" type="submit">Выбрать задачу</Button>
  </form>;
}
