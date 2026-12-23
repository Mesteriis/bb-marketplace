// Необратимые подтверждения целиком: фраза, склеенная так же, как в разметке, вместе с подставленным именем.
import { expect, test } from "vitest";
import { makeTelegramPlural, makeTelegramTranslator } from "../src/ui/i18n/index.tsx";

const ru = makeTelegramTranslator("ru");
const say = (...parts: (string | [string])[]) => parts.map((part) => Array.isArray(part) ? part[0] : ru(part)).join("");

test.each([
  ["снятие прав администратора", say("Remove administrator rights from ", ["Анна"], ["?"]), "Снять права администратора с участника Анна?", "Confirm removal"],
  ["снятие ограничений", say("Remove all custom restrictions for ", ["Анна"], ["?"]), "Снять все особые ограничения с участника Анна?", "Confirm lifting restrictions"],
  ["удаление участника", say("Remove ", ["Анна"], " from this chat? They can rejoin under the chat’s rules."), "Удалить Анна из этого чата? Вернуться можно по правилам чата.", "Confirm member removal"],
  ["удаление сообщений участника", say("Delete all messages sent by ", ["Анна"], " in this group for everyone?"), "Удалить все сообщения участника Анна в этой группе у всех?", "Confirm deletion"],
  ["блокировка в чате", say("Ban ", ["Анна"], " from this chat? They cannot rejoin while the ban is active."), "Заблокировать Анна в этом чате? Пока действует блокировка, вернуться нельзя.", "Confirm ban"],
  ["блокировка в сообществе", say("Ban ", ["Анна"], " from the community ", ["Клуб"], ["?"]), "Заблокировать Анна в сообществе Клуб?", "Confirm community ban"],
  ["разблокировка в сообществе", say("Lift any ban for ", ["Анна"], " across ", ["Клуб"], ["?"]), "Снять все блокировки с участника Анна во всём сообществе Клуб?", "Confirm community unban"],
  ["разблокировка", say("Lift the ban for ", ["Анна"], ["?"]), "Разблокировать Анна?", "Confirm unban"],
  ["отвязка канала", say("Unlink ", ["Обсуждение"], " from this channel?"), "Отвязать группу Обсуждение от этого канала?", "Confirm unlink"],
  ["привязка группы", say("Link ", ["Обсуждение"], " as the channel’s discussion group?"), "Привязать группу Обсуждение к каналу для обсуждений?", "Confirm link"],
  ["отключение бизнес-бота", say("Disconnect the Business bot from your account?"), "Отключить бизнес-бота от вашего аккаунта?", "Confirm disconnect"],
  ["удаление ссылки для клиентов", say("Delete the link ", ["Заказ"], ["?"]), "Удалить ссылку Заказ?", "Confirm delete link"],
  ["удаление бота из чата", say("Remove the Business bot from this chat?"), "Убрать бизнес-бота из этого чата?", "Confirm remove bot"],
  ["удаление сообщества", say("Permanently delete ", ["Клуб"], ["?"]), "Удалить навсегда Клуб?", "Confirm delete community"],
  ["отзыв ссылки", say("Revoke this invite?"), "Отозвать это приглашение?", "Confirm revoke"],
  ["удаление отозванной ссылки", say("Permanently delete this revoked invitation from Telegram?"), "Навсегда удалить эту отозванную ссылку из Telegram?", "Confirm deletion"],
  ["удаление приветствия", say("Delete this welcome message for the chat?"), "Удалить это приветствие чата?", "Keep welcome message"],
  ["завершение другого сеанса", say("Sign this device out of Telegram?"), "Завершить сеанс на выбранном устройстве?", "Confirm sign-out"],
  ["выход из аккаунта", say("Signing out ends this Telegram session, clears its local cache and requires a new QR sign-in."), "Выход завершит этот сеанс Telegram и очистит его локальный кэш. Чтобы войти снова, понадобится новый QR-код.", "Confirm sign-out"],
  ["открепление всего", say("Unpin all messages in this chat?"), "Открепить все сообщения в этом чате?", "Confirm unpin all"],
  ["сброс статистики", say("Reset the sent and received data counters?"), "Обнулить счётчики отправленных и полученных данных?", "Confirm reset"],
  ["удаление стикера", say("Remove sticker ", ["2 (🐱"], ") from ", ["Котики"], " for everyone?"), "Удалить стикер 2 (🐱) из Котики у всех?", "Confirm sticker removal"],
  ["удаление звука", say("Remove ", ["Звон"], " from your Telegram account?"), "Удалить Звон из вашего аккаунта Telegram?", "Remove from Telegram"],
  ["удаление истории", say("Permanently delete this Telegram story?"), "Навсегда удалить эту историю из Telegram?", "Confirm deletion"],
  ["удаление альбома историй", say("Delete the album “", ["Лето"], "”? Its stories will stay in Telegram."), "Удалить альбом «Лето»? Его истории останутся в Telegram.", "Confirm album deletion"],
  ["удаление папки", say("Delete this folder and keep its chats?"), "Удалить эту папку? Чаты из неё останутся.", "Confirm folder deletion"],
  ["отмена отложенного", say("Confirm album cancellation"), "Отменить отправку альбома", "Keep message"],
])("%s", (_name, shown, expected) => {
  expect(shown).toBe(expected);
});

