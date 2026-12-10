// «Юридическая оценка договора» against the real server on the native-workspace stand (variables:
// tests/native-workspace/README.md), with stubbed agents and BB's model list: six contracts of one client in the six
// states of the tab — ready (assessed, reviewed), going, queued, failed, no text, model unavailable. On «Обзор» the line
// of a ready assessment leads to the contract's tab; the owner reads the plain words, risks with the reviewer's verdicts,
// what differs from Ledger, excludes a protocol item, writes their own wording and exports the protocol. The text scale and
// no horizontal scroll at 1280 and 390 px in both themes. LEDGER_REVIEW_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, sectionShown } from "../native-workspace/stand.mjs";
import { projectId, reviewProfile } from "../contract-review/fixture.ts";
import { docxOf, honestAssessment, leaseText, scanPdf, servicesText } from "../contract-review/fixtures.ts";

const shots = process.env.LEDGER_REVIEW_SHOTS;
// 27 — the area's title of the shell.
// 33 — «Свободно сейчас» on «Обзор» (--ledger-figure-hero), the one figure above the scale.
const scale = new Set([11, 12, 13, 15, 20, 22, 27, 33]);
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const now = "2026-12-06T10:00:00Z";

async function seed(profile) {
  const { settings } = await profile.call("contractReview.settings");
  // Hiding IBAN and e-mail is off by default (the owner's decision of 06.12.2026); the stand turns it on to show the values put back.
  await profile.call("contractReview.saveSettings", { ...settings, maskNumbers: true });
  await profile.call("registry.add", { kind: "business", id: "biz", name: "Учебное дело" });
  await profile.call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Клиент оценки", legalName: "Northwind Example Labs LLC", taxKind: "non_eu_business" });
  let n = 0;
  async function contract(id, reference, extra = {}) {
    await profile.call("registry.add", { kind: "contract", id, clientId: "cl", reference, ...extra });
    await profile.call("registry.add", { kind: "contractVersion", id: `${id}-v1`, contractId: id, version: 1, startsOn: "2026-12-01", source: "Учебный договор" });
  }
  const attach = (id, bytes, name) => profile.attach(`${id}-v1`, bytes, name, docx);
  await contract("ready", "Д-готово", { paymentTermDays: 30, irpfRetention: "15" });
  await attach("ready", docxOf(servicesText), "services.docx");
  await profile.thread(++n);
  const answer = honestAssessment(profile.requestOf(n - 1));
  await profile.tool("ledger_contract_assessment", answer, profile.spawned[n - 1].id);
  await profile.thread(++n);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(n - 1), verdicts: [
    { itemId: "risk-1", verdict: "confirm", note: "Да, пункт забирает прежние наработки." },
    { itemId: "risk-3", verdict: "disagree", note: "Риск завышен: запрет касается только прямых конкурентов на практике." },
    { itemId: "item-1", verdict: "inaccurate", note: "Лучше просить 30 дней." },
    { itemId: "lifecycle-termination", verdict: "inaccurate", note: "Не хватает формы уведомления: просите письменно, по e-mail." },
  ] }, profile.spawned[n - 1].id);
  // An assessment stored before the section «lifecycle» existed.
  await contract("old", "Д-старая");
  await attach("old", docxOf(servicesText.replace("45 per hour", "47 per hour")), "old.docx");
  await profile.thread(++n);
  const oldAnswer = honestAssessment(profile.requestOf(n - 1));
  await profile.tool("ledger_contract_assessment", oldAnswer, profile.spawned[n - 1].id);
  await profile.thread(++n);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(n - 1), verdicts: [] }, profile.spawned[n - 1].id);
  profile.db.exec("UPDATE ledger_contract_review_assessments SET body=json_remove(body, '$.body.lifecycle') WHERE contract_id='old'");
  // Opened already: «Обзор» keeps only the fresh assessment.
  await profile.call("contractReview.markSeen", { contractId: "old", assessmentId: (await profile.call("contractReview.view", { contractId: "old" })).assessment.id });
  await contract("failed", "Д-сбой");
  await attach("failed", docxOf(leaseText), "lease.docx");
  await profile.thread(++n);
  await profile.harness.behavior.emitThreadEvent("thread.idle", { thread: { id: profile.spawned[n - 1].id }, lastAssistantText: null });
  await contract("scan", "Д-скан");
  await profile.attach("scan-v1", scanPdf(), "scan.pdf", "application/pdf");
  await waitStatus(profile, "scan", "no_text");
  profile.setModels(["claude-sonnet-5-5"]);
  await contract("model", "Д-модель");
  await attach("model", docxOf(servicesText.replace("45 per hour", "50 per hour")), "model.docx");
  await waitStatus(profile, "model", "model_unavailable");
  profile.setModels(["claude-fable-5-2", "claude-opus-5-5"]);
  await contract("going", "Д-идёт");
  await attach("going", docxOf(leaseText.replace("900 euros", "950 euros")), "going.docx");
  await profile.thread(++n);
  await contract("empty", "Д-пусто");
  await contract("queued", "Д-очередь");
  await attach("queued", docxOf(leaseText.replace("900 euros", "990 euros")), "queued.docx");
  await waitStatus(profile, "queued", "queued");
}
async function waitStatus(profile, contractId, status) {
  for (let i = 0; i < 2000; i++) {
    if ((await profile.call("contractReview.view", { contractId })).current?.status === status) return;
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error(`${contractId}: нет статуса ${status}`);
}

test("юридическая оценка: шесть состояний, строка «Обзора», протокол и выгрузка — 1280 и 390, обе темы", { timeout: 300_000 }, async t => {
  const profile = await reviewProfile(t, { now });
  await seed(profile);
  await profile.post("/owner/revoke", profile.token());
  const { page, errors } = await openLedger(t, { post: profile.post, rpc: profile.rpc, time: now }, workspacePath + "/month");
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await sectionShown(page, "Месяц договора");
  await bar.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("cl");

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
          // What is seen of an element ends where an ancestor that scrolls sideways ends (the sub-sections' row scrolls
          // inside itself on a narrow page): what the owner can scroll to is not out of the edge. Text cut by `hidden` or `clip` is
      // lost and still counts. The ancestor itself is measured too.
          const seenRight = item => {
            let edge = item.getBoundingClientRect().right;
            for (let up = item.parentElement; up && up !== node; up = up.parentElement) {
              if (["auto", "scroll"].includes(getComputedStyle(up).overflowX)) edge = Math.min(edge, up.getBoundingClientRect().right);
            }
            return edge;
          };
          const right = node.getBoundingClientRect().right + 1;
          const overflow = [...node.querySelectorAll("*")].filter(item => item.getClientRects().length && seenRight(item) > right)
            .map(item => item.className || item.tagName).slice(0, 5);
          return { sizes: [...new Set(sizes)], overflow };
        });
        assert.ok(layout.sizes.every(size => scale.has(size)), `${tag} · ${width} · ${theme}: шкала текста ${layout.sizes}`);
        assert.deepEqual(layout.overflow, [], `${tag} · ${width} · ${theme}: выход за край`);
        if (shots) await root.screenshot({ path: resolve(shots, `review-${tag}-${width}-${theme}.png`) });
        console.log(`PASS ${tag} ${width} ${theme}: кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1280, height: 1000 });
  }

  // «Обзор»: the line of a ready assessment not opened yet.
  const ready = body.getByLabel("Готовые юридические оценки");
  await ready.getByText("Готова юридическая оценка договора Д-готово (Клиент оценки).").waitFor();
  await look("обзор", body);
  await ready.getByRole("button", { name: "Открыть оценку", exact: true }).click();
  await sectionShown(page, "Договоры").catch(() => undefined);
  const card = reference => body.getByRole("region", { name: `Договор ${reference}`, exact: true });
  const tab = async reference => {
    const own = card(reference);
    const selected = await own.getByRole("tab", { name: "Юридическая оценка", exact: true }).getAttribute("aria-selected");
    if (selected !== "true") await own.getByRole("tab", { name: "Юридическая оценка", exact: true }).click();
    const review = own.getByRole("region", { name: "Юридическая оценка", exact: true });
    await review.waitFor();
    return review;
  };

  // Ready: opened from the overview on its tab.
  const done = card("Д-готово").getByRole("region", { name: "Юридическая оценка", exact: true });
  await done.waitFor();
  await done.getByText("Оценка модели, не юридическое заключение. Решения принимает владелец; значимые договоры показывайте юристу.").waitFor();
  await done.getByText("Готово", { exact: true }).waitFor();
  await done.getByText(/Файл: services\.docx · версия оценки 1 от 06\.12\.2026/u).waitFor();
  await done.getByText("Это договор на услуги разработки с американской компанией.").waitFor();
  await done.getByText("Juan Ejemplo Ficticio (contractor@example.com)").waitFor();
  await done.getByText("Проверяющий: не согласен — Риск завышен: запрет касается только прямых конкурентов на практике.").waitFor();
  await done.getByText("Проверяющий: подтверждаю — Да, пункт забирает прежние наработки.").waitFor();
  const differs = done.getByRole("region", { name: "Расходится с Ledger" });
  await differs.getByText("60 дн.", { exact: true }).waitFor();
  await differs.getByText("30 дн.", { exact: true }).waitFor();
  await look("готово", done);
  // «Как расторгнуть», «Как продлить», «Как изменить условия»: right after «Простыми словами», before the key terms and risks.
  const order = await done.locator("section[aria-label]").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
  assert.deepEqual(order.slice(0, 7), ["Простыми словами", "Памятка", "Как расторгнуть", "Как продлить", "Как изменить условия", "Ключевые условия", "Риски"]);
  const termination = done.getByRole("region", { name: "Как расторгнуть", exact: true });
  await termination.getByText("Договор описывает", { exact: true }).waitFor();
  await termination.getByText("90 дн. — клиент — без уведомления; вы — за 90 дней", { exact: true }).waitFor();
  await termination.getByText("у обеих сторон", { exact: true }).first().waitFor();
  await termination.getByText("Пункт 6.1", { exact: true }).waitFor();
  await termination.getByText("Проверяющий: неточно — Не хватает формы уведомления: просите письменно, по e-mail.", { exact: true }).waitFor();
  const renewal = done.getByRole("region", { name: "Как продлить", exact: true });
  await renewal.getByText("Договор молчит", { exact: true }).waitFor();
  await renewal.getByText("Указать срок и порядок продления", { exact: false }).waitFor();
  await look("как-расторгнуть", termination);
  // The assessment stored before the section: said so, «Оценить заново» is there.
  const old = await tab("Д-старая");
  await old.getByText("Раздела «Расторжение, продление, изменение условий» в этой оценке нет — оцените договор заново.", { exact: true }).waitFor();
  await old.getByRole("button", { name: "Оценить заново", exact: true }).waitFor();
  assert.equal(await old.getByRole("button", { name: "Памятка PDF", exact: true }).isDisabled(), true);
  await look("старая-оценка", old);
  // The protocol: exclude the first item, write an own wording for the second, export.
  const protocol = done.getByRole("region", { name: "Протокол разногласий" });
  await protocol.getByText("В протоколе пунктов: 2 из 2. Ledger ничего не отправляет контрагенту.").waitFor();
  await protocol.getByRole("checkbox", { name: "Включить в протокол" }).first().click();
  await protocol.getByText("В протоколе пунктов: 1 из 2. Ledger ничего не отправляет контрагенту.").waitFor();
  await protocol.getByRole("button", { name: "Поправить редакцию" }).nth(1).click();
  const own = protocol.getByRole("form", { name: "Своя редакция пункта 4.1" });
  await own.getByRole("textbox").fill("Liability is capped at the fees of one month.");
  await own.getByRole("button", { name: "Сохранить редакцию", exact: true }).click();
  await protocol.getByText("Ваша редакция", { exact: true }).waitFor();
  await protocol.getByText("Редакция модели", { exact: true }).waitFor();
  const download = page.waitForEvent("download");
  await protocol.getByRole("button", { name: "Выгрузить XLSX", exact: true }).click();
  // Before the download: the plate and «Ledger ничего не отправляет» in the dialog, not in the document.
  const dialog = page.getByRole("dialog", { name: "Выгрузить протокол XLSX?" });
  await dialog.getByText("Оценка модели, не юридическое заключение. Решения принимает владелец; значимые договоры показывайте юристу.").waitFor();
  await dialog.getByText(/^Ledger ничего не отправляет контрагенту/u).waitFor();
  await dialog.getByRole("button", { name: "Скачать", exact: true }).click();
  assert.equal((await download).suggestedFilename(), "protocol-ready-v1.xlsx");
  // The memo «Как расторгнуть / продлить / изменить условия» is a file of its own, downloaded at once (the owner's).
  // Its buttons stand by the section, not among the protocol's (review of lifecycle, point 3).
  assert.equal(await protocol.getByRole("button", { name: /Памятка/u }).count(), 0);
  const memoBlock = done.getByRole("region", { name: "Памятка", exact: true });
  const memo = page.waitForEvent("download");
  await memoBlock.getByRole("button", { name: "Памятка XLSX", exact: true }).click();
  assert.equal((await memo).suggestedFilename(), "memo-ready-v1.xlsx");
  await memoBlock.getByText("Памятка — для вас: как расторгнуть, продлить и изменить условия, отдельным файлом; в протокол она не входит.", { exact: false }).waitFor();
  await look("протокол", done);

  // The other states, one card each.
  const states = [
    ["Д-идёт", "Идёт оценка", "Модель читает договор. Это может занять несколько минут."],
    ["Д-очередь", "В очереди", "Оценка начнётся, как только освободится очередь."],
    ["Д-сбой", "Не удалось", "Тред оценщика завершил работу, не сдав оценку."],
    ["Д-скан", "В файле нет текста", "В файле нет текста: загрузите распознанную копию (PDF с текстовым слоем или DOCX)."],
    ["Д-модель", "Модель недоступна", "Модель оценки claude-fable-5-2 (claude-code) недоступна: провайдер её не предлагает."],
  ];
  for (const [reference, label, text] of states) {
    const review = await tab(reference);
    await review.getByText(label, { exact: true }).waitFor();
    await review.getByText(text, { exact: true }).waitFor();
    await look(reference, review);
  }
  await (await tab("Д-сбой")).getByRole("button", { name: "Повторить", exact: true }).waitFor();
  // Before the first run: what the model sees, word for word — one phrase whatever the switch, before and after saving.
  const sees = "Модель видит текст договора целиком, включая реквизиты. При желании Ledger может заменять метками банковские счета IBAN и адреса почты.";
  const empty = await tab("Д-пусто");
  const plate = empty.getByLabel("Что видит модель");
  await plate.getByText(sees, { exact: true }).waitFor();
  await empty.getByText("Настройки оценки договоров", { exact: true }).click();
  const form = empty.getByRole("form", { name: "Настройки оценки договоров" });
  const hide = form.getByRole("checkbox", { name: "Скрывать IBAN и почту" });
  await hide.waitFor();
  assert.equal(await hide.isChecked(), true);
  // No project to choose: the threads open in BB's personal project, without a copy of a repository.
  assert.equal(await form.getByLabel("Проект BB для тредов").count(), 0);
  await form.getByText("Треды оценки открываются в личном проекте BB, без рабочей копии репозитория.", { exact: true }).waitFor();
  await form.getByText(sees, { exact: true }).waitFor();
  await hide.uncheck();
  await form.getByText(sees, { exact: true }).waitFor();
  await plate.getByText(sees, { exact: true }).waitFor();
  await look("до-первого-запуска", empty);
  await form.getByRole("button", { name: "Сохранить настройки" }).click();
  await form.getByText("Настройки оценки сохранены.", { exact: true }).waitFor();
  await plate.getByText(sees, { exact: true }).waitFor();
  await form.getByText(sees, { exact: true }).waitFor();
  assert.equal(await hide.isChecked(), false);
  await look("скрытие-выключено", empty);
  assert.deepEqual(errors, []);
});
