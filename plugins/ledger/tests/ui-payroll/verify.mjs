// «Банковская сверка» of an employment contract against the real server: statement upload, payslip payments by month,
// receipts without a payslip and the owner's marks; the overview's follow-ups. 1440 and 390 px, light and dark.
// Run with the native-workspace stand variables (see tests/native-workspace/README.md).
// LEDGER_PAYROLL_SHOTS saves screenshots into that directory.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { statementPdf } from "../payroll/statement-fixture.ts";

const shots = process.env.LEDGER_PAYROLL_SHOTS;
const nb = " ";
const allowedFontSizes = [11, 12, 13, 15, 20, 22];
const employment = { clientId: "employer", contractId: "work" };
const base64 = bytes => Buffer.from(bytes).toString("base64");

async function seed(rpc, token) {
  for (const row of [
    { kind: "business", id: "biz", name: "Компания проверки" },
    { kind: "client", id: "employer", businessId: "biz", name: "Учебный работодатель" },
    { kind: "contract", id: "work", clientId: "employer", reference: "Трудовой договор" },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, ...employment, contour: "employment", currency: "RUB", accountId: "Счёт зарплаты" });
  for (const [id, month, bytes] of [["october", 10, payslipPdf()], ["september", 9, payslipPdf(["Квитанция без листка", "Сумма 100,00"])]]) {
    await rpc("registry.employment.upload", { token, ...employment, id, type: "payslip", year: 2026, month,
      name: "synthetic.pdf", contentType: "application/pdf", contentBase64: base64(bytes) });
  }
}

