// Устройства, клавиши, уведомления и аккаунты: «сеанс», «название аккаунта», «срок неактивности» — одними словами.
import { expect, test } from "vitest";
import ru from "../src/ui/i18n/ru.json";

const expected: Record<string, string> = {
  "Confirm sign-out of other devices": "Завершить другие сеансы",
  "Remove {0}": "Удалить {0}",
  "Remove {0} from the list": "Убрать {0} из списка",
  "Telegram session confirmed.": "Сеанс Telegram подтверждён.",
  "The session changed. Review the refreshed devices.": "Сеанс изменился. Проверьте обновлённый список устройств.",
  "Telegram did not confirm this session. Refresh the list before retrying.": "Telegram не подтвердил этот сеанс. Обновите список перед повтором.",
  "Could not confirm this session. Refresh the list to check its status.": "Не удалось подтвердить этот сеанс. Обновите список, чтобы проверить его состояние.",
  "Other Telegram sessions signed out.": "Остальные сеансы Telegram завершены.",
  "The device list changed. Review it before signing out.": "Список устройств изменился. Проверьте его перед завершением сеансов.",
  "Loading devices…": "Загрузка устройств…",
  "No Telegram devices returned.": "Telegram не вернул ни одного устройства.",
  "Telegram device": "Устройство Telegram",
  "· This session": "· Этот сеанс",
  "Waiting for the two-step verification password.": "Ожидается пароль двухэтапной аутентификации.",
  "New sign-in awaiting confirmation.": "Новый вход ожидает подтверждения.",
  "· Signed in": "· Вход:",
  "Confirm other session sign-out": "Подтверждение завершения других сеансов",
  "Inactive sessions": "Неактивные сеансы",
  "Loading inactivity period…": "Загрузка срока неактивности…",
  "Telegram did not provide an inactivity period.": "Telegram не сообщил срок неактивности.",
  "Inactivity period saved.": "Срок неактивности сохранён.",
  "Telegram changed the inactivity period. Loaded the current setting.": "Telegram изменил срок неактивности. Загружено текущее значение.",
  "Telegram did not save the inactivity period.": "Telegram не сохранил срок неактивности.",
  "Could not save the inactivity period.": "Не удалось сохранить срок неактивности.",
  "Save inactivity period": "Сохранить срок неактивности",
  "Telegram accounts": "Аккаунты Telegram",
  "· selected": "· выбран",
  "Switch to {0}": "Переключиться на {0}",
  "Account label": "Название аккаунта",
  "Save account label": "Сохранить название аккаунта",
  "New account label": "Название нового аккаунта",
  "Loading Telegram accounts…": "Загрузка аккаунтов Telegram…",
  "Set aside or exchange a draft": "Отложить черновик или поменять его с отложенным",
  "Apply the selected quote": "Применить выбранную цитату",
  "Read notification": "Отметить прочитанным",
  "Could not mark this message as read. Try again.": "Не удалось отметить это сообщение прочитанным. Повторите попытку.",
  "No recent notifications.": "Нет недавних уведомлений."
};

test("names device, account, shortcut and notification controls by what they do", () => {
  expect(Object.fromEntries(Object.keys(expected).map((key) => [key, (ru as Record<string, string>)[key]]))).toEqual(expected);
});
