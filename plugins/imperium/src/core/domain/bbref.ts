import { z } from "zod";
import { fail, ok, type Result } from "./errors.ts";

/** Квалифицированная ссылка на объект BB: без `nodeId` не существует (ТЗ R25). */
export interface BBRef {
  readonly nodeId: string;
  readonly localId: string;
}

export const BBRefSchema = z.object({ nodeId: z.string().min(1), localId: z.string().min(1) });

export function makeBBRef(input: { nodeId?: string | null; localId?: string | null }): Result<BBRef> {
  const parsed = BBRefSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_bbref", "Ссылка на объект BB требует и узел (nodeId), и локальный идентификатор (localId).");
  }
  return ok({ nodeId: parsed.data.nodeId, localId: parsed.data.localId });
}

export const bbRefEquals = (a: BBRef, b: BBRef): boolean => a.nodeId === b.nodeId && a.localId === b.localId;
