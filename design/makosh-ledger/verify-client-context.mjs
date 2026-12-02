import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const url = new URL('./index.html', import.meta.url);

const screens = ['Обзор', 'История', 'Клиенты', 'Время и встречи', 'Закрытие месяца',
  'Договоры', 'Счета', 'Расходы и компенсации', 'Банковская сверка',
  'Налоговое планирование', 'Квартальный пакет', 'Архив AEAT', 'Резервные копии'];

try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(2500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url.href);
    const main = page.locator('#main');
    const side = page.locator('#bb-sidebar');
    const right = page.locator('#bb-details');
    const go = async name => {
      if (width === 390) await page.getByRole('button', { name:'Панель разделов BB' }).click();
      await side.getByRole('button', { name, exact:true }).click();
      await main.getByRole('heading', { name, level:1, exact:true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, name);
    };
    const settings = page.locator('[data-bb-slot="headerContent"]').getByRole('link', { name:'Настройки', exact:true });
    for (const screen of screens) {
      await go(screen);
      assert.equal(await settings.isVisible(), true, 'Ссылка headerContent видна на экране «' + screen + '»');
      assert.equal(await settings.getAttribute('href'), '/settings/plugins/makosh-ledger');
    }
    await settings.click();
    assert.equal(await page.locator('#settings-host').getAttribute('data-bb-route'), '/settings/plugins/makosh-ledger');
    assert.equal(await side.isVisible(), false);
    assert.equal(await right.isVisible(), false);
    await page.getByRole('button', { name:'Вернуться в приложение' }).click();
    await main.getByRole('heading', { name:'Резервные копии', level:1 }).waitFor();

    await go('Клиенты');
    const binding = main.getByRole('form', { name:'Расчётная привязка' });
    const field = name => binding.getByLabel(name, { exact:true });
    const save = () => binding.getByRole('button', { name:'Сохранить привязку' }).click();
    assert.equal(await field('Договор').inputValue(), 'ITQ-26');
    assert.equal(await field('Контур').inputValue(), 'employment');
    assert.equal(await field('Валюта').inputValue(), 'RUB');
    assert.equal(await field('Расчётный счёт').inputValue(), 'tbank-0421');
    await binding.getByRole('button', { name:'Снять привязку' }).click();
    await main.getByText('Расчётная привязка не настроена.', { exact:true }).waitFor();
    await go('Счета');
    await main.getByText('Настройте расчётную привязку в карточке клиента.', { exact:true }).waitFor();
    await go('Клиенты');
    await field('Договор').selectOption('ITQ-26');
    await field('Контур').selectOption('employment');
    await field('Валюта').selectOption('EUR');
    await field('Расчётный счёт').selectOption('bbva-6812');
    await save();
    await binding.getByRole('alert').getByText(/не соответствуют договору/).waitFor();
    await main.getByText('Расчётная привязка не настроена.', { exact:true }).waitFor();
    await field('Валюта').selectOption('RUB');
    await field('Расчётный счёт').selectOption('tbank-0421');
    await save();
    await main.getByText('Привязка сохранена.', { exact:true }).waitFor();
    await field('Расчётный счёт').selectOption('bbva-6812');
    await save();
    await binding.getByRole('alert').getByText(/не соответствуют договору/).waitFor();
    assert.equal(await main.getByText('Привязка сохранена.', { exact:true }).count(), 0);
    await go('Банковская сверка');
    await main.getByText('Т‑Банк •• 0421 · RUB', { exact:true }).waitFor();

    const cases = [
      { client:'ITQ', contract:'ITQ-26', kind:'Трудовой договор', account:/Т‑Банк .*RUB/, other:/AUTO-26|BBVA|Autoname|€/,
        screens:{'Счета':/Счета по трудовому договору не выставляются/, 'Банковская сверка':/Зарплатное поступление/,
          'Закрытие месяца':/Расчёт зарплаты/, 'Время и встречи':/Табель рабочего времени/} },
      { client:'Autoname', contract:'AUTO-26', kind:'Договор autónomo', account:/BBVA .*EUR/, other:/ITQ-26|Т‑Банк|ITQ|₽/,
        screens:{'Счета':/Счёт Autoname ещё не выставлен/, 'Банковская сверка':/Операций, ожидающих банковской сверки, нет/,
          'Закрытие месяца':/Расчёт услуг Autoname/, 'Время и встречи':/Учтённое время Autoname/} },
    ];
    for (const profile of cases) {
      await go('Клиенты');
      await main.getByRole('button', { name:profile.client, exact:true }).click();
      assert.equal(await field('Договор').inputValue(), profile.contract);
      await go('Договоры');
      await main.getByRole('button', { name:'Открыть ' + profile.contract, exact:true }).click();
      await right.getByRole('heading', { name:new RegExp(profile.contract) }).waitFor();
      assert.match(await right.innerText(), new RegExp(profile.kind));
      assert.match(await right.innerText(), profile.account);
      assert.doesNotMatch(await main.innerText(), profile.other);
      if (process.env.SCREENSHOT_DIR) {
        await page.screenshot({path:resolve(process.env.SCREENSHOT_DIR, 'ledger-' + profile.contract + '-' + width + '.png')});
      }
      for (const [screen, expected] of Object.entries(profile.screens)) {
        await go(screen);
        const content = await main.innerText();
        assert.match(content, profile.account, screen);
        assert.match(content, expected, screen);
        assert.doesNotMatch(content, profile.other, screen);
        assert.equal(await right.getByRole('heading', { name:new RegExp(profile.contract) }).count(), 0, 'Устаревшие детали после смены экрана');
      }
    }
    await go('Клиенты');
    await field('Расчётный счёт').selectOption('bbva-6830');
    await save();
    await go('Банковская сверка');
    await main.getByText('BBVA •• 6830 · EUR', { exact:true }).waitFor();
    await main.getByText('Выписки для этого счёта пока нет.', { exact:true }).waitFor();
    await go('Обзор');
    await main.getByText('BBVA •• 6830 · EUR', { exact:true }).waitFor();
    await main.getByRole('figure', { name:'Поступления и расходы' }).getByText('За период нет операций.').waitFor();
    assert.doesNotMatch(await main.innerText(), /3 600,00 €|1 140,00 €/);
    assert.deepEqual(errors, []);
    console.log('PASS ' + width + ' px: настройки на 13 экранах, сохранение и ошибки привязки, два договора и пять разделов без смешения клиентов');
    await page.close();
  }
} finally {
  await browser.close();
}
