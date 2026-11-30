import { ERROR_REASONS } from "../core/errors.ts";
import { extensionStoreBusyText } from "./strings.ts";

/** Russian lines for the archive error pairs (S14 spec §10). The host's own message is never shown. */
const structure = "Архив повреждён или имеет неподдерживаемую структуру";
const unusual = "Архив устроен необычно: превышен предел служебных данных, числа записей или длины имени";
const damaged = "Данные записи повреждены (контрольная сумма или размер)";
const format = "Формат или вариант архива не поддерживается";
const stopped = "Модуль архивов остановился. Повторите; пароль придётся ввести заново";

const lines: Record<string, string> = {
  "consent_required/archive_copy": "Нужно подтверждение копии архива",
  "invalid_archive/name_collision": "Два элемента архива получают одинаковое имя в каталоге назначения",
  "invalid_archive/duplicate_name": "В архиве повторяются имена записей; распаковка невозможна",
  "invalid_archive/crc_mismatch": damaged, "invalid_archive/size_mismatch": damaged, "invalid_archive/aes_auth_failed": damaged,
  "limit_exceeded/meta_too_large": unusual, "limit_exceeded/directory_too_large": unusual,
  "limit_exceeded/too_many_entries": unusual, "limit_exceeded/name_too_long": unusual,
  "limit_exceeded/total_bytes": "Превышен предел распаковки (общий размер)",
  "limit_exceeded/ratio": "Архив сжат сильнее допустимого коэффициента; возможно, это архивная бомба. Поднять предел можно в настройках",
  "limit_exceeded/too_many_streams": "Слишком много одновременных чтений архива; повторите чуть позже",
  "limit_exceeded/too_many_open_archives": "Открыто слишком много архивов (максимум 4)",
  "limit_exceeded/too_many_extension_inspections": "Уже готовятся четыре проверки расширений. Повторите после завершения одной из них.",
  "limit_exceeded/too_many_viewer_sessions": "Слишком много открытых документов",
  "auth_failed/password_required": "Архив зашифрован: введите пароль",
  "auth_failed/bad_password": "Неверный пароль или повреждённые данные",
  "unsupported/link_not_supported": "Ссылки при распаковке не поддерживаются",
  "unsupported/link_escapes": "Ссылка выходит за каталог назначения",
  "unsupported/encryption_unsupported": "Этот вариант шифрования не поддерживается",
  "unsupported/v7_tar": format, "unsupported/pax_size": format, "unsupported/unsupported_format": format,
  "unsupported/unsupported_compression": format,
  "unsupported/special_file": "Специальные файлы (устройства, каналы) при распаковке не поддерживаются",
  "unsupported/archives_unavailable": "Архивы недоступны: нет helper для платформы",
  "internal/helper_checksum_failed": "Модуль архивов повреждён: контрольная сумма не совпала. Переустановите плагин",
  "internal/helper_version_mismatch": "Модуль архивов несовместим с версией плагина",
  "internal/helper_crashed": stopped, "internal/protocol_error": stopped,
  "extension_failed/timeout": "Расширение не ответило вовремя",
  "extension_failed/crashed": "Процесс расширения завершился с ошибкой",
  "extension_failed/incompatible": "Расширение несовместимо с этой версией Commander или платформой",
  "extension_failed/modified": "Файлы расширения изменились. Проверьте пакет в менеджере расширений",
  "extension_failed/protocol_error": "Расширение нарушило протокол обмена",
  "extension_failed/disabled": "Расширение отключено",
  "extension_failed/store_busy": extensionStoreBusyText,
};
// Stage 2b: what an endpoint cannot do (unsupported/capability_*), and a rejected TLS certificate.
const missing: Record<string, string> = {
  list: "показывать содержимое каталогов", stat: "сообщать сведения о файлах", read: "читать файлы",
  write: "разрешает запись", mkdir: "создавать каталоги", rename: "переименовывать", remove: "удалять",
  atomicReplace: "атомарно заменять файлы", serverSideCopy: "копировать на стороне сервера",
  seek: "читать с произвольного места", checksum: "считать контрольные суммы", watch: "следить за изменениями",
  trash: "отправлять в корзину", permissions: "менять права",
};
for (const [capability, text] of Object.entries(missing)) {
  lines["unsupported/capability_" + capability] = capability === "write"
    ? "Эта точка доступа не разрешает запись" : "Эта точка доступа не умеет " + text;
}
lines["auth_failed/credential_unavailable"] = "Хранилище секретов недоступно: повторите позже";
lines["auth_failed/credential_missing"] = "Секрет профиля не найден: введите его заново";
lines["unsupported/smb1"] = "Сервер отвечает только по SMB 1 — он не поддерживается (нужен SMB 3.0 и новее)";
lines["unsupported/name_not_representable"] = "Имя содержит одиночный суррогат UTF-16: открыть, прочитать, переименовать или удалить его нельзя (в списке оно видно)";
lines["connection_failed/signature_required"] = "Ответ сервера без подписи SMB: соединение отклонено";
lines["consent_required/encryption_consent"] = "Шифрование «если возможно» требует вашего согласия в профиле";
lines["connection_failed/host_offline"] = "Хост сейчас не в сети: задание ждёт его возвращения";
lines["changed_since_plan/version_unproven"] = "Не удалось подтвердить версию назначения";
lines["is_a_directory/not_empty"] = "Каталог не пуст: в нём появилось что-то, чего нет в плане";
lines["connection_failed/tls_rejected"] = "Сертификат сервера отклонён: отпечаток не совпал с закреплённым";
for (const reason of ERROR_REASONS.invalid_archive) lines["invalid_archive/" + reason] ??= structure;

export const archiveCodeText: Record<string, string> = { invalid_archive: structure };

export function archiveReasonText(code: string, reason: string): string | null {
  return Object.hasOwn(lines, code + "/" + reason) ? lines[code + "/" + reason]! : null;
}
