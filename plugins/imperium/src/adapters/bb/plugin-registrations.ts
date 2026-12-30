// Регистрации server.ts независимы: отказ одной пишется в журнал хоста (имя и код, без текста исключения) и не отменяет
// следующие; загрузка плагина из-за него не отклоняется — иначе хост выгрузил бы и то, что запустилось.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { safeLog } from "./events.ts";

export interface NamedRegistration {
  readonly name: string;
  readonly register: (bb: BbPluginApi) => void | Promise<void>;
}

const LOG_CODE = /^[A-Za-z0-9_]{1,64}$/;

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && LOG_CODE.test(code) ? code : "unknown";
}

export async function registerIndependently(bb: BbPluginApi, registrations: readonly NamedRegistration[]): Promise<void> {
  for (const { name, register } of registrations) {
    try {
      await register(bb);
    } catch (error) {
      safeLog((line) => bb.log.error(line))(`Регистрация «${name}» не выполнена: ${codeOf(error)}`);
    }
  }
}
