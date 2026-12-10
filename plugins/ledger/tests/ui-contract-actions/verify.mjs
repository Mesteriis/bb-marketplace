// Quick actions on a contract against the real server on the native-workspace stand (variables:
// tests/native-workspace/README.md), with stubbed agents: the owner opens «Как расторгнуть», presses «Расторгнуть
// договор», sees the deadlines Ledger computed (and «срок не соблюдается» for a date too close), queues the package; the
// drafting agent and the reviewer answer through their tools; the card shows «Готов», then «Проверен», the package opens,
// its ZIP downloads; «Обзор» shows the package's deadline. The text scale and no horizontal scroll at 1280 and 390 px in
// both themes. LEDGER_REVIEW_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { reviewProfile, until } from "../contract-review/fixture.ts";
import { docxOf, honestAssessment, servicesText } from "../contract-review/fixtures.ts";
import { honestPackage } from "../contract-actions/fixtures.ts";

const shots = process.env.LEDGER_REVIEW_SHOTS;
// 27 — the area's title of the shell.
// 33 — «Свободно сейчас» on «Обзор» (--ledger-figure-hero), the one figure above the scale.
const scale = new Set([11, 12, 13, 15, 20, 22, 27, 33]);
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const now = "2026-12-06T10:00:00Z";

async function seed(profile) {
  await profile.call("registry.add", { kind: "business", id: "biz", name: "Учебное дело" });
  await profile.call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Клиент оценки", legalName: "Northwind Example Labs LLC", taxKind: "non_eu_business" });
  await profile.call("registry.add", { kind: "contract", id: "ready", clientId: "cl", reference: "Д-готово" });
  await profile.call("registry.add", { kind: "contractVersion", id: "ready-v1", contractId: "ready", version: 1, startsOn: "2026-12-01", source: "Учебный договор" });
  await profile.attach("ready-v1", docxOf(servicesText), "services.docx", docx);
  await profile.thread(1);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
}
const bound = (profile, n) => until(() => profile.spawned.length >= n && profile.db.prepare(
  "SELECT 1 FROM ledger_contract_action_runs WHERE instr(body, ?) > 0").get(`"threadId":"${profile.spawned[n - 1].id}"`) !== undefined, `тред ${n}`);
const requestOf = (profile, n) => profile.spawned[n - 1].args.pluginMetadata.contractAction.requestId;

