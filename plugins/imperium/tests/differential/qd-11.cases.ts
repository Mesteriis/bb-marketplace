// QD-11: общий набор входов для сравнения старой и новой версии `createFakeHostEvents` (tests/support/fake-events.ts).
// Сценарии — все последовательности операций длиной до трёх на трёх наборах отказов хоста; в конце каждого — перечень
// регистраций. Эталон (qd-11.golden.json) записан с базы 32b0eb9e4 до правок. Сравниваются результаты и отказы каждой
// операции, журнал вызовов обработчиков по порядку, общий журнал `log` и перечень регистраций.
import { createFakeHostEvents, type FakeHostEventsOptions } from "../support/fake-events.ts";

const OPS = ["onE", "onF", "onH", "onG", "mark", "emit", "emitSync", "ask", "unload"] as const;
export type Op = (typeof OPS)[number];
type Host = ReturnType<typeof createFakeHostEvents>;

const CONFIGS: FakeHostEventsOptions[] = [{}, { refuseEvents: ["E"], refuseHooks: ["H"] }, { refuseEvents: ["F"], refuseHooks: ["G"] }];
/** Виды обработчика по порядку регистрации: значение, сбой, асинхронное значение (отказов в асинхронном виде нет — см. заголовок). */
const KINDS = ["value", "throw", "asyncValue"] as const;

export interface Recorded {
  name: string;
  results: unknown[];
  calls: unknown[];
  log: unknown[];
  regs: unknown;
}

const norm = (v: unknown): unknown => (v === undefined ? { undefined: true } : v);
const err = (e: unknown): unknown => (e instanceof Error ? { type: e.constructor.name, message: e.message } : { thrown: String(e) });

async function attempt(f: () => unknown): Promise<unknown> {
  try {
    return { ok: true, value: norm(await f()) };
  } catch (e) {
    return { ok: false, error: err(e) };
  }
}

function handlerFor(id: number, calls: unknown[]): Function {
  const kind = KINDS[id % 3]!;
  if (kind === "throw") {
    return (payload: unknown) => {
      calls.push(["call", id, kind, payload]);
      throw new Error(`boom ${id}`);
    };
  }
  if (kind === "asyncValue") {
    return async (payload: unknown) => {
      calls.push(["call", id, kind, payload]);
      return id * 10 + 1;
    };
  }
  return (payload: unknown) => {
    calls.push(["call", id, kind, payload]);
    return id * 10 + 1;
  };
}

async function step(host: Host, op: Op, mk: () => Function): Promise<unknown> {
  switch (op) {
    case "onE":
      return host.events.on("E", mk());
    case "onF":
      return host.events.on("F", mk());
    case "onH":
      return host.hooks.on("H", mk());
    case "onG":
      return host.hooks.on("G", mk());
    case "mark":
      return host.mark("M");
    case "emit":
      return host.emit("E", 7);
    case "emitSync":
      return host.emitSync("E", 8);
    case "ask":
      return host.askHook("H", { ctx: 1 });
    case "unload":
      return host.unloadPlugin();
  }
}

/** Один прогон: набор отказов `cfg`, последовательность `seq`, затем перечень регистраций. */
export async function runCase(cfg: number, seq: readonly Op[]): Promise<Recorded> {
  const host = createFakeHostEvents(CONFIGS[cfg]);
  const calls: unknown[] = [];
  let nextId = 0;
  const mk = () => handlerFor(nextId++, calls);
  const results: unknown[] = [];
  for (const op of seq) results.push(await attempt(() => step(host, op, mk)));
  const regs = await attempt(() => ({ events: host.registrations.events(), hooks: host.registrations.hooks() }));
  return {
    name: `cfg=${cfg} ops=${seq.join(">") || "-"}`,
    results,
    calls: JSON.parse(JSON.stringify(calls)) as unknown[],
    log: JSON.parse(JSON.stringify(host.log)) as unknown[],
    regs,
  };
}

/** Все последовательности длиной 0…3 на каждом наборе отказов. */
export const SEQUENCES: Array<{ cfg: number; seq: Op[] }> = [];
for (let cfg = 0; cfg < CONFIGS.length; cfg++) {
  SEQUENCES.push({ cfg, seq: [] });
  for (const a of OPS) {
    SEQUENCES.push({ cfg, seq: [a] });
    for (const b of OPS) {
      SEQUENCES.push({ cfg, seq: [a, b] });
      for (const c of OPS) SEQUENCES.push({ cfg, seq: [a, b, c] });
    }
  }
}
