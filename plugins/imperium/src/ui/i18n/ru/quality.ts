import { LAYER_LIMITS } from "../../../core/domain/quality-layers.ts";

export const quality = {
  title: "Качество кода", enable: "Проверять качество кода", mode: "Режим",
  modes: { observe: "Только замечания", "no-regression": "Не допускать ухудшений", strict: "Строгий" },
  metrics: {
    complexity: "Сложность", function_lines: "Строк в функции", file_lines: "Строк в файле",
    i18n: "Переводы", layers: "Слои импортов", performance: "Производительность", gofmt: "Форматирование Go", govet: "Анализ Go", policy_changed: "Изменены правила проверки",
  },
  kinds: { new: "Новое нарушение", grown: "Ухудшение", debt: "Было и раньше", waived: "Принято с замечанием", remark: "Замечание" },
  unknownReason: "Причина не уточнена",
  reasons: {
    ...LAYER_LIMITS,
    tool_version: "Файл не разобран: в нём ошибка или нужна более новая версия инструмента",
    unsupported_language: "Язык не поддерживается", tool_missing: "Инструмент не найден",
    timeout: "Время проверки истекло", parse_error: "Не удалось разобрать файл",
    no_copy: "Нет рабочей копии", deps_missing: "Не хватает зависимостей", too_large: "Слишком большой файл",
    import_targets_limit: "Слишком много данных о целях импортов. Укажите точное написание путей или разбейте правку на карточки",
    too_many: "Слишком много файлов", binary: "Двоичный файл", symlink: "Символическая ссылка", generated: "Сгенерированный код",
    vendored: "Сторонний код", excluded: "Исключён из проверки", policy_unknown_field: "Неизвестное поле в политике Империума", policy_invalid: "Ошибка в правилах репозитория", tool_error: "Сбой измерителя",
    policy_unavailable: "Не удалось прочитать политику Империума",
    catalog_missing: "Нет каталога исходной локали", catalog_format: "Поддерживаются только каталоги JSON",
    catalog_limit: "Слишком много ключей или замечаний по переводам", catalog_invalid: "Некорректный каталог JSON: ожидаются строки и уникальные ключи",
  },
  languages: {
    go: "Go", typescript: "TypeScript", javascript: "JavaScript", python: "Python", rust: "Rust",
    java: "Java", kotlin: "Kotlin", swift: "Swift", c: "C", cpp: "C++", csharp: "C#", ruby: "Ruby", php: "PHP", shell: "Сценарии оболочки",
  },
  measured: "Измерено", skipped: "Не измерено", limitations: "Ограничения замера", files: "Файлов", before: "было", of: "при пределе", clean: "Без нарушений",
  findings: "Находки", hiddenFindings: "Ещё находок", violations: "Нарушения", remarks: "Замечания", returned: "Возврат автору", empty: "Нет результатов измерений",
  repo: "Правила репозитория", pipeline: "Правила конвейера",
  range: "Укажите целое число в пределах", general: "Общие пределы", off: "Оставьте поле пустым, чтобы отключить этот предел",
  language: "Сложность по языкам", other: "Другие языки", inherit: "Для языков без своего значения действует общий предел сложности", default: "Общий предел",
  newer: "Есть новая встроенная версия", preview: "Посмотреть", viewing: "Встроенная версия · изменения вступят в силу после сохранения",
};