test("быстрое действие «Расторгнуть договор»: форма со сроками, очередь, готов, проверен, ZIP, «Обзор» — 1280 и 390, обе темы", { timeout: 300_000 }, async t => {
  const profile = await reviewProfile(t, { now });
  await seed(profile);
  await profile.post("/owner/revoke", profile.token());
  const { page, errors } = await openLedger(t, { post: profile.post, rpc: profile.rpc, time: now }, workspacePath + "/month");
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await sectionShown(page, "Месяц договора");
  // No client chosen: «Месяц договора» shows the lines of the whole workspace (one client with one contract would open its card).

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
        if (shots) await root.screenshot({ path: resolve(shots, `actions-${tag}-${width}-${theme}.png`) });
        console.log(`PASS ${tag} ${width} ${theme}: кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1280, height: 1000 });
  }

  const ready = body.getByLabel("Готовые юридические оценки");
  await ready.getByText("Готова юридическая оценка договора Д-готово (Клиент оценки).").waitFor();
  await ready.getByRole("button", { name: "Открыть оценку", exact: true }).click();
  const review = body.getByRole("region", { name: "Договор Д-готово", exact: true }).getByRole("region", { name: "Юридическая оценка", exact: true });
  const termination = review.getByRole("region", { name: "Как расторгнуть", exact: true });
  await termination.waitFor();
  // Each card offers its action: the contract renews by itself? no — «Продлить».
  await review.getByRole("region", { name: "Как продлить", exact: true }).getByRole("button", { name: "Продлить", exact: true }).waitFor();
  await review.getByRole("region", { name: "Как изменить условия", exact: true }).getByRole("button", { name: "Изменить условия", exact: true }).waitFor();

  await termination.getByRole("button", { name: "Расторгнуть договор", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Расторгнуть договор" });
  // A date too close: 90 days before 15.01.2027 is past.
  await dialog.getByLabel("Дата расторжения").fill("15.01.2027");
  await dialog.getByLabel("Дата расторжения").press("Tab");
  await dialog.getByText("Срок не соблюдается: уведомить нужно было не позже 17.10.2026; ближайшая допустимая дата — 06.03.2027.", { exact: true }).waitFor();
  await dialog.getByLabel("Дата расторжения").fill("31.03.2027");
  await dialog.getByLabel("Дата расторжения").press("Tab");
  await dialog.getByText("31.12.2026", { exact: true }).waitFor();
  await dialog.getByText("06.03.2027", { exact: true }).waitFor();
  assert.deepEqual(await dialog.getByRole("combobox", { name: "Основание" }).locator("option").allTextContents(), ["Без причины"]);
  await dialog.getByText("Вид дней в договоре не указан: срок посчитан в календарных днях.", { exact: true }).waitFor();
  await look("форма", dialog);
  await dialog.getByRole("button", { name: "Подготовить комплект", exact: true }).click();
  const action = termination.getByRole("group", { name: "Действие: Расторгнуть договор" });
  await action.getByText("Комплект поставлен в очередь. Ledger ничего не отправляет и не подписывает.", { exact: true }).waitFor();

  await bound(profile, 3);
  await action.getByText("Комплект: расторгнуть договор · Готовится", { exact: true }).waitFor({ timeout: 15_000 });
  await look("готовится", termination);
  await profile.tool("ledger_contract_package", honestPackage(requestOf(profile, 3)), profile.spawned[2].id);
  await bound(profile, 4);
  await action.getByText("Комплект: расторгнуть договор · Готов", { exact: true }).waitFor({ timeout: 15_000 });
  await profile.tool("ledger_contract_package_review", { requestId: requestOf(profile, 4), verdicts: [
    { itemId: "document", verdict: "confirm", note: "Ссылка на 6.1 верна, срок 90 дней соблюдён." },
    { itemId: "checklist", verdict: "inaccurate", note: "Добавьте адрес для уведомлений из договора." },
  ] }, profile.spawned[3].id);
  await action.getByText("Комплект: расторгнуть договор · Проверен", { exact: true }).waitFor({ timeout: 15_000 });
  await action.getByText("Дата 31.03.2027 · отправить не позже 31.12.2026 · версия 1", { exact: true }).waitFor();
  await action.getByText("Открыть комплект", { exact: true }).click();
  await action.getByText("Notice of Termination", { exact: true }).waitFor();
  await action.getByText("подтверждаю — Ссылка на 6.1 верна, срок 90 дней соблюдён.", { exact: true }).waitFor();
  await action.getByText("неточно — Добавьте адрес для уведомлений из договора.", { exact: true }).waitFor();
  await action.getByText("Черновики для вас: Ledger ничего не отправляет и не подписывает. Оценка модели, не юридическое заключение — сверьте с договором.", { exact: true }).waitFor();
  await look("проверен", termination);
  const zip = page.waitForEvent("download");
  await action.getByRole("button", { name: "Комплект ZIP", exact: true }).click();
  assert.equal((await zip).suggestedFilename(), "termination-ready-v1.zip");

  // «Месяц договора»: the package's deadline beside the assessments; its button leads back to the contract.
  await openSection(page, "Месяц договора");
  // Without a chosen contract: the lines of the whole workspace.
  await bar.getByRole("combobox", { name: "Клиент", exact: true }).selectOption({ label: "Все клиенты" });
  const deadlines = body.getByLabel("Сроки комплектов по договорам");
  await deadlines.getByText("Расторгнуть договор — договор Д-готово (Клиент оценки): отправить уведомление не позже 31.12.2026 — через 25 дн.", { exact: true }).waitFor();
  await look("обзор", body);
  await deadlines.getByRole("button", { name: "Открыть комплект", exact: true }).click();
  await termination.waitFor();
  assert.deepEqual(errors, []);
});
