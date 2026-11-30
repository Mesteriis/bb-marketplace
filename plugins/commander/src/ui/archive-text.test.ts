import { expect, it } from "vitest";
import { ERROR_REASONS } from "../core/errors.ts";
import { archiveReasonText } from "./archive-text.ts";
import { problemOf } from "./model.ts";

const host = (code: string, reason?: string) =>
  Object.assign(new Error(JSON.stringify({ code, message: "x", retryable: false, ...(reason ? { reason } : {}) })), { code: "invalid" });

it("shows the agreed Russian line for the pairs the owner meets most", () => {
  expect(problemOf(host("invalid_archive", "duplicate_name"))).toEqual({
    code: "invalid_archive", message: "В архиве повторяются имена записей; распаковка невозможна",
  });
  expect(problemOf(host("invalid_archive", "bad_tar")).message).toBe("Архив повреждён или имеет неподдерживаемую структуру");
  expect(problemOf(host("invalid_archive", "crc_mismatch")).message).toBe("Данные записи повреждены (контрольная сумма или размер)");
  expect(problemOf(host("limit_exceeded", "total_bytes")).message).toBe("Превышен предел распаковки (общий размер)");
  expect(problemOf(host("limit_exceeded", "ratio")).message)
    .toBe("Архив сжат сильнее допустимого коэффициента; возможно, это архивная бомба. Поднять предел можно в настройках");
  expect(problemOf(host("auth_failed", "password_required")).message).toBe("Архив зашифрован: введите пароль");
  expect(problemOf(host("auth_failed", "bad_password")).message).toBe("Неверный пароль или повреждённые данные");
  expect(problemOf(host("unsupported", "archives_unavailable")).message).toBe("Архивы недоступны: нет helper для платформы");
  expect(problemOf(host("unsupported", "link_escapes")).message).toBe("Ссылка выходит за каталог назначения");
  expect(problemOf(host("internal", "helper_crashed")).message).toBe("Модуль архивов остановился. Повторите; пароль придётся ввести заново");
});

it("has a line for every allowed code and reason pair, and none for a pair the schema forbids", () => {
  let pairs = 0;
  for (const [code, reasons] of Object.entries(ERROR_REASONS)) {
    for (const reason of reasons) {
      pairs++;
      expect(archiveReasonText(code, reason), `${code}+${reason}`).toEqual(expect.any(String));
    }
  }
  expect(pairs).toBe(75);
  expect(archiveReasonText("limit_exceeded", "too_many_viewer_sessions")).toBe("Слишком много открытых документов");
  expect(archiveReasonText("limit_exceeded", "too_many_extension_inspections"))
    .toBe("Уже готовятся четыре проверки расширений. Повторите после завершения одной из них.");
  // Task 3c: a provider refuses to remove a directory that still holds something.
  expect(archiveReasonText("is_a_directory", "not_empty")).toBe("Каталог не пуст: в нём появилось что-то, чего нет в плане");
  // The one pair under changed_since_plan: a version that could not be confirmed.
  expect(archiveReasonText("changed_since_plan", "version_unproven")).toBe("Не удалось подтвердить версию назначения");
  expect(archiveReasonText("changed_since_plan", "nope")).toBeNull();
  expect(archiveReasonText("invalid_archive", "ratio")).toBeNull();
  expect(archiveReasonText("limit_exceeded", "nope")).toBeNull();
});

it("names a collision of two archive entries on the target in plain words", () => {
  expect(problemOf(host("invalid_archive", "name_collision")).message)
    .toBe("Два элемента архива получают одинаковое имя в каталоге назначения");
});

it("falls back to the code's own line when the reason is unknown, and never prints the host message", () => {
  const problem = problemOf(host("invalid_archive", "nope"));
  expect(problem.code).toBe("invalid_archive");
  expect(problem.message).not.toContain("x");
  expect(problemOf(host("invalid_archive")).message).toBe("Архив повреждён или имеет неподдерживаемую структуру");
});

it("says in plain words which capability an endpoint lacks and that a TLS certificate was rejected", () => {
  expect(problemOf(host("unsupported", "capability_rename")).message).toBe("Эта точка доступа не умеет переименовывать");
  expect(problemOf(host("unsupported", "capability_write")).message).toBe("Эта точка доступа не разрешает запись");
  expect(problemOf(host("unsupported", "capability_atomicReplace")).message)
    .toBe("Эта точка доступа не умеет атомарно заменять файлы");
  expect(problemOf(host("connection_failed", "tls_rejected")).message)
    .toBe("Сертификат сервера отклонён: отпечаток не совпал с закреплённым");
});

it("says that the version of the target could not be confirmed, not that it changed", () => {
  expect(problemOf(host("changed_since_plan", "version_unproven")).message).toBe("Не удалось подтвердить версию назначения");
});

it("tells the owner when the secret store is unavailable or the secret is missing", () => {
  expect(problemOf(host("auth_failed", "credential_unavailable")).message).toBe("Хранилище секретов недоступно: повторите позже");
  expect(problemOf(host("auth_failed", "credential_missing")).message).toBe("Секрет профиля не найден: введите его заново");
});

it.each([
  ["timeout", "Расширение не ответило вовремя"],
  ["crashed", "Процесс расширения завершился с ошибкой"],
  ["incompatible", "Расширение несовместимо с этой версией Commander или платформой"],
  ["modified", "Файлы расширения изменились. Проверьте пакет в менеджере расширений"],
  ["protocol_error", "Расширение нарушило протокол обмена"],
  ["store_busy", "Хранилище расширений ещё не проверено. Проверьте состояние восстановления в менеджере расширений"],
  ["disabled", "Расширение отключено"],
])("shows the Russian extension error for %s", (reason, message) => {
  expect(problemOf(host("extension_failed", reason))).toEqual({ code: "extension_failed", message });
});

it("has a generic fallback for extension errors without a known reason", () => {
  expect(problemOf(host("extension_failed", "unknown"))).toEqual({
    code: "extension_failed", message: "Ошибка расширения",
  });
});
