import { useEffect, useState } from "react";
import { Button } from "../../kit/button.tsx";
import { EmptyState } from "../../kit/empty-state.tsx";
import { Field } from "../../kit/field.tsx";
import { Notice } from "../../kit/notice.tsx";
import { RowList } from "../../kit/row-list.tsx";
import { describeIssue } from "../primitives.tsx";
import type { MeetingOperations } from "../types.ts";

export type MeetingTask = { key: string; title: string };

/** Load and keep one project's «Задачи для встреч»; `changed` lets a picker reread after an edit. */
export function useMeetingTasks(operations: MeetingOperations, projectId: string | undefined, revision = 0) {
  const [state, setState] = useState<{ projectId?: string; tasks?: MeetingTask[]; error?: string }>({});
  useEffect(() => {
    if (!projectId) return;
    let current = true;
    operations.meetingTasks({ projectId }).then(
      ({ tasks }) => { if (current) setState({ projectId, tasks }); },
      error => { if (current) setState({ projectId, error: describeIssue(error) }); },
    );
    return () => { current = false; };
  }, [operations, projectId, revision]);
  return state.projectId === projectId ? state : {};
}

/** Add and remove the tasks a project's meetings are usually written to. */
export function MeetingTasks({ operations, projectId, projectName, canEdit, onChange }: {
  operations: MeetingOperations;
  projectId: string;
  projectName: string;
  canEdit: boolean;
  onChange?: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const { tasks, error } = useMeetingTasks(operations, projectId, revision);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setProblem("");
    try {
      await action();
      setRevision(value => value + 1);
      onChange?.();
      return true;
    } catch (issue) {
      setProblem(describeIssue(issue));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return <section className="ledger-meeting-tasks" aria-label={`Задачи для встреч · ${projectName}`}>
    {error && <Notice tone="error">{error}</Notice>}
    {tasks && (tasks.length
      ? <RowList items={tasks.map(task => ({
        id: task.key, title: task.key, detail: task.title,
        action: canEdit ? { label: "Убрать", disabled: busy, accessibleName: `Убрать ${task.key}`,
          onClick: () => void change(() => operations.meetingTaskRemove({ projectId, key: task.key })) } : undefined,
      }))} />
      : <EmptyState>Задач для встреч пока нет.</EmptyState>)}
    {canEdit && <form className="ledger-inline-form" aria-label="Добавить задачу для встреч" onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      const key = String(data.get("key") ?? "").trim().toUpperCase();
      const title = String(data.get("title") ?? "").trim();
      void change(() => operations.meetingTaskAdd({ projectId, key, title })).then(saved => { if (saved) form.reset(); });
    }}>
      <Field label="Ключ задачи">{control => <input {...control} name="key" required maxLength={31} placeholder="ABC-12"
        pattern="[A-Za-z][A-Za-z0-9_]{1,19}-[1-9][0-9]{0,9}" />}</Field>
      <Field label="Название">{control => <input {...control} name="title" required maxLength={200} />}</Field>
      <Button type="submit" disabled={busy}>Добавить задачу</Button>
    </form>}
    {problem && <Notice tone="error">{problem}</Notice>}
  </section>;
}
