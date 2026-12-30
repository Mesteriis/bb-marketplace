import { REPO_CONFIG_FILES, REPO_SETTING_NAME } from "../../../core/application/projects/repo-refusals.ts";

function badConfig(params?: Readonly<Record<string, unknown>>): string {
  const file = REPO_CONFIG_FILES.find((known) => known === params?.["configFile"]) ?? ".git/config";
  if (params?.["configIssue"] === "too_large") return `Размер файла ${file} превышает 1 МиБ. Сократите файл и повторите действие.`;
  if (params?.["configIssue"] === "unreadable") return `Git не смог разобрать файл ${file}. Исправьте синтаксис файла и повторите действие.`;
  const setting = params?.["setting"];
  return badSetting(file, typeof setting === "string" && REPO_SETTING_NAME.test(setting) ? setting : undefined);
}

function badSetting(file: string, setting?: string): string {
  if (setting === "core.sparseCheckout") return `В ${file} включён sparse-checkout (${setting}). Империуму нужна полная копия. Создайте отдельный полный клон и привяжите его в BB.`;
  if (setting === "remote.origin.url") return `В ${file} указан неподдерживаемый адрес remote.origin.url. Укажите адрес HTTPS, SSH или абсолютный локальный путь.`;
  if (setting === "extensions.partialClone" || setting === "remote.*.promisor") {
    return `Настройка ${setting} в ${file} относится к частичному клону. Выберите в BB полный клон репозитория.`;
  }
  if (setting !== undefined) return `Империуму мешает настройка ${setting} в ${file}. Уберите её из этого файла и повторите действие.`;
  return `Проверьте настройки Git в ${file} и повторите действие.`;
}

export function repoRefusalText(reason: unknown, params?: Readonly<Record<string, unknown>>): string | undefined {
  if (reason === "repo_config_changed") return "Настройки Git изменились во время операции. Проверьте их и повторите действие.";
  if (reason === "repo_config_rollback_failed") return "Настройки Git изменились, и вернуть ветку не удалось. Проверьте вершину ветки перед повтором.";
  if (reason === "repo_layout_not_allowed") {
    return "Выберите в BB основной каталог проекта с собственным каталогом .git. Проверьте права на чтение и расположение служебных файлов Git.";
  }
  return reason === "repo_config_not_allowed" ? badConfig(params) : undefined;
}
