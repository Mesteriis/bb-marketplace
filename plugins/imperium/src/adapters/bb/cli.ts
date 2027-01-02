import { cliCommand, defineCli, type BbPluginApi, type PluginCliContext, type PluginCliResult } from "@get-bb/plugin-sdk";
import type { TransportIds } from "../../core/application/transports/rpc-schemas.ts";
import type { ThreadsPort } from "../../core/ports/index.ts";
import { cliOperations, type CliInput, type CliOperation } from "./cli-operations.ts";
import { cliFailure, cliReply, finishStartedCli } from "./cli-output.ts";
import type { PublicTransportsContext } from "./imperium-start.ts";
import { oversized, unknownOutcome } from "./panel.ts";
import type { ReadSources } from "./rpc-auxiliary.ts";
import type { Prepared } from "./rpc.ts";

const WINDOW = {
  start: "откройте заявку и выберите «Отдать в работу»",
  resume: "откройте заявку и выберите «Продолжить»",
  accept: "откройте заявку и примите её результат",
  merge: "откройте решение по результату заявки и выберите «Влить»",
  choose: "откройте вопрос в заявке и выберите вариант",
  change: "откройте заявку и добавьте изменение",
  delete: "откройте меню заявки и выберите удаление",
  settings: "откройте настройки Империума",
} as const;
const finishStarted = { type: "boolean", description: finishStartedCli.option } as const;
const json = { type: "boolean", description: "Вывести JSON в формате RPC" } as const;
const project = { type: "string", description: "Идентификатор проекта Империума. В треде берётся его проект" } as const;
const id = [{ name: "id", description: "Идентификатор заявки", required: true }] as const;
const EXIT_HELP = "Коды выхода: 0 — успех, 2 — неверные аргументы, 3 — не найдено или недоступно по праву, 4 — отказ по состоянию, 5 — недоступность или сбой.";
const SDK_USAGE_ERROR = 64;

export function registerCli(context: PublicTransportsContext, threads: ThreadsPort, sources: ReadSources, ids: TransportIds, preparePause: Prepared) {
  async function run(name: CliOperation, input: CliInput, asJson: boolean, caller: PluginCliContext) {
    try {
      const operations = await cliOperations(context, threads, sources, ids, caller, preparePause);
      if (!operations.ok) return cliFailure(operations.code, asJson);
      const result = await operations.call(name, input);
      const forecast = name === "run" && !asJson && (result as { ok?: boolean }).ok
        ? await Promise.resolve().then(() => operations.call("forecast", input)).catch(() => undefined) : undefined;
      return cliReply(name, result, asJson, forecast, input.finishStarted);
    } catch {
      return name === "pause" ? cliReply(name, unknownOutcome(), asJson) : cliFailure("storage_unavailable", asJson);
    }
  }
  context.bb.cli.register(cliRegistration(run));
  context.declare("cli", "pipeline.run.pause");
}

export function registerUnavailableCli(bb: BbPluginApi, reason: string | null): void {
  const cause = reason === "migration_failed/migration_modified"
    ? "Схема базы Империума не совпала с версией плагина."
    : "Не удалось открыть базу Империума.";
  bb.cli.register(cliRegistration((_name, _input, asJson) => cliFailure("storage_unavailable", asJson, `${cause} Откройте «Настройки → Резервные копии».`)));
}

type RunCli = (name: CliOperation, input: CliInput, asJson: boolean, caller: PluginCliContext) => PluginCliResult | Promise<PluginCliResult>;

function cliRegistration(run: RunCli) {
  const list = (name: "runs" | "questions", summary: string) => cliCommand({ summary, options: { project, json },
    run: ({ options }, caller) => run(name, { project: options.project }, options.json === true, caller),
  });
  const one = (name: "run" | "forecast", summary: string) => cliCommand({ summary, positionals: id, options: { json },
    run: ({ options, positionals }, caller) => run(name, { id: positionals.id }, options.json === true, caller),
  });
  const node = (name: "diagnostics" | "backups", summary: string) => cliCommand({ summary, options: { json },
    run: ({ options }, caller) => run(name, {}, options.json === true, caller),
  });
  const definition = defineCli({ name: "imperium", summary: "Заявки и диагностика Империума", description: EXIT_HELP, usageErrorExitCode: SDK_USAGE_ERROR, commands: {
    runs: list("runs", "Показать заявки"),
    run: one("run", "Показать стадию, карточки и ожидания заявки"),
    forecast: one("forecast", "Показать прогноз заявки"),
    questions: list("questions", "Показать вопросы владельцу по проекту"),
    diagnostics: node("diagnostics", "Показать диагностику диспетчера"),
    backups: node("backups", "Показать список резервных копий"),
    idea: cliCommand({ summary: "Записать идею в бэклог", options: { project, json }, positionals: [
      { name: "title", description: "Название до 200 знаков", required: true },
      { name: "text", description: "Текст до 16 000 знаков", required: true },
    ], run: ({ options, positionals }, caller) => run("idea", { title: positionals.title, text: positionals.text, project: options.project }, options.json === true, caller) }),
    pause: cliCommand({ summary: "Поставить заявку на паузу", positionals: id, options: { json, "finish-started": finishStarted },
      run: ({ options, positionals }, caller) => run("pause", { id: positionals.id, finishStarted: options["finish-started"] === true }, options.json === true, caller),
    }),
  } });

  return { ...definition, commands: definition.commands?.map(command => ({ ...command, usage: `${command.usage}\n${EXIT_HELP}` })) ?? [], async run(argv: string[], caller: PluginCliContext) {
    const asJson = argv.includes("--json");
    const command = argv[0];
    if (command && Object.hasOwn(WINDOW, command)) {
      return cliFailure("window_required", asJson, `Эта команда доступна в окне Империума: ${WINDOW[command as keyof typeof WINDOW]}.`);
    }
    if (oversized(argv)) return cliFailure("invalid_input", asJson, "Слишком много данных для одной команды.");
    const result = await definition.run(argv, caller);
    return result.exitCode === SDK_USAGE_ERROR ? cliFailure("invalid_input", asJson, "Неверная команда или параметры. Справка: bb imperium --help.") : result;
  } };
}
