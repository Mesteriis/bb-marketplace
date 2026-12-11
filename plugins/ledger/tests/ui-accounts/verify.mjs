// «Банковские счета» against the real server: the list by country, a card with masked and revealed requisites, copying
// for a transfer, a BBVA XLSX statement, a Santander XLSX statement (a broken chain refused, then read), a suggested
// transfer and the settlement account picked from the owner's accounts. 1440 and 390 px, light and dark. Run with the native-workspace stand variables (tests/native-workspace/README.md).
// LEDGER_ACCOUNTS_SHOTS saves screenshots into that directory.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { bbvaWorkbook } from "../accounts/bbva-fixture.ts";
import { santanderRows, santanderWorkbook } from "../accounts/santander-fixture.ts";

const shots = process.env.LEDGER_ACCOUNTS_SHOTS;
const nb = "\u00a0";
const allowedFontSizes = [11, 12, 13, 15, 20, 22];
const iban = "ES9121000418450200051332";

async function seed(rpc, token, storage) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  for (const row of [
    { kind: "business", id: "biz", name: "Компания проверки" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор проверки" },
  ]) await call("registry.add", row);
  // A key the contract used before: only in the settlement history, so it becomes an archived account.
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "Прежний счёт" });
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "BBVA autónomo" });
  const personal = await call("accounts.create", {
    bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
    openedOn: "2019-04-02", requisites: { scheme: "sepa", iban, bic: "BBVAESMMXXX", bankAddress: "Учебная улица, 1" },
  });
  // A family member's Santander account: another holder, the same personal sphere.
  await call("accounts.create", {
    bank: "Santander", holder: "Синтетический член семьи", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
    requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BSCHESMMXXX" },
  });
  const revolut = await call("accounts.create", {
    bank: "Revolut", holder: "Синтетический Владелец", country: "LT", purpose: "personal", kind: "current", currencies: ["EUR", "USD"],
    requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21", correspondents: [
      { currency: "EUR", bic: "REVOLT21" }, { currency: "USD", bic: "CHASUS33", bank: "Учебный банк-корреспондент" }] },
  });
  await call("accounts.create", {
    bank: "Т-Банк", holder: "Синтетический Владелец", country: "RU", purpose: "personal", kind: "credit", currencies: ["RUB"],
    requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
      inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
    credit: { contractNumber: "0123456789", limitMinor: "30000000",
      topUp: { account: "30232810300000000001", purpose: "Пополнение по договору 0123456789" } },
  });
  const csv = ["Тип,Продукт,Дата начала,Дата выполнения,Описание,Сумма,Комиссия,Валюта,State,Остаток средств",
    "Пополнение,Текущий,2026-11-01 09:00:00,2026-11-01 09:00:05,Пополнение,100.00,0.00,EUR,ВЫПОЛНЕНО,100.00",
    "Обмен валюты,Текущий,2026-11-02 10:00:00,2026-11-02 10:00:00,Обмен на USD,-20.00,0.00,EUR,ВЫПОЛНЕНО,80.00",
    "Обмен валюты,Текущий,2026-11-02 10:00:00,2026-11-02 10:00:00,Обмен из EUR,21.50,0.00,USD,ВЫПОЛНЕНО,21.50"].join("\n");
  const preview = await call("accounts.previewImport", { id: revolut.id, format: "revolut-csv", content: csv });
  await call("accounts.applyImport", { id: revolut.id, format: "revolut-csv", content: csv, confirmation: preview.token });
  storage.exec(`INSERT INTO ledger_bank_operations VALUES
    ('BBVA autónomo','to-personal','2026-08-13','-200000','EUR','Перевод себе'),
    ('Старый счёт','old','2023-02-01','10000','EUR','История')`);
  return personal.id;
}