test.each([
  ["Confirm removal", "Убрать"], ["Confirm lifting restrictions", "Снять ограничения"], ["Confirm member removal", "Удалить участника"],
  ["Confirm ban", "Заблокировать"], ["Confirm community ban", "Заблокировать в сообществе"], ["Confirm community unban", "Разблокировать в сообществе"],
  ["Confirm unban", "Разблокировать"], ["Confirm unlink", "Отвязать"], ["Confirm link", "Привязать"], ["Confirm disconnect", "Отключить"], ["Confirm delete link", "Удалить"],
  ["Confirm remove bot", "Убрать бота"], ["Confirm delete community", "Удалить сообщество"], ["Confirm revoke", "Отозвать"], ["Keep welcome message", "Оставить приветствие"],
  ["Confirm sign-out", "Завершить сеанс"], ["Confirm unpin all", "Открепить все"], ["Confirm reset", "Обнулить"], ["Confirm sticker removal", "Удалить стикер"],
  ["Confirm deletion", "Подтвердить удаление"], ["Confirm album deletion", "Удалить альбом"], ["Confirm folder deletion", "Удалить папку"], ["Keep message", "Оставить"],
])("button %s", (key, expected) => {
  expect(ru(key)).toBe(expected);
});

// Оплата и обмен: фраза склеивается так же, как в разметке; число склоняется.
const stars = (count: number) => makeTelegramPlural("ru")(count, "{0} Stars", "{0} Stars", [count]);

test.each([
  ["покупка медиа", say("Spend ", ["5"], " Stars to unlock this media?"), "Списать звёзды: 5 — и открыть это медиа?"],
  ["покупка перепродажи", say("Send ", ["Мишка"], " to ", ["Анна"], " for ", [stars(21)], ["?"]), "Отправить Мишка — получатель: Анна — цена: 21 звезда?"],
  ["ставка", say("Place a bid of ", ["40"], " Stars for ", ["Анна"], ["?"]), "Сделать ставку в звёздах: 40 — получатель: Анна?"],
  ["подарок", say("Send ", ["Мишка"], " to ", ["Анна"], " for ", [stars(2)], ["?"]), "Отправить Мишка — получатель: Анна — цена: 2 звезды?"],
  ["передача подарка", say("Transfer ", ["Мишка"], " to ", ["Анна"], ["?"]), "Передать Мишка — получатель: Анна?"],
  ["обмен на звёзды", say("Convert ", ["Мишка"], [" "], [makeTelegramPlural("ru")(1, "to {0} Stars?", "to {0} Stars?", [1])], " This permanently removes the gift."),
    "Обменять Мишка на 1 звезду? Подарок будет удалён навсегда."],
  ["убрать сведения о подарке", say("Permanently remove the original sender, recipient and message from ", ["Мишка"], " for ", [stars(5)], ["?"]),
    "Навсегда убрать отправителя, получателя и сообщение из подарка Мишка — цена: 5 звёзд?"],
  ["отключение подписки", say("Stop future charges for this subscription?"), "Отключить будущие списания за эту подписку?"],
])("%s", (_name, shown, expected) => {
  expect(shown).toBe(expected);
});

