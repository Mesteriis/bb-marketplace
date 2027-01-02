import { passportRunInput } from "../../core/domain/project-passport.ts";
import { readPassport, readPassportRevision, rememberReadyRun } from "../../core/storage/project-passport.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { LiveCommand, LiveGrant } from "./live-controller.ts";

export function livePassport(context: TransportsContext, { project }: LiveGrant, input: Extract<LiveCommand, { action: "start" }>) {
  const { uow } = context.storage;
  const { saved, seen } = uow.read(reader => ({ saved: readPassport(reader, project).run, seen: readPassportRevision(reader, project) }));
  const same = input.command === undefined || input.command === saved?.command;
  const previous = same ? saved : null;
  const parsed = passportRunInput.safeParse({ command: input.command ?? previous?.command,
    ready: input.ready ?? previous?.ready ?? "/", stop: input.stop === undefined ? previous?.stop ?? null : input.stop });
  if (!parsed.success) return undefined;
  const run = parsed.data;
  return {
    input: { ...run, ready: run.ready ?? "/" },
    ready: () => { uow.run(tx => rememberReadyRun(tx, project, seen, run, context.clock.now()), { immediate: true }); },
  };
}
