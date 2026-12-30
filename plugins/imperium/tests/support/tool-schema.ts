/** Настоящий BB не принимает инструмент с рекурсивной схемой, и плагин тогда не стартует. Нерекурсивные схемы Zod пишет без `$ref`. */
export function acceptToolSchema(tool: { readonly name: string; readonly parameters?: unknown }): void {
  if (JSON.stringify(tool.parameters ?? {}).includes('"$ref"')) throw new Error(`tool "${tool.name}" parameters contains recursive JSON Schema $ref`);
}