// В разметке пробелы вокруг названия дают " " отдельными узлами.
test.each([
  ["удаление мини-приложения", say("Remove ", ["Погода"], [" "], "from", [" "], "the Telegram attachment menu and sidebar", ["?"]), "Удалить Погода из меню вложений и боковой панели Telegram?"],
  ["удаление из боковой панели", say("Remove ", ["Погода"], [" "], "from", [" "], "the Telegram sidebar", ["?"]), "Удалить Погода из боковой панели Telegram?"],
  ["закрытие мини-приложения", say("Close this Mini App? Unsaved changes may be lost."), "Закрыть мини-приложение? Несохранённые изменения могут пропасть."],
  ["отправка данных боту", say("Send this data to the bot?"), "Отправить эти данные боту?"],
  ["передача номера", say("Send your Telegram phone number to ", ["@weather"], ["?"]), "Отправить ваш номер телефона Telegram боту @weather?"],
])("%s", (_name, shown, expected) => {
  expect(shown).toBe(expected);
});

// Одна и та же фраза стоит у замены набора стикеров и у замены группы обсуждения: называть нельзя ни то, ни другое.
test("keeps shared replacement and limit phrases true on every screen", () => {
  expect(say("This will replace ", ["Котики"], ["."])).toBe("Это заменит Котики.");
  expect(say("Telegram folder limit reached (", ["10"], "). You can still edit existing folders.")).toBe("Достигнут лимит папок Telegram (10). Вы можете редактировать существующие папки.");
  expect(say("Add the selected contacts to ", ["Клуб"], ["?"])).toBe("Добавить выбранные контакты в чат Клуб?");
});

// Места, которые первый отбор пропустил: вопрос стоит не в блоке с ролью.
test.each([
  ["блокировка в канале", ru("Permanently ban {0} from {1}?", ["Анна", "Новости"]), "Навсегда заблокировать Анна в канале Новости?"],
  ["разблокировка в канале", ru("Lift the channel ban for {0} in {1}?", ["Анна", "Новости"]), "Разблокировать Анна в канале Новости?"],
  ["исключение чата из сообщества", ru("Remove {0} from the community?", ["Чат клуба"]), "Убрать Чат клуба из сообщества?"],
  ["улучшение подарка", ru("Upgrade {0} to a collectible?", ["Мишка"]), "Улучшить Мишка до коллекционного?"],
  ["удаление фото профиля", say("Permanently delete this photo from your Telegram profile?"), "Навсегда удалить это фото из профиля Telegram?"],
  ["добавление музыки", say("Add ", ["Песня"], [" "], "to your Telegram profile?"), "Добавить Песня в профиль Telegram?"],
  ["удаление сообщения", say("Delete this message?"), "Удалить это сообщение?"],
  ["блокировка пользователя", say("Block user"), "Заблокировать пользователя"],
  ["срок неактивных сеансов", say("Sign out devices after (days) "), "Завершать неактивные сеансы через (дней) "],
  ["отвязка группы", say("Unlink group"), "Отвязать группу"],
  ["отвязка канала", say("Unlink channel"), "Отвязать канал"],
  ["платная подписка", say("Confirm Stars subscription"), "Оформить подписку за звёзды"],
])("%s", (_name, shown, expected) => {
  expect(shown).toBe(expected);
});

// Один короткий ключ на двух экранах с разным смыслом: блокировка и блок сообщения, сеанс и прокси.
test("keeps blocking a person apart from a message block, and an enabled proxy apart from a session", () => {
  expect([ru("Block user"), ru("Unblock user")]).toEqual(["Заблокировать пользователя", "Разблокировать пользователя"]);
  expect(say("Block ", ["1"], " type ")).toBe("Блок 1 — тип ");
  expect([ru(" · Active "), ru(" · Enabled")]).toEqual([" · Активность: ", " · Включён"]);
});
