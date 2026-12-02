# Тема Ledger в BB

## Подключение

В точке сборки панели после стилей экранов импортируйте
`import "./src/ui/theme/theme.css";`. Оболочка `.ledger-shell` и форма
входа получают тему автоматически. Для панелей, которые монтируются отдельно,
добавьте `className="ledger-theme"` к корневому элементу. Класс берёт
переменные из ближайшего контейнера BB и наследует его `color-scheme`.

В BB-адаптере используйте `experimental_Icon` из `@get-bb/plugin-sdk/app`
и `ledgerSectionIcons` / `ledgerActionIcons` из
`./src/ui/theme/icons.ts` (пути относительно корневой точки сборки). Пример
для кнопки с видимым названием:

```tsx
<Icon name={ledgerActionIcons.download} className="ledger-icon" aria-hidden />
```

Элемент графика с линией получает `data-ledger-series="actual"`,
`"forecast"` или `"threshold"`. Для маркера или столбца используйте
`fill="currentColor"` на фигуре внутри элемента серии. Для сетки и
подписей доступны `--ledger-chart-grid` и `--ledger-chart-label`.
Оставляйте названия серий в легенде или подписях.

## Браузерная проверка

Из каталога плагина запустите `node --test tests/ui-theme/browser.mjs`.
Передайте абсолютные пути в переменных окружения:

- `ESBUILD`, `PLAYWRIGHT_CORE` и `LEDGER_TEST_MODULES` — модули локального стенда.
  В каталоге `LEDGER_TEST_MODULES` должны быть React и React DOM.
- `CHROME` — исполняемый файл Chromium.
- `BB_THEME_CSS` — собранная таблица стилей BB со стандартными темами.
- `BB_CUSTOM_THEME_CSS` — нативный CSS Catppuccin из того же приложения BB,
  с правилами для Latte и Mocha.
- `LEDGER_THEME_SHOTS` — необязательный каталог для скриншотов.

Стенд рендерит рабочую оболочку Ledger и меняет CSS-переменные хоста
в открытой странице. Образцы статусов и линий служат для проверки
вычисленных стилей и контраста.
