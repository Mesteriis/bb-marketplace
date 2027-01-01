import { createHash } from "node:crypto";
import { namedTestFailures, type PreviousFailures } from "../../core/domain/check-digest.ts";
import { metaGet, metaSet } from "../../core/orchestration/dispatch/meta-marks.ts";
import type { CommandRun, ObservedEnvironment } from "../../core/ports/file-check.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import type { CommandHost } from "./check-commands.ts";

interface Check {
  readonly storage: UnitOfWork;
  readonly now: () => number;
  readonly taskId: string;
  readonly campaignId: string;
  readonly host: Pick<CommandHost, "base" | "baseline">;
  readonly copy: ObservedEnvironment;
  readonly head: string;
  readonly runs: ReadonlyMap<string, CommandRun | null>;
  sources(): AsyncIterable<ObservedEnvironment>;
  stopped(): boolean;
}

// Сырые имена и текст команды не нужны в кэше. Отпечаток учитывает и название разборщика.
const keyOf = (value: readonly string[]) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function baseOf({ storage, taskId, sources, host, now, stopped }: Check) {
  const key = "pipeline:card-check-base:" + taskId;
  const saved = storage.read(reader => metaGet(reader, key));
  if (saved !== undefined) return saved;
  for await (const author of sources()) {
    if (stopped()) break;
    const base = await host.base(author.hostId, author.path);
    if (base === null) continue;
    if (stopped()) break;
    const pinned = storage.run(tx => {
      const current = metaGet(tx, key);
      if (current !== undefined) return current;
      metaSet(tx, key, base, now(), "pipeline");
      return base;
    });
    return pinned.ok ? pinned.value : null;
  }
  return null;
}

type Names = ReadonlySet<string>;
const verified = (run: CommandRun | null) => run === null || run.missing ? [] : namedTestFailures(run.digest, run);

export function createCardCheckBaseline() {
  const active = new Map<string, Promise<Names>>();

  async function measure({ storage, now, host, copy, head, stopped }: Check, base: string, command: string, key: string): Promise<Names> {
    const saved = storage.read(reader => metaGet(reader, key));
    if (saved !== undefined) {
      return new Set(saved.split(",").filter(value => /^[a-f0-9]{64}$/.test(value)));
    }
    const first = await host.baseline(copy.hostId, copy.path, head, base, command);
    const tool = first?.digest?.tool;
    const names = verified(first);
    if (!tool || !names.length || stopped()) return new Set();
    const second = await host.baseline(copy.hostId, copy.path, head, base, command);
    if (stopped() || second?.digest?.tool !== tool) return new Set();
    const repeated = new Set(verified(second));
    const common = new Set(names.filter(name => repeated.has(name)).map(name => keyOf([tool, name])));
    if (!common.size) return common;
    const written = storage.run(tx => metaSet(tx, key, [...common].join(","), now(), "pipeline"));
    return written.ok ? common : new Set();
  }

  return async (input: Check): Promise<PreviousFailures[]> => {
    const base = await baseOf(input);
    if (base === null) return [];
    const result: PreviousFailures[] = [];
    for (const [criterionId, run] of input.runs) {
      if (input.stopped()) return [];
      if (!run?.digest?.tool) continue;
      const tool = run.digest.tool;
      const names = verified(run);
      if (!names.length || run.digest.comparisonRepeated !== true) continue;
      const key = `pipeline:card-check-baseline:${input.campaignId}:${keyOf([input.copy.hostId, base, run.command])}`;
      const pending = active.get(key) ?? measure(input, base, run.command, key).finally(() => active.delete(key));
      active.set(key, pending);
      const baseline = await pending;
      const old = names.filter(name => baseline.has(keyOf([tool, name])));
      if (old.length) result.push({ criterionId, command: run.command, base, tool, confirmed: true, old, fresh: names.filter(name => !old.includes(name)) });
    }
    return result;
  };
}
