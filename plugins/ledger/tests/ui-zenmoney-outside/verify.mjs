// Small slice 20 on the native-workspace stand (variables: tests/native-workspace/README.md): money from the owner's own
// ZenMoney account not bound in Ledger («Кошелёк»). The sync brings transfers from it → one question «Чей это счёт» in
// «Требует решения», counted on «Обзор» («Требует внимания») and in Inbox «Очередь»; the answer from the keyboard; «Применить
// к прежним операциям» — the preview (count and sums by month), the confirmation; «Изменить ответ». 1440 and 390 px without
// horizontal scrolling. Synthetic data only. LEDGER_ZENMONEY_SHOTS saves screenshots there.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { fakeVault } from "../jira/fake.ts";
import { createFakeZenmoney, fakeApp, seedFakeZenmoney, tx } from "../zenmoney/fake.ts";

const shots = process.env.LEDGER_ZENMONEY_SHOTS;
const nb = " ";
const fromWallet = { incomeAccount: "zm-bbva", outcomeAccount: "zm-cash", incomeInstrument: 3, outcomeInstrument: 3 };

test("срез 20: вопрос про непривязанный счёт ZenMoney — счётчики, ответ с клавиатуры, предпросмотр прежних операций, смена ответа", { timeout: 240_000 }, async t => {
  const zm = createFakeZenmoney();
  seedFakeZenmoney(zm);
  t.mock.method(globalThis, "fetch", zm.fetch(globalThis.fetch.bind(globalThis)));
  const { harness, post, rpc, unlock } = await setup(t);
  fakeVault(harness);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const bbva = await call("accounts.create", { bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  // Connected and BBVA bound before the screen opens; the wallet's transfers come with the sync from the screen.
  await call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  const { url } = await call("zenmoney.connect");
  const back = zm.authorize(url);
  assert.equal((await harness.behavior.fetchHttp("GET", `/zenmoney/callback${back.search}`)).status, 200);
  await call("zenmoney.sync");
  // The first sync made a Ledger wallet for «Кошелёк» (fix 1 of the current-balance task); the owner unbound it: never made
  // again, and its money asks «чей это счёт» as before.
  await call("zenmoney.map", { zmAccount: "zm-cash", account: null });
  await call("zenmoney.map", { zmAccount: "zm-bbva", account: bbva.id });
  zm.transaction({ ...fromWallet, id: tx("20"), date: "2026-10-28", income: 20, outcome: 20 });
  zm.transaction({ ...fromWallet, id: tx("40"), date: "2026-11-05", income: 40, outcome: 40 });
  zm.transaction({ ...fromWallet, id: tx("15"), date: "2026-11-20", income: 15, outcome: 15 });
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z" }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  if (shots) await mkdir(shots, { recursive: true });

  async function fits(name) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${name} ${width}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `outside-${name}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  /** The ZenMoney questions on «Обзор» and in Inbox «Очередь»: the button's label, none when nothing waits. */
  async function counted() {
    await openSection(page, "Обзор");
    await sectionShown(page, "Обзор");
    const attention = body.getByRole("region", { name: "Сводка денег" }).getByRole("region", { name: "Требует внимания" });
    await attention.waitFor();
    await page.waitForTimeout(300);
    const overview = (await attention.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))))
      .filter(label => label?.startsWith("Вопросы ZenMoney"));
    await openSection(page, "Очередь");
    await sectionShown(page, "Очередь");
    const inbox = body.getByRole("region", { name: "Очередь решений" });
    await inbox.getByText("Загрузка очереди…").waitFor({ state: "detached" });
    const queue = (await inbox.getByRole("region", { name: "Очередь", exact: true }).getByRole("button")
      .evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")))).filter(label => label?.startsWith("Вопросы ZenMoney"));
    return { overview, queue };
  }
  async function openZenmoney() {
    await openSection(page, "Банковские счета");
    await sectionShown(page, "Банковские счета");
    await openSection(page, "ZenMoney");
    await sectionShown(page, "ZenMoney");
    await body.getByRole("region", { name: "Состояние ZenMoney" }).waitFor();
  }
  const tab = name => body.getByRole("tab", { name: new RegExp(`^${name}`, "u") });

  // Nothing asked yet.
  assert.deepEqual(await counted(), { overview: [], queue: [] });
  // The sync brings the wallet's three transfers: one question about the account.
  await openZenmoney();
  await tab("Подключение").click();
  await body.getByRole("button", { name: "Синхронизировать сейчас" }).click();
  await body.getByText("Готово: новых операций 3, связано с выпиской 0, обновлено 0, удалено 0, требует решения 1.", { exact: true }).waitFor();
  assert.deepEqual(await counted(), { overview: ["Вопросы ZenMoney: 1"], queue: ["Вопросы ZenMoney: 1"] });

  await openZenmoney();
  await tab("Требует решения").click();
  const decisions = body.getByRole("list", { name: "Требует решения" });
  const question = decisions.getByRole("listitem").filter({ hasText: "Чей это счёт" });
  await question.getByText("Чей это счёт · Кошелёк", { exact: true }).waitFor();
  await question.getByText("Перевод со счёта ZenMoney «Кошелёк», который не привязан к счёту Ledger: это ваши деньги вне Ledger или чужой счёт?", { exact: true }).waitFor();
  await fits("question");
  // From the keyboard: the focus on the first answer, Tab to the second and back, Enter answers.
  const own = question.getByRole("button", { name: "Свои деньги вне Ledger: «Кошелёк»" });
  await own.focus();
  await page.keyboard.press("Tab");
  assert.equal(await question.getByRole("button", { name: "Чужой счёт: «Кошелёк»" }).evaluate(node => node === document.activeElement), true);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await own.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press("Enter");
  await body.getByText("Решать нечего: всё из ZenMoney перенесено без вопросов.").waitFor();
  assert.deepEqual(await counted(), { overview: [], queue: [] });

  // «Счета»: the answer and the earlier operations — nothing changed by itself; the preview by month, then the confirmation.
  await openZenmoney();
  await tab("Счета").click();
  const answered = body.getByRole("group", { name: "Ответ по счёту «Кошелёк»" });
  await answered.getByText("Ответ: свои деньги вне Ledger — переводы с него не доход и не расход.", { exact: true }).waitFor();
  // Review of money pass 1, item 4: what still waits is said, with its count.
  await answered.getByText("Прежние операции ещё не изменены: 3 (остаются доходом или расходом).", { exact: true }).waitFor();
  await answered.getByRole("button", { name: "Применить к прежним операциям" }).click();
  await answered.getByText("Прежних операций изменится: 3 (станут переводом).", { exact: true }).waitFor();
  assert.deepEqual(await answered.locator(".ledger-zenmoney-muted").allTextContents(), [
    "Ответ: свои деньги вне Ledger — переводы с него не доход и не расход.", "Прежних операций изменится: 3 (станут переводом).",
    `10.2026 · 1 · пришло 20,00${nb}€ · ушло 0,00${nb}€`, `11.2026 · 2 · пришло 55,00${nb}€ · ушло 0,00${nb}€`]);
  await fits("preview");
  await answered.getByRole("button", { name: "Подтвердить" }).click();
  await answered.getByRole("button", { name: "Применить к прежним операциям" }).waitFor();
  await answered.getByRole("button", { name: "Применить к прежним операциям" }).click();
  await answered.getByText("Прежние операции уже соответствуют ответу.", { exact: true }).waitFor();
  await answered.getByRole("button", { name: "Закрыть" }).click();
  assert.equal(await answered.getByText(/ещё не изменены/u).count(), 0);
  // «Изменить ответ»: the other answer; the earlier operations again only by the preview.
  await answered.getByRole("button", { name: "Изменить ответ по «Кошелёк»: чужой счёт" }).click();
  await answered.getByText("Ответ: чужой счёт — доход и расход как обычно.", { exact: true }).waitFor();
  await answered.getByText("Прежние операции ещё не изменены: 3 (остаются переводом).", { exact: true }).waitFor();
  await fits("changed");
  assert.deepEqual(errors, []);
});
