import { createRustCore, type RustCore } from "../../src/adapters/bb/rust-core.ts";
import { buildCoreWasm } from "./rust-artifact.ts";

/** Ядро для тестов графа. Освобождает его вызывающий набор; при сбое запуска — сам помощник. */
export async function startGraphCore(): Promise<RustCore> {
  const core = createRustCore({ artifactPath: buildCoreWasm().path });
  try {
    await core.start();
  } catch (error) {
    core.dispose();
    throw error;
  }
  return core;
}
