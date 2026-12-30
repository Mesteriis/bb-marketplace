import type { OwnerSessionPort } from "../ports.ts";

/** Use elapsed time on this device, not its wall clock. */
export async function serverDeadline(session: OwnerSessionPort, until: number) {
  const context = await session.context().catch(() => undefined);
  if (!context?.ok || !Number.isFinite(context.value.now)) return undefined;
  return performance.now() + Math.max(0, until - context.value.now);
}
