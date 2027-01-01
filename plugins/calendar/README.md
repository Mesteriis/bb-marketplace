# Календарь

В календаре BB можно просматривать расписание на день или неделю, создавать и менять события Google Calendar и macOS, открывать встречи и их расшифровки.

## Git и установка

Эту версию поддерживает организация [avm-bb](https://github.com/avm-bb). [Исходники плагина](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/calendar) находятся в [bb-marketplace](https://github.com/avm-bb/bb-marketplace) в ветке `main`.

Если магазин `mesteriis` ещё не подключён, добавьте его один раз.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Установите плагин из этого магазина.

```sh
bb plugin install makosh-calendar@mesteriis
```

## Подключение

При первом запуске выберите календари. Для macOS разрешите доступ к календарям на Mac. Для Google подключите учётную запись через Mail с правом `google.calendar` или настройте OAuth отдельно. Подробности есть в [описании плагина](PLUGIN_OVERVIEW.md).
