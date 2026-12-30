import type { SqlReader } from "./sql-port.ts";

export const graphBuilderKey = (hostId: string, builder: string): string =>
  "code-graph:disabled:" + JSON.stringify([hostId, builder]);

export function graphBuilderSetting(reader: SqlReader, hostId: string, builder: string): string | undefined {
  return reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [graphBuilderKey(hostId, builder)])?.value;
}

export function graphBuilderEnabled(reader: SqlReader, hostId: string, builder: string): boolean {
  const setting = graphBuilderSetting(reader, hostId, builder);
  return setting === undefined || setting.startsWith("on:");
}
