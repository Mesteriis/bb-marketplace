import type { Scheme } from "../domain/project-scheme.ts";

export type SchemeInspect<Tx> = (tx: Tx, input: {
  readonly runId: string;
  readonly cardId: string;
  readonly projectId: string;
  readonly scheme: Scheme;
  readonly now: number;
  readonly by: string;
}) => string;