test("банковские счета: список, карточка, реквизиты, выписка, перевод, выбор расчётного счёта", { timeout: 180_000 }, async t => {
  // The server's day is the page's: «Закрыт» takes it when the account is closed.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T05:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const personal = await seed(rpc, token, bb.storage.database());
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z",
    context: { permissions: ["clipboard-read", "clipboard-write"] } }, workspacePath);
  await page.addStyleTag({ content: ":root { --success: #1f8a5b; --warning: #b26b00; --destructive: #c4314b; }" +
    ":root.dark { --success: #4cc38a; --warning: #f0b357; --destructive: #ff6b81; }" });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await openSection(page, "Банковские счета");
  await sectionShown(page, "Банковские счета");
  const list = body.getByRole("table", { name: "Счета владельца" });
  await list.waitFor();
  const rowsOf = table => table.locator("tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText.trim()))
    .filter(cells => cells.length));
  const rows = await rowsOf(list);
  assert.deepEqual(rows.filter(row => row.length === 1).map(([label]) => label), ["Испания", "Литва", "Россия", "Архив"]);
  const byBank = Object.fromEntries(rows.filter(row => row.length > 1).map(row => [row[0].split("\n")[0], row.slice(1)]));
  assert.deepEqual(byBank.Revolut, ["•• 8901", "Личный · EUR, USD",
    // The current balance (owner's decision of 11.12.2026): no ZenMoney here — the statement's, nothing after it.
    `80,00${nb}€\nпо выписке на 02.11.2026: 80,00${nb}€ · после неё операций нет\n21,50${nb}$\nпо выписке на 02.11.2026: 21,50${nb}$ · после неё операций нет`,
    "Открыт", "Открыть"]);
  assert.deepEqual(byBank["Т-Банк"], ["•• 4321", "Личный · RUB · кредитная карта", `Лимит 300${nb}000,00${nb}₽ · нет выписки`, "Открыт", "Открыть"]);
  assert.deepEqual(byBank["BBVA autónomo"], ["Реквизиты не заполнены", "Предпринимательский · EUR", "Нет выписки", "Открыт", "Открыть"]);
  assert.deepEqual(byBank["Прежний счёт"], ["Реквизиты не заполнены", "Предпринимательский · EUR", "Только в истории договора",
    "Закрыт 03.12.2026", "Открыть"]);
  assert.equal((await body.innerText()).includes(iban), false, "полный IBAN не должен быть виден в списке");

  async function shoot(name, root) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1280, "light"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(([selector, sizes]) => {
        const node = document.querySelector(selector);
        const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
          .filter(([, , size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, [root, allowedFontSizes]);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `accounts-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  if (shots) await mkdir(shots, { recursive: true });
  await shoot("list", ".ledger-accounts");

  // The card: requisites stay masked until «Показать».
  await list.getByRole("button", { name: "Открыть счёт BBVA •• 1332" }).click();
  const card = body.getByRole("region", { name: "Карточка счёта" });
  await card.getByRole("heading", { name: "BBVA •• 1332" }).waitFor();
  await card.getByText("Скрыты: •• 1332. Полные реквизиты открываются только по действию.", { exact: true }).waitFor();
  assert.equal((await card.innerText()).includes(iban), false);
  const transfers = card.getByRole("table", { name: "Предложенные переводы" });
  assert.deepEqual((await rowsOf(transfers)).slice(1), []);
  await card.getByRole("button", { name: "Показать" }).click();
  await card.getByText(iban, { exact: true }).waitFor();
  await shoot("card-revealed", ".ledger-accounts");
  await card.getByRole("button", { name: "Скрыть" }).click();
  await card.getByRole("button", { name: "Копировать для перевода" }).click();
  await card.getByText("Реквизиты для перевода скопированы.", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    `Получатель: Синтетический Владелец\nБанк: BBVA\nIBAN: ${iban}\nBIC: BBVAESMMXXX\nАдрес банка: Учебная улица, 1`);

  // A BBVA statement: three operations, then the transfer from the autónomo account is suggested.
  const directory = await mkdtemp(join(tmpdir(), "ledger-accounts-ui-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "movimientos.xlsx");
  await writeFile(file, bbvaWorkbook([
    ["F.Valor", "Fecha", "Concepto", "Movimiento", "Importe", "Divisa", "Disponible", "Divisa", "Observaciones"],
    ["13/08/2026", "14/08/2026", "Transferencia recibida", "Desde cuenta autónomo", 2000, "EUR", 3000, "EUR", null],
    ["12/08/2026", "13/08/2026", "Pago con tarjeta", "Café Síntesis", -12.5, "EUR", 1000, "EUR", "Tarjeta 4111111111111111"],
    ["10/08/2026", "10/08/2026", "Nómina", "Ingreso", 1012.5, "EUR", 1012.5, "EUR", null],
  ]));
  await card.getByRole("button", { name: "Загрузить выписку" }).click();
  const form = card.getByRole("form", { name: "Загрузка выписки" });
  await form.locator("input[type=file]").setInputFiles(file);
  await form.getByRole("button", { name: "Просмотреть выписку" }).click();
  await form.getByText("BBVA XLSX · Операций: 3 · Новые: 3 · Повторы: 0", { exact: true }).waitFor();
  await form.getByRole("button", { name: "Импортировать выписку" }).click();
  await card.getByRole("table", { name: "Операции счёта" }).getByText("Pago con tarjeta · Café Síntesis · Tarjeta •• 1111").waitFor();
  await card.getByText(`по выписке на 14.08.2026: 3${nb}000,00${nb}€ · после неё операций нет`, { exact: true }).waitFor();
  assert.deepEqual((await rowsOf(card.getByRole("table", { name: "Предложенные переводы" }))).slice(1), [
    ["BBVA autónomo · 13.08.2026", "этот счёт · 14.08.2026", `2${nb}000,00${nb}€`, "Подтвердить\nОтклонить"],
  ]);
  await shoot("card-statement", ".ledger-accounts");
  await card.getByRole("button", { name: "Подтвердить" }).click();
  // A confirmed pair leaves the suggestions: the section disappears with its last pair.
  await card.getByRole("table", { name: "Предложенные переводы" }).waitFor({ state: "detached" });
  // Small slice 16: the card lists its decided transfers, who decided told apart (the sync's own say «автоматически»).
  await card.getByText("Решённые переводы: 1", { exact: true }).click();
  assert.deepEqual((await rowsOf(card.getByRole("table", { name: "Решённые переводы" }))).slice(1).map(row => row[2]), ["Подтверждён владельцем"]);
  await shoot("decided-transfers", ".ledger-accounts");
  // Review of small slice 16, item 4: a confirmed transfer goes back to the proposals; the owner confirms it again.
  await card.getByRole("button", { name: "Вернуть в предложенные" }).click();
  await card.getByRole("table", { name: "Предложенные переводы" }).waitFor();
  assert.equal(await card.getByRole("table", { name: "Решённые переводы" }).count(), 0);
  // Review 2 of small slice 16: the message stays, the focus goes to the proposals' heading.
  await card.getByText("Перевод возвращён в предложенные: синхронизация его не подтвердит, решите сами.", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Переводы между своими счетами");
  assert.equal(await card.getByText("Перевод подтверждён.", { exact: true }).count(), 0);
  await shoot("transfer-returned", ".ledger-accounts");
  await card.getByRole("button", { name: "Подтвердить" }).click();
  await card.getByRole("table", { name: "Предложенные переводы" }).waitFor({ state: "detached" });

  // A Santander statement: the bank is told from the file; a broken chain of balances is refused with its row.
  await card.getByRole("button", { name: "← Все счета" }).click();
  await list.getByRole("button", { name: "Открыть счёт Santander •• 6789" }).click();
  const santanderFile = join(directory, "export_excel.xlsx");
  const broken = santanderRows.map(row => [...row]);
  broken[1][4] = "832,95";
  await writeFile(santanderFile, santanderWorkbook({ rows: broken, iban: "ES79 2100 0813 6101 2345 6789" }));
  await card.getByRole("button", { name: "Загрузить выписку" }).click();
  const santanderForm = card.getByRole("form", { name: "Загрузка выписки" });
  await santanderForm.locator("input[type=file]").setInputFiles(santanderFile);
  await santanderForm.getByRole("button", { name: "Просмотреть выписку" }).click();
  await santanderForm.getByText("Выписка Santander неполная или повреждена: в строке 9 остаток 832,95 EUR не равен остатку "
    + "предыдущей операции 852,94 EUR плюс сумма −20,00 EUR.", { exact: true }).waitFor();
  const santanderGood = join(directory, "export_excel (1).xlsx");
  await writeFile(santanderGood, santanderWorkbook({ iban: "ES79 2100 0813 6101 2345 6789" }));
  await santanderForm.locator("input[type=file]").setInputFiles(santanderGood);
  await santanderForm.getByRole("button", { name: "Просмотреть выписку" }).click();
  await santanderForm.getByText("Santander XLSX · Операций: 5 · Новые: 5 · Повторы: 0", { exact: true }).waitFor();
  await shoot("santander-preview", ".ledger-accounts");
  await santanderForm.getByRole("button", { name: "Импортировать выписку" }).click();
  await card.getByRole("table", { name: "Операции счёта" }).getByText("PAGO MOVIL EN CAFE SINTETICO, TARJ. :•• 1111").waitFor();
  await card.getByText(`по выписке на 05.12.2026: 812,94${nb}€ · после неё операций нет`, { exact: true }).waitFor();

  // The credit card: debt and limit, requisites for a top-up.
  await card.getByRole("button", { name: "← Все счета" }).click();
  await list.getByRole("button", { name: "Открыть счёт Т-Банк •• 4321" }).click();
  await card.getByRole("heading", { name: "Реквизиты для пополнения" }).waitFor();
  await card.getByRole("button", { name: "Показать" }).click();
  await card.getByText("Пополнение по договору 0123456789", { exact: true }).waitFor();
  await shoot("credit", ".ledger-accounts");

  // A currency exchange within Revolut is linked by hand.
  await card.getByRole("button", { name: "← Все счета" }).click();
  await list.getByRole("button", { name: "Открыть счёт Revolut •• 8901" }).click();
  await card.getByText("Связать обмен валют вручную", { exact: true }).click();
  const link = card.getByRole("form", { name: "Ручная связь обмена" });
  await link.getByRole("button", { name: "Связать" }).click();
  await link.getByText("Обмен связан: он не доход и не расход.", { exact: true }).waitFor();

  // A new account through the form, with a wrong IBAN first.
  await card.getByRole("button", { name: "← Все счета" }).click();
  await body.getByRole("button", { name: "Добавить счёт" }).click();
  const create = body.getByRole("form", { name: "Новый счёт" });
  await create.getByRole("textbox", { name: "Банк", exact: true }).fill("BBVA");
  await create.getByRole("textbox", { name: "Получатель, как в банке" }).fill("Синтетический Владелец");
  await create.getByRole("textbox", { name: "IBAN" }).fill("ES9221000418450200051332");
  await create.getByRole("textbox", { name: "BIC / SWIFT" }).fill("BBVAESMMXXX");
  await shoot("create", ".ledger-accounts");
  await create.getByRole("button", { name: "Добавить счёт" }).click();
  await create.getByText("Неверный IBAN: контрольные разряды не сходятся.", { exact: true }).waitFor();
  // Small slice 14: a savings account — chosen in the form, no holder or requisites, kept open; never a settlement choice.
  await create.getByRole("combobox", { name: "Вид счёта" }).selectOption("savings");
  assert.equal(await create.getByRole("textbox", { name: "IBAN" }).count(), 0);
  await create.getByText(/^Накопительный счёт ведётся без реквизитов/u).waitFor();
  // Review of small slice 14, item 2: the IBAN field is gone, and so is the alert about it.
  assert.equal(await create.getByText("Неверный IBAN: контрольные разряды не сходятся.", { exact: true }).count(), 0);
  await create.getByRole("textbox", { name: "Банк", exact: true }).fill("Т-Банк копилка");
  await create.getByRole("combobox", { name: "Страна" }).selectOption("RU");
  await create.getByRole("textbox", { name: "Валюты" }).fill("RUB");
  await shoot("create-savings", ".ledger-accounts");
  await create.getByRole("button", { name: "Добавить счёт" }).click();
  await body.getByText("Т-Банк копилка", { exact: true }).first().waitFor();

  // The contract's settlement account is one of the owner's accounts.
  await openSection(page, "Клиенты");
  await body.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client");
  await body.getByText("Изменить настройки расчётов", { exact: true }).click();
  const choice = body.getByRole("combobox", { name: "Расчётный счёт" });
  const options = await choice.locator("option").allTextContents();
  assert.equal(options[0], "Выберите счёт владельца");
  assert.deepEqual(new Set(options.slice(1)), new Set(["BBVA •• 1332 · EUR", "BBVA autónomo · EUR", "Revolut •• 8901 · EUR, USD", "Santander •• 6789 · EUR",
    "Старый счёт · EUR", "Т-Банк •• 4321 · RUB"]));
  assert.equal(await choice.inputValue(), "BBVA autónomo");
  assert.ok(personal);
  assert.deepEqual(errors, []);
});
