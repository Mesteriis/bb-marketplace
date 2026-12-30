import type { UiOwnerKey } from "../../../core/i18n/keys/ui-owner.ts";

export const UI_OWNER_RU: Record<UiOwnerKey, string> = {
  "owner.confirm.title": "Подтвердить",
  "owner.confirm.yes": "Подтвердить",
  "owner.phrase.label": "Фраза",
  "owner.phrase.wrong": "Фраза неверна",
  "owner.touchid.waiting": "Подтвердите пальцем или паролем на Mac, где работает сервер BB",
  "owner.touchid.cancel": "Отменить можно в окне на Mac",
  "owner.busy": "Уже спрашиваем на Mac: {asking}. Ответьте в том окне и повторите",
  "owner.presence.not_mac": "Сервер BB работает не на Mac — используйте фразу",
  "owner.presence.no_device": "Нет Touch ID — используйте фразу: на Mac с сервером нет отпечатка и пароля или нет сеанса с экраном",
  "owner.presence.no_program": "Нет Touch ID — используйте фразу: проверка отсутствует или изменена, переустановите плагин",
  "owner.presence.failed": "Проверить отпечаток не удалось: повторите или используйте фразу",
  "owner.error.check_failed": "Не удалось спросить сервер о подтверждении. Повторите.",
  "owner.error.no_reply": "Нет ответа сервера: результат не подтверждён, повторите.",
  "owner.refused.kdf_params_weak": "Сервер прислал ослабленные параметры вывода ключа. Подпись не сделана.",
  "owner.refused.context_incomplete": "Сервер прислал неполные данные для подписи. Подпись не сделана.",
  "owner.refused.unreachable": "Нет ответа сервера. Команда не отправлена, повторите.",
  "owner.stale.unasked": "Состояние изменилось. Проверьте его и нажмите ещё раз",
};
