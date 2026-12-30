import { FakeBbConnectionLost, type FakeBb } from "./fake-bb.ts";
import type { TestStorage } from "./sqlite-port.ts";

export function seedTidy(storage: TestStorage, run: string, state: string, thread: string, node = "n", kind = "work", subject: string | null = null) {
  const task = `${run}-${thread}`;
  storage.port.run("INSERT OR IGNORE INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, main_thread, started_at, created_at, updated_at, created_by) VALUES (?, 'p', 1, 'imperium/r', ?, 'main', 1, 1, 1, 'seed')", [run, state]);
  storage.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, ?, 'p', 'Работа', 'accepted', 'runnable', 1, 1, 'seed')", [task, run]);
  storage.port.run("INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, plan_key, no, round, subject_task_id, created_at, updated_at, created_by) VALUES (?, ?, 'dev', ?, ?, ?, 1, ?, 1, 1, 'seed')", [task, run, kind, task, kind === "work" ? 1 : null, subject]);
  storage.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, 'assignment', 1, ?, ?, ?, 1, 1, 'finished', 1, 1, 'seed')", [task, task, node, node, thread]);
}

type CascadeArgs = Parameters<FakeBb["sdk"]["threads"]["experimental_listCascade"]>[0];

/** Подставляет недоступное чтение или недоверенный ответ двойника, остальные методы остаются прежними. */
export function sdkWithTidyCascade(fake: FakeBb, read: ((args: CascadeArgs) => Promise<unknown>) | undefined) {
  return { ...fake.sdk, threads: { ...fake.sdk.threads, experimental_listCascade: read } };
}

export function loseArchiveReply(sdk: ReturnType<typeof sdkWithTidyCascade>) {
  return { ...sdk, threads: { ...sdk.threads, archive: async (args: Parameters<FakeBb["sdk"]["threads"]["archive"]>[0]) => {
    await sdk.threads.archive(args);
    throw new FakeBbConnectionLost();
  } } };
}
