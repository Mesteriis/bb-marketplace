import type { TransportsContext } from "./imperium-start.ts";

type BB = TransportsContext["bb"];
export type ObservePipelineCall = <T>(budget: number, call: () => T) => T;

const SDK_BUDGET = 30_000;

function timeout(args: readonly unknown[]): number {
  for (const arg of args) {
    const ms = (arg as { timeoutMs?: unknown } | null)?.timeoutMs;
    if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) return ms;
  }
  return SDK_BUDGET;
}

function observed<T extends object>(surface: T, observe: ObservePipelineCall): T {
  return new Proxy(Object.create(surface) as T, {
    get(_target, key) {
      const value: unknown = Reflect.get(surface, key, surface);
      if (typeof value === "function") return (...args: unknown[]) => observe(timeout(args), () => value.apply(surface, args));
      if (typeof value === "object" && value !== null) return observed(value, observe);
      return value;
    },
  });
}

/** Наблюдаем вызовы через порты прохода. Клиент проверки BB остаётся вне этого измерения. */
export function pipelineHostProgress(bb: BB, observe: ObservePipelineCall): BB {
  const sdk = observed(bb.sdk ?? {}, observe);
  const hosts = bb.hosts === undefined ? undefined : Object.create(bb.hosts, {
    experimental_client: { value: (...args: Parameters<BB["hosts"]["experimental_client"]>) =>
      observed(bb.hosts.experimental_client(...args), observe) },
  });
  return Object.create(bb, { sdk: { value: sdk }, hosts: { value: hosts } });
}
