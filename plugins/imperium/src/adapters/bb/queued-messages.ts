/** Принадлежность сообщает BB. Текст сообщения не подтверждает, кто его поставил в очередь. */
export function queuedFromPlugin(entry: { origin?: unknown; originPluginId?: unknown }, pluginId: string | undefined): boolean {
  return pluginId !== undefined && entry.origin === "plugin" && entry.originPluginId === pluginId;
}
