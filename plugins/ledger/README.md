# Макош Расчёты

Плагин помогает вести семейный бюджет и учитывать доходы и расходы autónomo. В «Обзоре» видны счета, прогноз и ближайшие сроки. В «Бюджете» можно планировать обязательные платежи, лимиты и взносы на цели.

Откройте [описание плагина](PLUGIN_OVERVIEW.md), чтобы узнать, как вести расчёты по регионам, сверять операции и закрывать месяц.

## Git и установка

Эту версию поддерживает организация [avm-bb](https://github.com/avm-bb). [Исходники плагина](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/ledger) находятся в [bb-marketplace](https://github.com/avm-bb/bb-marketplace) в ветке `main`.

Если магазин `mesteriis` ещё не подключён, добавьте его один раз.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Установите плагин из этого магазина.

```sh
bb plugin install makosh-ledger@mesteriis
```
