// «Реквизиты для договора и оплаты» against the real server on the native-workspace stand (variables:
// tests/native-workspace/README.md): the client's card from «Клиенты» (view, fill, export), the business's card in the
// settings (the earlier bank fields as the main account, what is not filled, an account of «Банковские счета» linked — the
// one source of the IBAN —, saved, exported as PDF
// and DOCX in Spanish and English). The text scale and no horizontal scroll at 1280 and 390 px in both themes.
// LEDGER_SCREENSHOTS saves the screenshots. Synthetic values only.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, settingsPath, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_SCREENSHOTS && resolve(process.env.LEDGER_SCREENSHOTS, "business-card");
const scale = new Set([11, 12, 13, 15, 17, 20, 22]);

async function seed(rpc, token) {
  const call = (method, input) => rpc(method, { token, ...input });
  await call("registry.add", { kind: "business", id: "biz", name: "Juan Sintético Ejemplo", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València",
    bankName: "Banco Sintético", iban: "ES9121000418450200051332", bic: "CAIXESBBXXX" });
  await call("registry.add", { kind: "client", id: "client", businessId: "biz", name: "Cliente Sintético", legalName: "Cliente Sintético GmbH",
    country: "DE", taxId: "DE999999999", taxKind: "eu_business", address: "Musterstraße 1, 10115 Berlin" });
  await call("registry.add", { kind: "contract", id: "deal", clientId: "client", reference: "Договор" });
  return (await call("accounts.create", { bank: "Banco Sintético", holder: "Juan Sintético Ejemplo", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], businessId: "biz", requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX", bankAddress: "Plaza Sintética 2, València" } })).id;
}

test("карточка организации: клиент и предприниматель — просмотр, правка, выгрузка; 1280 и 390, обе темы", { timeout: 300_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const linked = await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-08T10:00:00Z" }, workspacePath);
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await sectionShown(page, "Обзор");

  async function look(tag, root) {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await page.waitForTimeout(100);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${tag} · ${width} · ${theme}: прокрутка вбок`);
        const layout = await root.evaluate(node => {
          const sizes = [...node.querySelectorAll("*")].filter(item => [...item.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())
            && item.getClientRects().length).map(item => parseFloat(getComputedStyle(item).fontSize));
          const right = node.getBoundingClientRect().right + 1;
          const overflow = [...node.querySelectorAll("*")].filter(item => item.getClientRects().length && item.getBoundingClientRect().right > right)
            .map(item => item.className || item.tagName).slice(0, 5);
          return { sizes: [...new Set(sizes)], overflow };
        });
        assert.ok(layout.sizes.every(size => scale.has(size)), `${tag} · ${width} · ${theme}: шкала текста ${layout.sizes}`);
        assert.deepEqual(layout.overflow, [], `${tag} · ${width} · ${theme}: выход за край`);
        if (shots) await root.screenshot({ path: resolve(shots, `card-${tag}-${width}-${theme}.png`) });
        console.log(`PASS ${tag} ${width} ${theme}: кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1280, height: 1000 });
  }

  // The client's card: «Реквизиты для договора».
  await openSection(page, "Клиенты");
  await sectionShown(page, "Клиенты");
  await body.getByRole("button", { name: "Открыть клиента Cliente Sintético", exact: true }).click();
  const clientCard = body.getByRole("region", { name: "Клиент Cliente Sintético", exact: true });
  await clientCard.getByText("Реквизиты для договора", { exact: true }).click();
  const requisites = clientCard.getByRole("region", { name: "Реквизиты для договора · Cliente Sintético GmbH", exact: true });
  await requisites.getByText("Cliente Sintético GmbH", { exact: true }).waitFor();
  await requisites.getByText("DE999999999", { exact: true }).waitFor();
  await requisites.getByRole("button", { name: "Изменить карточку", exact: true }).click();
  const clientForm = requisites.getByRole("form", { name: "Правка карточки организации" });
  await clientForm.getByText(/^Правовой статус, Номер НДС ЕС/u).waitFor();
  await clientForm.getByLabel("Номер НДС ЕС (NIF-IVA)").fill("DE999999999");
  await clientForm.getByLabel("Имя", { exact: true }).fill("Erika Muster");
  await clientForm.getByLabel("Основание", { exact: true }).selectOption("position");
  await clientForm.getByLabel("Должность", { exact: true }).fill("Geschäftsführerin");
  await clientForm.getByLabel("Основание полномочий", { exact: true }).fill("Handelsregister HRB 0000");
  await look("клиент-правка", requisites);
  await clientForm.getByRole("button", { name: "Сохранить карточку", exact: true }).click();
  await requisites.getByText("Карточка сохранена.", { exact: true }).waitFor();
  await requisites.getByText("Erika Muster, Geschäftsführerin, на основании Handelsregister HRB 0000", { exact: true }).waitFor();
  await look("клиент", requisites);

  // The business's card in the settings.
  await body.getByRole("link", { name: "Изменить предпринимателя", exact: true }).click();
  assert.equal(new URL(page.url()).pathname, settingsPath);
  const business = page.getByRole("region", { name: /Juan Sintético Ejemplo/u }).first();
  await business.getByText("Карточка организации", { exact: true }).click();
  const card = business.getByRole("region", { name: "Реквизиты для договора и оплаты · Juan Sintético Ejemplo", exact: true });
  // The earlier bank fields read as the main account.
  await card.getByText("ES91 2100 0418 4502 0005 1332", { exact: true }).waitFor();
  await card.getByRole("button", { name: "Изменить карточку", exact: true }).click();
  const form = card.getByRole("form", { name: "Правка карточки организации" });
  await form.getByText(/^Правовой статус, Номер НДС ЕС, Дата начала деятельности/u).waitFor();
  await form.getByLabel("Правовой статус", { exact: true }).fill("Autónomo (persona física)");
  await form.getByLabel("Номер НДС ЕС (NIF-IVA)").fill("ESX1234567L");
  await form.getByLabel("Зарегистрирован в ROI (внутрисоюзные операции)").check();
  await form.getByLabel("Улица, дом").first().fill("Calle Sintética 1");
  await form.getByLabel("Индекс").first().fill("46001");
  await form.getByLabel("Город").first().fill("València");
  await form.getByLabel("Страна").first().fill("ES");
  await form.getByLabel("Имя", { exact: true }).fill("Juan Sintético");
  await form.getByLabel("Коды деятельности").fill("IAE 763 — Programadores y analistas de informática");
  await form.getByLabel("Режим IVA").fill("Régimen general");
  await form.getByLabel("Метод IRPF").fill("Estimación directa simplificada");
  await form.getByLabel("Электронная почта").fill("juan@example.com");
  // The bank details come from «Банковские счета»: the card links the account.
  assert.equal(await form.getByLabel("IBAN").count(), 0);
  await form.getByLabel("Banco Sintético · EUR · •• 6789").check();
  await look("правка", card);
  await form.getByRole("button", { name: "Сохранить карточку", exact: true }).click();
  await card.getByText("Карточка сохранена.", { exact: true }).waitFor();
  await card.getByText("Banco Sintético · EUR · •• 6789 · основной", { exact: true }).waitFor();
  // The earlier main account of the record is not shown once an account is linked.
  assert.equal(await card.getByText("ES91 2100 0418 4502 0005 1332", { exact: true }).count(), 0);
  await card.getByText("Juan Sintético, от своего имени", { exact: true }).waitFor();
  await card.getByText("Calle Sintética 1, 46001 València, ES", { exact: true }).waitFor();
  await card.getByText("Только в программе (не выгружается)", { exact: true }).waitFor();
  await look("просмотр", card);
  // Export: Spanish PDF, English DOCX.
  const pdf = page.waitForEvent("download");
  await card.getByRole("button", { name: "Выгрузить PDF", exact: true }).click();
  assert.equal((await pdf).suggestedFilename(), "datos-es-Juan-Sintético-Ejemplo.pdf");
  await card.getByLabel("Язык выгрузки").selectOption("en");
  const docx = page.waitForEvent("download");
  await card.getByRole("button", { name: "Выгрузить DOCX", exact: true }).click();
  assert.equal((await docx).suggestedFilename(), "details-en-Juan-Sintético-Ejemplo.docx");
  await card.getByText("Файл details-en-Juan-Sintético-Ejemplo.docx выгружен.", { exact: true }).waitFor();
  await look("выгрузка", card);
  // The linked account closed after the link (review 2): the export refuses and says why.
  // (closed in the stand's base: a second owner session would end the browser's.)
  bb.storage.database().prepare("UPDATE ledger_owner_accounts SET body=json_set(body, '$.closedOn', '2026-12-08') WHERE id=?").run(linked);
  await card.getByRole("button", { name: "Выгрузить PDF", exact: true }).click();
  await card.getByText("Счёт 1 карточки закрыт 08.12.2026: в выгрузку его реквизиты не попадут. Уберите его из карточки или привяжите открытый счёт.",
    { exact: true }).waitFor();
  // Small slice 9, item 3: after the refusal the card reads its accounts again — the list of the card names the closed
  // account by its bank and masked number, without reopening the card.
  await card.getByText("Счёт 1 карточки (Banco Sintético · EUR · •• 6789) больше не подходит (закрыт, удалён или не этого предпринимателя): "
    + "уберите его в правке карточки. · основной", { exact: true }).waitFor();
  assert.deepEqual(errors.filter(error => !/registry\.cardExport|закрыт/u.test(String(error))), []);
});
