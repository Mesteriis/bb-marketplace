import type { PluginCliContext, PluginCliRegistration } from "@get-bb/plugin-sdk";

/** CLI хоста проверяет регистрацию до первого вызова. */
export function cliDouble() {
  let command: PluginCliRegistration | undefined;
  const name = /^[a-z0-9-]+$/;
  return {
    api: {
      // Контракт normalizeCliRegistration установленного BB. Описания вложенных команд тоже обязательны.
      register(registration: PluginCliRegistration) {
        if (command) throw new Error("cli command is already registered");
        if (typeof registration?.name !== "string" || !name.test(registration.name)) throw new Error("invalid cli command name");
        if (typeof registration.summary !== "string" || !registration.summary.trim()) throw new Error("cli summary is required");
        const entries = registration.commands ?? [];
        if (!Array.isArray(entries) || entries.some(entry => typeof entry?.name !== "string" || !name.test(entry.name)
          || typeof entry.summary !== "string" || typeof entry.usage !== "string")) throw new Error("invalid cli metadata: name, summary, usage");
        if (typeof registration.run !== "function") throw new Error("cli run is required");
        command = { ...registration, commands: entries.map(({ name, summary, usage }) => ({ name, summary, usage })), run: registration.run.bind(registration) };
      },
    },
    info: () => command && { name: command.name, summary: command.summary, commands: command.commands },
    async call(argv: string[], context: PluginCliContext = {}) {
      if (!command) throw new Error("plugin_cli_not_registered");
      const { cwd, threadId, projectId, signal = new AbortController().signal } = context;
      const result = await command.run(argv, { ...(cwd === undefined ? {} : { cwd }), ...(threadId === undefined ? {} : { threadId }),
        ...(projectId === undefined ? {} : { projectId }), signal });
      if (typeof result?.exitCode !== "number") throw new Error("cli must return exitCode");
      return { exitCode: result.exitCode, stdout: typeof result.stdout === "string" ? result.stdout : "", stderr: typeof result.stderr === "string" ? result.stderr : "" };
    },
  };
}

// Поверхности транспортов у двойников `bb`, которым сами транспорты не нужны: участок корня регистрирует RPC и инструменты,
// проверки таких двойников их не вызывают. Проверки транспортов — `tests/composition-transports.test.ts`.
export const transportSurfaces = () => ({
  cli: cliDouble().api,
  rpc: { register: () => undefined },
  agents: { registerTool: () => undefined, configure: () => undefined },
  // Сигнал окну о движении заявки шлют такты конвейера: участок корня публикует его и без открытого окна.
  realtime: { publish: () => undefined },
});
