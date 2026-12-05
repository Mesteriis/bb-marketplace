// K1b/K1c screens against the real server on the native-workspace stand (variables: tests/native-workspace/README.md):
// the contract's series in its card set from the keyboard through the preview dialog, invoice lines with kinds, the
// documents at an invoice, a rectifying invoice on a part, a conflict of numbers and the «не сверены» warning on «Обзор»
// and in the client's card — each at 1440, 1163 and 390 px in both themes without a horizontal scroll.
// LEDGER_K1C_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_K1C_SHOTS;
const digest = value => createHash("sha256").update(value).digest("hex");
// The server dates by the real clock: the scenario follows it (the year of the series, the issue date, the rectification's date).
const now = new Date();
const year = now.getUTCFullYear();
const today = `${String(now.getUTCDate()).padStart(2, "0")}.${String(now.getUTCMonth() + 1).padStart(2, "0")}.${year}`;

async function seed(rpc, token, bb) {
  const blob = Buffer.from("%PDF-1.4\n% archived\n");
  bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("test-archive", year, 1, `${year}-01`, "EUR", "100000", Buffer.from("{}"), digest(Buffer.from("{}")), blob, digest(blob));
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Falsa 1, Valencia" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки", country: "DE", taxId: "DE999999999", taxKind: "eu_business" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор проверки", importedArchive: "test-archive", conversion: { kind: "none" } },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "BBVA" });
}

