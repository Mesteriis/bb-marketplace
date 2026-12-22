import type { createPerfStats } from "../../core/perf.ts";

/** Times every handler in place, so calls forwarded between handlers are counted under their own names. */
export function countRpcTime<Handlers extends object>(handlers: Handlers,
  perf: ReturnType<typeof createPerfStats>, skip: readonly (keyof Handlers)[]) {
  const table = handlers as Record<string, (input: unknown, context: unknown) => unknown>;
  for (const [method, handle] of Object.entries(table)) {
    if ((skip as readonly string[]).includes(method)) continue;
    table[method] = (input, context) => {
      if (!perf.active) return handle(input, context);
      const started = performance.now();
      return (async () => {
        try { return await handle(input, context); }
        finally { perf.rpc(method, performance.now() - started); }
      })();
    };
  }
}