test("сверка зарплаты: загрузка справки, выплаты по листкам, поступления без листка, отметки, обзор", { timeout: 180_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T05:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z" }, workspacePath + "/month");
  // BB's status colours, which the synthetic host does not define; Ledger's tones are mixed from them.
  await page.addStyleTag({ content: ":root { --success: #1f8a5b; --warning: #b26b00; --destructive: #c4314b; }" +
    ":root.dark { --success: #4cc38a; --warning: #f0b357; --destructive: #ff6b81; }" });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await bar.waitFor();
  const clientChoice = bar.getByRole("combobox", { name: "Клиент", exact: true });
  if (await clientChoice.count()) await clientChoice.selectOption("employer");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await openSection(page, "Банковская сверка");
  const screen = body.getByRole("region", { name: "Сверка зарплаты" });
  await screen.getByText("Справка Т-Банка о движении средств (PDF) или выписка CSV по счёту Счёт зарплаты.", { exact: true }).waitFor();

  // Upload: the synthetic statement PDF through the kit's file field, preview, import.
  const directory = await mkdtemp(join(tmpdir(), "ledger-payroll-ui-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "statement.pdf");
  await writeFile(file, statementPdf());
  await screen.getByRole("button", { name: "Загрузить выписку" }).click();
  const form = screen.getByRole("form", { name: "Загрузка выписки" });
  await form.locator("input[type=file]").setInputFiles(file);
  await form.getByRole("button", { name: "Просмотреть выписку" }).click();
  await form.getByText("Операций: 5 · Новые: 5 · Повторы: 0", { exact: true }).waitFor();
  await form.getByRole("button", { name: "Импортировать выписку" }).click();
  await form.getByText("Выписка импортирована: новых операций 5.", { exact: true }).waitFor();
  await form.getByRole("button", { name: "Закрыть" }).click();

  const payments = screen.getByRole("table", { name: "Выплаты по расчётным листкам" });
  const rowsOf = table => table.locator("tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText.trim())).filter(cells => cells.length));
  // The context month (December) has neither a payslip nor receipts; October shows only its own.
  await screen.getByText("Расчётного листка за декабрь 2026 нет.", { exact: true }).waitFor();
  await screen.getByText("Поступлений без листка за декабрь 2026 нет.", { exact: true }).waitFor();
  for (let step = 0; step < 2; step++) await bar.getByRole("button", { name: "Предыдущий месяц" }).click();
  await bar.getByText("Октябрь 2026", { exact: true }).waitFor();
  await screen.getByRole("heading", { name: "Выплаты по расчётным листкам · Октябрь 2026" }).waitFor();
  assert.deepEqual(await rowsOf(payments), [
    ["Ведомость", "Дата", "Сумма", "Получено", "Состояние", "Действия"],
    ["Октябрь 2026"],
    ["№ 324", "20.10.2026", `42${nb}500,00${nb}₽`, "21.10.2026", "Получено", "Отвязать"],
    ["№ 331", "05.11.2026", `59${nb}500,00${nb}₽`, "05.11.2026", "Получено", "Отвязать"],
  ]);
  assert.deepEqual((await rowsOf(screen.getByRole("table", { name: "Поступления без листка" }))).map(row => row[0]), ["Дата", "06.10.2026"]);
  const everything = screen.getByRole("button", { name: "Все месяцы" });
  const look = node => {
    const style = getComputedStyle(node);
    return { background: style.backgroundColor, border: style.borderTopColor, line: style.textDecorationLine };
  };
  const released = await everything.evaluate(look);
  await everything.click();
  assert.equal(await everything.getAttribute("aria-pressed"), "true");
  await page.mouse.move(0, 0);
  const pressed = await everything.evaluate(look);
  assert.notEqual(pressed.background, released.background, "нажатая кнопка «Все месяцы» должна отличаться фоном");
  assert.notEqual(pressed.border, released.border, "нажатая кнопка «Все месяцы» должна отличаться рамкой");
  await payments.getByText("№ 324", { exact: true }).waitFor();
  assert.deepEqual(await rowsOf(payments), [
    ["Ведомость", "Дата", "Сумма", "Получено", "Состояние", "Действия"],
    ["Октябрь 2026"],
    ["№ 324", "20.10.2026", `42${nb}500,00${nb}₽`, "21.10.2026", "Получено", "Отвязать"],
    ["№ 331", "05.11.2026", `59${nb}500,00${nb}₽`, "05.11.2026", "Получено", "Отвязать"],
    ["Сентябрь 2026 · листок не распознан, в сверке не участвует"],
  ]);
  const receipts = screen.getByRole("table", { name: "Поступления без листка" });
  assert.deepEqual(await rowsOf(receipts), [
    ["Дата", "Описание", "Сумма", "Отметка", "Действия"],
    ["06.10.2026", "External bank transfer PAO \"Bank PSB\"", `42${nb}500,00${nb}₽`, "Похоже на зарплату", "Зарплата за месяц\nНе зарплата"],
  ]);

  /** Badge ink against its painted background, composited up the tree, for every toned badge on the page. */
  const contrasts = () => page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const paint = value => { canvas.fillStyle = value; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)]; };
    const lum = rgb => rgb.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    return [...document.querySelectorAll(".ledger-badge, .lw-badge, [data-ledger-tone], .ledger-button[aria-pressed=true]")].filter(node => node.checkVisibility())
      .map(node => {
        canvas.clearRect(0, 0, 1, 1);
        const layers = [];
        for (let at = node; at; at = at.parentElement) layers.push(getComputedStyle(at).backgroundColor);
        let bg;
        for (const layer of layers.reverse()) bg = paint(layer);
        const fg = paint(getComputedStyle(node).color);
        const [a, b] = [lum(bg), lum(fg)];
        return [node.textContent.trim().slice(0, 30), Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100];
      });
  });
  const assertContrast = async where => {
    const measured = await contrasts();
    assert.ok(measured.length >= 4, `${where}: значков ${measured.length}`);
    const weak = measured.filter(([, ratio]) => ratio < 4.5);
    assert.deepEqual(weak, [], `${where}: контраст значков ниже 4.5`);
    console.log(`PASS ${where}: значков ${measured.length}, наименьший контраст ${Math.min(...measured.map(([, ratio]) => ratio))}`);
  };

  async function shoot(name) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(sizes => {
        const root = document.querySelector(".ledger-payroll");
        const odd = [...root.querySelectorAll("*")].filter(node => node.checkVisibility() && [...node.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(node => [node.tagName, parseFloat(getComputedStyle(node).fontSize)]).filter(([, size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, allowedFontSizes);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      await assertContrast(`${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `payroll-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  // Toned badges differ from each other and from a plain one (the host's status colours above).
  const tones = await screen.locator(".ledger-badge").evaluateAll(nodes => Object.fromEntries(nodes.map(node =>
    [node.dataset.tone ?? "plain", getComputedStyle(node).backgroundColor])));
  assert.equal(new Set(Object.values(tones)).size, Object.keys(tones).length, JSON.stringify(tones));
  // Toned badges of other screens (time entries, Jira, the meetings queue) as samples beside the real ones.
  await page.locator(".ledger-payroll").evaluate(node => {
    const sample = document.createElement("p");
    sample.innerHTML = '<span class="lw-badge lw-warning">Требует проверки</span> <span class="ledger-badge" data-tone="error">Не получено</span>' +
      ' <span class="ledger-badge" data-ledger-tone="success">Учтено</span> <span class="ledger-badge" data-ledger-tone="warning">Ждёт</span>';
    node.append(sample);
  });
  if (shots) await mkdir(shots, { recursive: true });
  await shoot("imported");

  // Unlink the 21.10 receipt: payment 324 waits again, the receipt moves below with «Похоже на зарплату».
  await payments.getByRole("button", { name: "Отвязать поступление от ведомости № 324" }).click();
  await screen.getByText("Поступление отвязано от выплаты.", { exact: true }).waitFor();
  await payments.getByText("Не получено", { exact: true }).waitFor();
  // Link the 06.10 receipt by hand.
  await payments.getByRole("button", { name: "Привязать поступление к ведомости № 324" }).click();
  const link = payments.getByRole("form", { name: "Привязка к ведомости № 324" });
  assert.deepEqual(await link.locator("option").allTextContents(), [
    `21.10.2026 · 42${nb}500,00${nb}₽ · External bank transfer PAO "Bank PSB"`,
    `06.10.2026 · 42${nb}500,00${nb}₽ · External bank transfer PAO "Bank PSB"`,
  ]);
  await link.getByRole("combobox", { name: "Поступление" }).selectOption({ index: 1 });
  assert.match(await link.getByRole("combobox", { name: "Поступление" }).inputValue(), /2026-10-06/u);
  await link.getByRole("button", { name: "Привязать" }).click();
  await payments.getByText("Получено · вручную", { exact: true }).waitFor();
  // Mark the remaining receipt as December's salary: December shows «нет листка».
  await receipts.getByRole("button", { name: "Отметить поступление 21.10.2026 как зарплату" }).click();
  const month = receipts.getByRole("group", { name: "Месяц зарплаты" });
  for (let step = 0; step < 2; step++) await month.getByRole("button", { name: "Следующий месяц" }).click();
  await month.getByText("Декабрь 2026", { exact: true }).waitFor();
  await receipts.getByRole("button", { name: "Отметить", exact: true }).click();
  await screen.getByText("Отмечено: зарплата за декабрь 2026.", { exact: true }).waitFor();
  await receipts.getByText("Зарплата за декабрь 2026", { exact: true }).waitFor();
  await screen.getByText("Нет расчётного листка: декабрь 2026. Загрузите листки в разделе «Договоры».", { exact: true }).waitFor();
  await payments.getByText("Декабрь 2026 · нет листка", { exact: true }).waitFor();
  await shoot("marked");

  // The overview: receipts of the month and the follow-ups.
  await bar.getByRole("button", { name: "Следующий месяц" }).click();
  await bar.getByText("Ноябрь 2026", { exact: true }).waitFor();
  await openSection(page, "Месяц договора");
  const pending = body.getByRole("region", { name: "Ближайшие сверки" });
  await pending.getByText("Нет расчётного листка", { exact: true }).waitFor();
  assert.deepEqual((await pending.locator("li").allInnerTexts()).map(text => text.split("\n").slice(0, 2)), [
    ["Нет расчётного листка", "За декабрь 2026"],
  ]);
  const totals = body.getByRole("region", { name: "Итоги месяца · RUB" });
  await totals.getByText(`59${nb}500,00${nb}₽`, { exact: true }).first().waitFor();
  if (shots) {
    for (const [width, theme] of [[1440, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      await page.screenshot({ fullPage: true, path: resolve(shots, `overview-employment-${width}-${theme}.png`) });
    }
  }
  // Without BB's status colours (the plain stand host) the tones still read at 4.5:1 in both themes.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openSection(page, "Банковская сверка");
  await screen.getByRole("button", { name: "Все месяцы" }).click();
  await page.evaluate(() => document.querySelectorAll("style").forEach(node => {
    if (node.textContent.includes("--success: #1f8a5b")) node.remove();
  }));
  for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    await assertContrast(`без токенов BB ${theme}`);
  }
  assert.deepEqual(errors, []);
});