test("K1c на стенде: серия с клавиатуры, строки, документы, исправительный счёт, конфликт и «не сверены» — три ширины, обе темы", { timeout: 300_000 }, async t => {
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token, bb);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: now.toISOString() }, workspacePath);
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  await bar.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client");
  await bar.getByText("Договор проверки").first().waitFor();
  const open = async section => {
    if (!(await nav.isVisible())) await page.getByRole("button", { name: "Панель разделов BB" }).click();
    await nav.getByRole("button", { name: section, exact: true }).click();
    await body.getByRole("heading", { name: section, level: 1, exact: true }).waitFor();
  };
  const button = (name, scope = body) => scope.getByRole("button", { name, exact: true });
  /** Presses a button from the keyboard: focus, then Enter. */
  const press = async locator => {
    await locator.focus();
    await page.keyboard.press("Enter");
  };
  const look = async tag => {
    for (const width of [1440, 1163, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${tag} · ${width} · ${theme}: прокрутка вбок`);
        if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `k1c-${tag}-${width}-${theme}.png`) });
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1440, height: 1000 });
  };

  // The contract's card: the series from the keyboard, through the preview dialog.
  await open("Договоры");
  const series = body.getByRole("region", { name: "Серия счетов договора" });
  const facts = () => series.locator(".ledger-series-facts div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent]));
  await series.locator(".ledger-series-facts").waitFor();
  assert.deepEqual(await facts(), [["Код серии", "Не задан"], ["Последний номер до Ledger", "Не задан"], ["Следующий номер", "—"]]);
  await press(button("Задать код серии", series));
  const code = series.getByLabel("Код серии", { exact: true });
  await code.focus();
  await page.keyboard.type("deal");
  assert.equal(await code.inputValue(), "DEAL");
  await series.getByLabel("Последний номер до Ledger", { exact: true }).fill("1");
  await look("серия-форма");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Изменить серию счетов?" });
  await dialog.getByRole("list", { name: "Что изменится" }).getByText("— → DEAL", { exact: true }).waitFor();
  await dialog.getByText("№№ 1", { exact: true }).waitFor();
  await look("серия-диалог");
  await press(dialog.getByRole("button", { name: "Подтвердить", exact: true }));
  await series.getByText("Серия счетов: DEAL.", { exact: true }).waitFor();
  assert.deepEqual(await facts(), [["Код серии", "DEAL"], ["Последний номер до Ledger", `${year} — № 1`], ["Следующий номер", `DEAL/${year}/2`]]);

  // «Счета»: an invoice of two lines with kinds, its documents, a rectifying invoice on a part, the print.
  await open("Счета");
  const settlements = body.getByRole("region", { name: "Документы и взаиморасчёты" });
  await settlements.getByText(new RegExp(`^Серия счетов: DEAL · следующий номер DEAL/${year}/2`, "u")).waitFor();
  await press(button("Новый счёт", settlements));
  await settlements.getByText("будет присвоен при выпуске", { exact: true }).waitFor();
  await settlements.getByLabel("Дата выпуска", { exact: true }).fill(today);
  await settlements.getByLabel("Вид строки 1", { exact: true }).selectOption("other");
  await settlements.getByLabel("Описание строки 1", { exact: true }).fill("Консультации, ноябрь");
  await settlements.getByLabel("Сумма", { exact: true }).fill("5 854,68");
  await press(button("Добавить строку", settlements));
  await settlements.getByLabel("Вид строки 2", { exact: true }).selectOption("markup");
  await settlements.getByLabel("Описание строки 2", { exact: true }).fill("Надбавка по согласованию");
  await settlements.getByLabel("Сумма", { exact: true }).nth(1).fill("2 001,32");
  await look("счёт-строки");
  await press(button("Сохранить черновик", settlements));
  await settlements.getByText("Черновик счёта сохранён: проверьте его и выпустите.", { exact: true }).waitFor();
  await press(button(`Карточка черновика от ${today}`, settlements));
  await press(button("Выпустить счёт", settlements));
  await press(page.getByRole("dialog", { name: "Выпустить счёт?" }).getByRole("button", { name: "Выпустить", exact: true }));
  await settlements.getByText("Счёт выпущен с номером серии договора и проведён.", { exact: true }).waitFor();
  const table = settlements.getByRole("table", { name: "Счета договора" });
  await table.getByText(`DEAL/${year}/2`, { exact: true }).waitFor();
  await press(button("Акт выполненных работ", settlements));
  await settlements.getByText(`Акт выполненных работ DEAL/${year}/2/1 создан.`, { exact: true }).waitFor();
  const download = page.waitForEvent("download");
  await press(button("Печать счёта", settlements));
  assert.equal((await download).suggestedFilename(), `DEAL-${year}-2.pdf`);
  await press(button("Исправить часть", settlements));
  const rectify = page.getByRole("dialog", { name: `Исправительный счёт к № DEAL/${year}/2` });
  await rectify.getByLabel("Уменьшить на", { exact: true }).fill("1 000");
  await rectify.getByLabel("Причина", { exact: true }).fill("Скидка по согласованию");
  await press(rectify.getByRole("button", { name: "Показать исправление", exact: true }));
  await rectify.getByText(new RegExp(`^DEAL/${year}/R/1: −1\u00a0000,00\u00a0€, итог счёта после исправления — 6\u00a0856,00\u00a0€`, "u")).waitFor();
  await look("исправительный-диалог");
  await press(rectify.getByRole("button", { name: `Выпустить DEAL/${year}/R/1`, exact: true }));
  await settlements.getByText(`Исправительный счёт DEAL/${year}/R/1 выпущен.`, { exact: true }).waitFor();
  await settlements.getByRole("list", { name: "Исправительные счета" }).getByText(new RegExp(`^DEAL/${year}/R/1 · исправительный от ${today.replaceAll(".", "\\.")}`, "u")).waitFor();
  await settlements.getByRole("list", { name: "Документы при счёте" }).getByText(`DEAL/${year}/2/1 · Акт выполненных работ`, { exact: true }).waitFor();
  await look("счёт-документы");

  // A carried-over № 2 of another amount: the conflict, the warning on «Обзор» and in the client's card.
  const blob = Buffer.from("%PDF-1.4\n% archived 2\n");
  bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("test-archive", year, 2, `${year}-02`, "EUR", "40000", Buffer.from("{}"), digest(Buffer.from("{}")), blob, digest(blob));
  await open("Обзор");
  await open("Счета");
  const conflict = settlements.getByRole("region", { name: "Конфликт номера 2" }).or(settlements.getByLabel("Конфликт номера 2"));
  await conflict.first().getByText(new RegExp(`^Два разных счёта с номером 2 за ${year} год`, "u")).waitFor();
  await look("конфликт");
  await open("Обзор");
  await body.getByText(/^Взаиморасчёты не сверены: 1 расхождение — цифры могут быть неверны/u).first().waitFor();
  await look("обзор-не-сверены");
  await open("Клиенты");
  await body.getByText(/^Взаиморасчёты не сверены: 1 расхождение/u).first().waitFor();
  await look("клиент-не-сверены");
  // The owner's word clears it: «Ledger» acts (the series' invoice is never pushed out).
  await open("Счета");
  await press(button("Действует выпущенный в Ledger", settlements));
  await press(page.getByRole("dialog", { name: "Действует выпущенный в Ledger?" }).getByRole("button", { name: /^Подтвердить/u }));
  await settlements.getByText(/^Решение по номеру 2 сохранено/u).waitFor();
  await settlements.getByText(/^Регистр сверен с документами/u).waitFor();
  assert.deepEqual(errors, []);
});
