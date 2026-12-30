import { workerData } from "node:worker_threads";
import { createRustCore } from "../../src/adapters/bb/rust-core.ts";
import { execute } from "./task-graph-execute.ts";
import { withFileWriter } from "../support/sqlite-file-port.ts";

const { dir, artifactPath, barrier } = workerData as { dir: string; artifactPath: string; barrier: Int32Array };
const core = createRustCore({ artifactPath });
// ADR-0013 §5.1: в дочернем потоке — освободить до выхода.
try {
  await core.start();
  const signal = (value: number) => {
    Atomics.store(barrier, 0, value);
    Atomics.notify(barrier, 0);
  };

  withFileWriter(dir, ({ port }) => {
    const gate = {
      call(...args: Parameters<typeof core.call>) {
        if (args[0] === "find_cycle") {
          signal(1);
          if (Atomics.wait(barrier, 0, 1, 10000) === "timed-out") throw new Error("Второй писатель не стартовал");
          if (Atomics.load(barrier, 0) !== 2) throw new Error("Второй BEGIN IMMEDIATE не вызван");
        }
        return core.call(...args);
      },
    };
    const result = execute(gate, port, "winner", [{ task: "A", dependsOn: "B" }], "0");
    if (!result.ok) throw new Error(result.error.code);
  });
  signal(3);
} finally {
  core.dispose();
}
