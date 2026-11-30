export const ru = {
  moreItems: (count: number) => "ещё " + count,
  // S16
  editFlow: {
    save: "Сохранить копию", writeBack: "Записать обратно", close: "Завершить правку",
    saved: "Копия сохранена", queued: "Запись поставлена в очередь", closed: "Сеанс завершён — откройте файл снова",
    changed: "Оригинал изменился", deleted: "Оригинал удалён", copy: "Сохранённая копия", original: "На сервере",
    compare: "Сравнить", overwrite: "Перезаписать", beside: "Сохранить рядом", defer: "Не записывать",
    remote: "Открыть файл с сервера для правки", download: "Прочитать и открыть", unavailable: "Редактор BB недоступен",
    fallback: "Открыть копию в BB", tooLarge: "Файл слишком большой для правки (до 16 МиБ)",
    compareUnavailable: "Текущая версия недоступна для текстового просмотра",
    editorHostUnavailable: "Хост редактора BB недоступен", nonText: "Файл не текстовый — правка недоступна",
    waitForSave: "Дождитесь сохранения", quota: "Исчерпана квота правки (1 ГиБ)",
    remoteChanged: "Файл изменился — подтвердите новую оценку",
    revisionChanged: "Редакция изменилась — перечитайте копию", previousWrite: "Предыдущая запись ещё выполняется",
    base: "Исходная версия", recheck: "«Перезаписать» ещё раз сверит версию. Commander записывает файл через временную копию.",
  },
  archive: {
    kind: "Архив",
    passwordTitle: "Зашифрованный архив", password: "Пароль архива",
    estimateTitle: "Скопировать архив для открытия",
    confirmCopy: "Подтвердить копию",
    estimateText: (size: string) => "Архив сначала копируется на этот компьютер: будет прочитано " + size + ". Продолжить?",
    copyAndOpen: "Копировать и открыть",
    changed: "Файл изменился — оцените снова",
  },
  // S11
  search: {
    title: "Поиск", virtual: "Результаты поиска", close: "Закрыть поиск",
    name: "Имя или маска", content: "Содержимое", filters: "Фильтры", regex: "Регулярное выражение",
    caseSensitive: "Учитывать регистр содержимого", min: "Размер от, байт", max: "Размер до, байт",
    after: "Изменён с", before: "Изменён по", depth: "Глубина", entries: "Лимит записей",
    budget: "Лимит чтения, байт", estimate: "Оценить чтение", start: "Найти",
    remoteRead: "Чтение по сети до", perRun: "подтверждается для каждого запуска",
    confirm: "Подтвердить и искать", results: "Найденные файлы", directory: "Каталог",
    found: "найдено", visited: "записей просмотрено", partial: "Неполный результат",
    cancel: "Отменить поиск", cancelled: "Поиск отменён", interrupted: "Поиск прерван",
    unsafeRegex: "Используйте выражение без групп и альтернатив, с одним квантификатором.",
    preparing: "Подготовка поиска", progress: "Идёт поиск", expired: "Результаты устарели. Запустите поиск снова.",
    openFolder: "Открыть каталог", preview: "Просмотр F3", copy: "Копировать найденное", save: "Сохранить как панель",
  },

  left: "Левая панель", right: "Правая панель", path: "Путь", filter: "Фильтр", up: "Вверх",
  loading: "Загрузка каталога", loadedCount: (count: number) => `Загружено ${count} записей…`, empty: "Каталог пуст", noResults: "Нет совпадений",
  noEndpoint: "Нет доступного источника", readOnly: "Только чтение", writable: "Чтение и запись",
  local: "Локально", sftp: "SFTP", refresh: "Обновить", swap: "Поменять", compare: "Сравнить каталоги",
  queue: "Очередь", collapseQueue: "Свернуть очередь", emptyQueue: "Очередь пуста", damaged: "Задание повреждено, план недоступен",
  selection: "Выделено слева", outOf: "из", selected: "выделено", name: "Имя", size: "Размер", date: "Изменён", target: "Назначение",
  addTab: "Новая вкладка", closeTab: "Закрыть вкладку", shortcut: "Tab — другая панель",
  fullPage: "Открыть страницу Commander", threadEnvironment: "Окружение треда",
  preview: "Просмотр", edit: "Правка", copy: "Копировать", compactCopy: "Копировать в…",
  pack: "Упаковать",
  pack_: {
    defaultName: "Архив", name: "Имя архива", format: "Формат", saveIn: "Сохранить в",
    invalidName: "Имя архива должно заканчиваться на .zip или .tar",
  },
  move: "Переместить", mkdir: "Каталог", remove: "Удалить", rename: "Переименовать",
  terminal: "Терминал здесь", compactTerminal: "Терминал", close: "Закрыть",
  compareLimit: "Сравнение доступно для двух текстовых файлов до 128 КБ", allItems: "Список объектов",
  cancel: "Отмена", cancelJob: "Отменить задание", run: "Запустить", next: "Далее",
  retryConflict: "Проверить снова",
  retryUnfinished: "Повторить невыполненное",
  retryNothing: "Повторять нечего",
  // S17: по-русски число задаёт форму слова (1 элемент, 2 элемента, 5 элементов).
  retryWaitsForCheck: (count: number) => count + " " + ({ one: "элемент ждёт", few: "элемента ждут", many: "элементов ждут", other: "элементов ждут" } as Record<string, string>)[new Intl.PluralRules("ru").select(count)] + " сверки каталога",
  conflictEnded: "Конфликт больше не ожидает решения",
  conflictExists: (file: string) => file + " уже есть в назначении",
  conflictForFile: (file: string, reason: string) => file + " · " + reason,
  newer: (difference: string) => "Новее на " + difference,
  lessThanSecond: "меньше секунды",
  fileCount: ["файл", "файла", "файлов"],
  objectCount: ["объект", "объекта", "объектов"],
  fileName: "Имя объекта", invalidName: "Укажите допустимое имя", mask: "Маска имени",
  mark: "Выделить по маске", unmark: "Снять выделение по маске", invert: "Инвертировать выделение",
  resolve: "Сравнить и решить", compactResolve: "Решить", skip: "Пропустить", replace: "Заменить",
  keepBoth: "Сохранить оба", content: "Сравнить содержимое", sameReason: "Для остальных с той же причиной",
  atomicLocal: "Локальный провайдер поддерживает атомарную замену",
  atomicUnavailable: "Атомарность замены уточняется провайдером при выполнении",
  source: "Копируемый", existing: "В назначении", noFingerprint: "Отпечаток недоступен",
  inspectPlan: "Посмотреть план", approve: "Разрешить и запустить", reject: "Отклонить", openThread: "Открыть тред",
  owner: "Вы", thread: "Тред", checking: "Проверяем план…", unchanged: "План актуален",
  changed: "План изменился", frozen: "Изменение выделения не меняет план",
  stagedAt: "Зафиксирован", checkedAt: "Проверен", route: "Маршрут", verify: "Проверка",
  sameEndpoint: "В пределах источника", relay: "Через сервер Commander", bySize: "По размеру",
  removeSource: "Операция удаляет исходные данные", irreversible: "Автоматический откат недоступен",
  grants: "Доступ", noGrants: "Без сохранённого гранта для операции",
  access: "Запросить доступ", noPreview: "Для этого файла предпросмотр недоступен",
  terminalOpenPage: "Для терминала в этом каталоге откройте страницу Commander",
  terminalUnavailable: "Терминал недоступен в этой панели", compareOnlyLeft: "Только слева",
  compareOnlyRight: "Только справа", compareChanged: "Различаются", compareEqual: "Совпадают",
  keySettings: "Настройки клавиш", resetKeys: "Восстановить клавиши", keyHint: "Нажмите нужное сочетание в поле",
  unknownError: "Не удалось выполнить операцию", noThreadEndpoint: "Источник окружения недоступен",
  busy: "Загрузка…", cancelConfirm: "Остановить задание? Уже выполненные действия сохранятся.",
  bytes: "Б", kib: "КБ", mib: "МБ", gib: "ГБ", tib: "ТБ", items: "Объектов",
  scanTitle: "Сравнение каталогов", scanChecksum: "Хеш выбранного файла", scanDifference: "Отличие",
  scanMetadata: "Сравнить по размеру и времени", scanMetadataShort: "Размер + время", scanHashes: "Сверить по SHA-256", scanCalculate: "Вычислить SHA-256",
  scanToleranceShort: "допуск 2 с", scanAnd: " и ",
  scanReadBreakdown: (details: string) => "Прочитает до " + details,
  scanLocalBytes: (size: string) => size + " локально",
  scanRemoteBytes: (size: string, endpoint: string) => size + " с «" + endpoint + "»",
  scanEstimate: (size: string) => "Объём чтения: до " + size, scanConfirm: "Подтвердить чтение",
  scanProgress: (items: number, size: string) => "Объектов: " + items + " · Прочитано: " + size,
  scanProgressLabel: "Прогресс сканирования", scanCancel: "Отменить сканирование", scanRetry: "Повторить",
  scanInterrupted: "Сканирование прервано", scanExpired: "Результат недоступен",
  scanHideEqual: "Скрыть одинаковые", scanTolerance: "По размеру и времени изменения, допуск 2 с",
  scanPartial: "Результат неполный: достигнут предел записей",
  nameSort: "Имя", sizeSort: "Размер", dateSort: "Изменён",
  sync: {
    action: "Синхронизация", title: "План синхронизации", direction: "Направление",
    directions: { "left-to-right": "Слева → направо", "right-to-left": "Справа → налево", both: "В обе стороны" },
    compareHash: "Сравнить по SHA-256", planDeletes: "Рассчитать отдельный план удалений",
    estimate: (size: string) => "Чтение для сравнения по SHA-256 · " + size,
    files: (count: number) => "Показать список (" + count + ")",
    update: "Обновить изменённые", copy: "Копировать новые", queued: "В очереди",
    unchanged: (count: number) => "Оставить без изменений (" + count + ")",
    reasons: { target_newer: "Файл в назначении новее", differs: "Версии различаются", unknown: "Время файлов нельзя сравнить надёжно: версия не определена" },
    deletes: "Удаления — отдельный набор", deletesQueued: "Удаления в очереди.",
    selectDeletes: (count: number) => "Выбрать удаления (" + count + ")",
    deletePermission: "Требуется право на удаление.", confirmDeletes: "Подтвердить удаления",
    nothingToDelete: "Файлов для удаления нет.", deletesOff: "По умолчанию выключены.",
    recheck: "Перед запуском файлы сверяются повторно. Изменившийся файл потребует решения.",
    summary: (count: number, size: string) => count + " действий · " + size + " по сети",
    confirmPlan: "Подтвердить план", confirmRead: "Подтвердить чтение",
    preparing: "Сравнение…", build: "Построить план", estimateFailed: "Не удалось оценить объём чтения",
    units: ["Б", "КБ", "МБ", "ГБ"],
  },
  view: {
    truncated: "Показана только первая часть файла", changed: "Файл изменился во время просмотра", group: "Режим просмотра",
    text: "Текст", hex: "Hex", image: "Изображение",
    shown: (shown: number, total: string) => "Показано " + shown + " из " + total + " байт",
  },
};
export const operationText = { copy: "Копирование", move: "Перемещение", rename: "Переименование", mkdir: "Создание каталога", delete: "Удаление", pack: "Создание архива" };
export const stateText = {
  pending: "В очереди", running: "Выполняется", awaiting_decision: "Ждёт решения",
  completed: "Готово", failed: "Ошибка", cancel_requested: "Отмена запрошена",
  cancelled: "Отменено", interrupted: "Прервано", unknown: "Неизвестный результат",
};
export const reasonText = {
  exists: "Файл уже есть в назначении", source_changed: "Источник изменился",
  target_changed: "Назначение изменилось", type_mismatch: "Типы объектов различаются",
};
/** The text of a pending conflict: its detail (the version could not be confirmed) says more than its reason does. */
export const conflictDetailText: Record<string, string> = { version_unproven: "Не удалось подтвердить версию назначения" };
export function conflictText(conflict: { reason: keyof typeof reasonText; detail?: string }): string {
  return (conflict.detail !== undefined && conflictDetailText[conflict.detail]) || reasonText[conflict.reason];
}
export const approvalState = "Ждёт разрешения";
export const extensionStoreBusyText = "Хранилище расширений ещё не проверено. Проверьте состояние восстановления в менеджере расширений";
export const errorText: Record<string, string> = {
  // S11
  content_search_needs_consent: "Подтвердите оценку чтения по сети.",
  invalid: "Запрос отклонён", forbidden: "Доступ запрещён", conflict: "Данные изменились или действие недоступно",
  invalid_path: "Недопустимый путь", invalid_name: ru.invalidName, not_found: "Объект не найден",
  already_exists: reasonText.exists, not_a_directory: "Путь ведёт не к каталогу",
  is_a_directory: "Путь ведёт к каталогу", permission_denied: "Доступ запрещён",
  read_only: "Источник доступен только для чтения", no_space: "Недостаточно места",
  changed_since_plan: "Данные изменились после создания плана", connection_failed: "Подключение недоступно",
  host_key_rejected: "Ключ хоста отклонён", auth_failed: "Вход отклонён", consent_required: "Требуется разрешение",
  cancelled: stateText.cancelled, timeout: "Время ожидания истекло", unsupported: "Действие не поддерживается",
  limit_exceeded: "Достигнут предел операции", outcome_unknown: stateText.unknown, internal: ru.unknownError,
  // S14
  invalid_archive: "Архив повреждён или имеет неподдерживаемую структуру",
  extension_failed: "Ошибка расширения",
};

