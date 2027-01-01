# Makosh Goal

Сохраняйте план работы в треде как версию брифа. В нём можно уточнить цель, требования и критерии приёмки, согласовать этапы и следить за проверками.

## Git и установка

Эту версию поддерживает организация [avm-bb](https://github.com/avm-bb). [Исходники плагина](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/goal) находятся в [bb-marketplace](https://github.com/avm-bb/bb-marketplace) в ветке `main`.

Если магазин `mesteriis` ещё не подключён, добавьте его один раз.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Установите плагин из этого магазина.

```sh
bb plugin install makosh-goal@mesteriis
```

## Первый бриф

Откройте **Makosh Goal** из меню «+» у поля ввода или командой `/mg`. Обсудите задачу с агентом и сохраните бриф. Для повторной работы выберите редакцию из списка. [Подробное руководство](PLUGIN_OVERVIEW.md) описывает проверку этапов и параллельную работу в Git.
