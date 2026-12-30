import { z } from "zod";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const Leftover = z.object({ cardId: z.string(), no: z.number(), path: z.string(), files: z.number().int().positive() });

const prefix = (campaignId: string): string => `pipeline:tidy:left:${campaignId}:`;

export function readLeftovers(reader: SqlReader, campaignId: string): z.output<typeof Leftover>[] {
  const key = prefix(campaignId);
  return reader.all<{ value: string }>("SELECT value FROM meta WHERE substr(key, 1, length(?)) = ? ORDER BY key", [key, key])
    .map(({ value }) => Leftover.parse(JSON.parse(value)));
}

export function saveLeftover(tx: Tx, campaignId: string, threadId: string, value: z.output<typeof Leftover>, now: number): void {
  const path = cleanerOf(tx)?.text(value.path) ?? value.path;
  const serialized = JSON.stringify({ ...value, path });
  tx.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline') " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [`${prefix(campaignId)}${threadId}`, serialized, now, now],
  );
}