// S12: массовое переименование. Строки своего блока; общий словарь ru не меняется.
export const batchRenameText = {
  title: "Переименовать пачку",
  description: "Шаблон, поиск и замена, регистр и счётчик; проверка — до создания плана",
  template: "Шаблон имени",
  templateHint: "[N] — имя без расширения, [E] — расширение, [C] — счётчик, [C:3] — счётчик из 3 знаков, [N1-3] — срез имени",
  find: "Найти", replace: "Заменить на", regex: "регулярное выражение",
  counterStart: "Счётчик с", counterStep: "Шаг", counterWidth: "Знаков",
  caseMode: "Регистр", caseKeep: "как есть", caseLower: "нижний", caseUpper: "ВЕРХНИЙ", caseTitle: "Заглавные слова",
  preview: "Предпросмотр переименования", from: "Было", to: "Станет", state: "Состояние", ok: "Готово",
  makePlan: "Создать план", pendingPlan: "План создаётся",
  summary: (changed: number, conflicts: number) =>
    changed + " к переименованию · " + conflicts + (conflicts === 1 ? " конфликт" : " конфликтов") + " · расширения сохраняются",
  // Core messages (English, shown to the agent too) mapped to the owner text by exact match.
  coreMessages: {
    "Batch rename retry is not available: check the job": "Повтор пакетного переименования недоступен: сверьте задание",
    "Batch rename cancel is unavailable: the second phase is running": "Отмена недоступна: идёт вторая фаза переименования",
  } as Record<string, string>,
  // A pending item of a finished batch was returned to its place, not renamed.
  returnedPending: "Ожидающие элементы не переименованы",
  tempNames: (paths: string[]) => "Файлы могли остаться под временными именами: " + paths.join(", ")
    + ". Проверьте каталоги: если исходного имени нет, переименуйте файл вручную.",
  smbTempNames: (paths: string[]) => "Результат записи на SMB неизвестен: рядом с целью мог остаться временный файл: " + paths.join(", ")
    + ". Commander не удаляет его сам, потому что после обрыва связи нельзя доказать, что это файл этого задания. Проверьте каталог и удалите файл вручную, если он не нужен.",
  // A copy or move whose result is unknown: the temporary file sits beside the target.
  copyTempNames: (paths: string[]) => "Недописанный файл мог остаться под временным именем: " + paths.join(", ")
    + ". Проверьте каталог назначения и удалите файл вручную, если он не нужен.",
  problems: {
    empty: "Имя станет пустым",
    invalid_name: "Недопустимое имя",
    duplicate: "Совпадает с именем другого файла пачки",
    exists: "Имя уже есть в каталоге и не входит в пачку",
    invalid_regex: "Регулярное выражение не разобрано",
    unsafe_regex: "Регулярное выражение отклонено: допустим плоский вид с одним повтором без групп и альтернатив",
  } as Record<string, string>,
};
