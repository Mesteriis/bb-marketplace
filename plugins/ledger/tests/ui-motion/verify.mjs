// Functional motion (docs/specs/2026-12-12-ui-motion-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md), once with motion and once for an owner who asked for less of it: the invoice
// sheet appears, a neighbour's sum that changed for the same subject is marked for a moment, and a request
// longer than 300 ms shows «Обновляется…» under the top bar — a quick one shows nothing. The card of an opened row,
// the dialog and the message plate are read on elements put into the real page under its real styles.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_MOTION_SHOTS;
const nb = "\u00a0";
const now = "2026-12-03T10:00:00Z";
const curve = "cubic-bezier(0.2, 0, 0, 1)";
const total = minor => ({ region: "ES", currency: "EUR", sphere: "personal", minor, count: 1, reimbursableMinor: "0" });

for (const mode of ["no-preference", "reduce"]) {
  const moves = mode === "no-preference";
  test(`движение интерфейса · ${moves ? "с движением" : "«уменьшить движение»"}`, { timeout: 240_000 }, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
    const { post, rpc, unlock } = await setup(t);
    const token = await unlock();
    await rpc("registry.add", { token, kind: "business", id: "biz", name: "Synthetic Autónomo" });
    await post("/owner/revoke", token);
    const stand = { totals: [total("2000")], held: null, slow: "" };
    const respond = async (method, value) => {
      if (method === stand.slow && stand.held) await stand.held;
      return method === "subscriptions.list" ? { ...value, upcoming: { ...value.upcoming, totals: stand.totals } } : value;
    };
    const { page, errors, calls } = await openLedger(t, { post, rpc, time: now, respond, context: { reducedMotion: mode } },
      workspacePath);
    await page.setViewportSize({ width: 2560, height: 1200 });
    await page.getByLabel("Ключ доступа").fill("A".repeat(43));
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    const style = (selector, pseudo) => page.evaluate(([query, part]) => {
      const computed = getComputedStyle(document.querySelector(query), part ?? undefined);
      return { name: computed.animationName, duration: computed.animationDuration, curve: computed.animationTimingFunction };
    }, [selector, pseudo]);
    if (shots) await mkdir(shots, { recursive: true });
    const shot = async name => { if (shots) await page.screenshot({ path: resolve(shots, `${name}-${moves ? "motion" : "reduce"}.png`) }); };
    const moving = (name, duration) => moves ? { name, duration, curve } : { name: "none", duration: "0s", curve: "ease" };

    // 1. A sub-page itself does not move: its content is swapped whole (a part that loads, a client chosen), and a
    // page that appeared on every swap would blink.
    await openSection(page, "Личные финансы");
    await sectionShown(page, "Личные финансы");
    assert.equal((await style(".ledger-page-content > *")).name, "none");

    // 2. The first sum of a neighbour is not marked.
    const near = page.getByRole("region", { name: "Рядом: Подписки" });
    const sum = near.locator(".ledger-near-value");
    await sum.getByText(`20,00${nb}€`).waitFor();
    assert.equal(await page.locator("[data-changed]").count(), 0);

    // 3. The page worked (another month), the neighbour was read again for the same subject and its sum is another:
    // it is marked for a moment — a highlight that fades, or one that stands for an owner who asked for less motion.
    const reads = () => calls.log.filter(call => call.method === "subscriptions.list").length;
    const month = page.getByRole("group", { name: "Расчётный месяц" });
    stand.totals = [total("3500")];
    let before = reads();
    await month.getByRole("button", { name: "Предыдущий месяц" }).click();
    await near.locator(".ledger-near-value[data-changed]").waitFor();
    assert.equal(await sum.textContent(), `35,00${nb}€`);
    assert.ok(reads() > before);
    assert.deepEqual(await style(".ledger-near-value[data-changed]"), moving("ledger-changed", "0.6s"));
    await shot("changed");
    if (!moves) {
      assert.notEqual(await sum.evaluate(node => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
    }
    await page.waitForFunction(() => !document.querySelector("[data-changed]"), null, { timeout: 3000 });
    assert.equal(await sum.evaluate(node => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");

    // 4. Read again with the same sum: nothing is marked.
    before = reads();
    await month.getByRole("button", { name: "Следующий месяц" }).click();
    await page.waitForFunction(() => true);
    await assert.doesNotReject(async () => {
      for (let step = 0; step < 40 && reads() === before; step++) await page.waitForTimeout(50);
    });
    assert.ok(reads() > before, "сосед не перечитан");
    await page.waitForTimeout(200);
    assert.equal(await page.locator("[data-changed]").count(), 0);

    // 5. «Обновляется…»: the page's clock stands, so 300 ms are counted exactly. A held request shows nothing at
    // 299 ms and the line at 301; an answered one takes the line away.
    const busy = page.locator(".ledger-topbar-busy");
    assert.equal(await busy.getAttribute("aria-live"), "polite");
    assert.equal(await busy.getAttribute("data-busy"), null);
    assert.equal(await busy.textContent(), "");
    await page.clock.install({ time: new Date(now) });
    await page.clock.pauseAt(new Date(Date.parse(now) + 60_000));
    let release;
    stand.held = new Promise(done => { release = done; });
    stand.slow = "personal.summary";
    // The page's clock stands, so Playwright's own wait for a still button would never end: the click is the page's.
    const press = name => month.getByRole("button", { name }).evaluate(node => node.click());
    await press("Предыдущий месяц");
    await page.clock.runFor(299);
    assert.equal(await busy.getAttribute("data-busy"), null);
    await page.clock.runFor(2);
    await page.locator(".ledger-topbar-busy[data-busy]").waitFor();
    assert.equal(await busy.textContent(), "Обновляется…");
    await shot("busy");
    assert.deepEqual(await style(".ledger-topbar-busy", "::after"), moving("ledger-busy", "1.2s"));
    assert.deepEqual(await busy.evaluate(node => {
      const bar = node.getBoundingClientRect();
      const top = node.parentElement.getBoundingClientRect();
      return { height: bar.height, width: Math.round(bar.width) === Math.round(top.width), under: Math.round(bar.bottom - top.bottom),
        line: getComputedStyle(node, "::after").backgroundColor !== "rgba(0, 0, 0, 0)" };
    }), { height: 2, width: true, under: 0, line: true });
    release();
    stand.slow = "";
    stand.held = null;
    await page.waitForFunction(() => !document.querySelector(".ledger-topbar-busy[data-busy]"), null, { timeout: 3000 });
    assert.equal(await busy.textContent(), "");

    // A request answered at once shows no line, however long the page then stays.
    await page.evaluate(() => {
      window.ledgerBusySeen = false;
      new MutationObserver(() => { if (document.querySelector(".ledger-topbar-busy[data-busy]")) window.ledgerBusySeen = true; })
        .observe(document.querySelector(".ledger-topbar-busy"), { attributes: true });
    });
    const answered = calls.protected;
    await press("Следующий месяц");
    for (let step = 0; step < 40 && calls.protected === answered; step++) await page.waitForTimeout(50);
    assert.ok(calls.protected > answered);
    // The page's request is answered in real time while its clock stands; then the neighbour's quiet read starts at
    // 300 ms and is answered too. Neither lasted 300 ms of the page's time.
    await page.waitForTimeout(300);
    await page.clock.runFor(301);
    await page.waitForTimeout(300);
    await page.clock.runFor(1000);
    assert.equal(await page.evaluate(() => window.ledgerBusySeen), false);
    await page.clock.resume();

    // 6. «Новый счёт»: the sheet comes from its edge.
    await page.getByRole("button", { name: "Новый счёт" }).click();
    await page.locator("dialog.ledger-sheet[open]").waitFor();
    assert.deepEqual(await style("dialog.ledger-sheet[open]"), moving("ledger-sheet-in", "0.28s"));
    assert.deepEqual(await style("dialog.ledger-sheet[open]", "::backdrop"), moving("ledger-sheet-scrim-in", "0.28s"));
    await page.keyboard.press("Escape");

    // 7. The card of an opened row, the dialog and the message plate, under the page's own styles.
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.id = "motion-probe";
      host.innerHTML = `<div class="ledger-detail-frame" data-wide><section class="ledger-detail-card">Карточка</section></div>
        <table class="ledger-data-table"><tbody><tr class="ledger-table-detail"><td>Строка</td></tr></tbody></table>
        <div class="ledger-notice" role="status">Сохранено</div><details open><summary>Раздел</summary></details>
        <dialog class="ledger-dialog">Вопрос</dialog>`;
      document.querySelector(".ledger-page-content").append(host);
      host.querySelector("dialog").showModal();
    });
    assert.deepEqual(await style("#motion-probe .ledger-detail-card"), moving("ledger-detail-in", "0.18s"));
    assert.deepEqual(await style("#motion-probe .ledger-table-detail td"), moving("ledger-row-detail-in", "0.18s"));
    assert.deepEqual(await style("#motion-probe .ledger-notice"), moving("ledger-notice-in", "0.12s"));
    assert.deepEqual(await style("#motion-probe .ledger-dialog"), moving("ledger-dialog-in", "0.18s"));
    assert.deepEqual(await style("#motion-probe .ledger-dialog", "::backdrop"), moving("ledger-scrim-in", "0.18s"));
    assert.deepEqual(await page.evaluate(() => {
      const mark = getComputedStyle(document.querySelector("#motion-probe summary"), "::before");
      return { property: mark.transitionProperty, duration: mark.transitionDuration };
    }), moves ? { property: "transform", duration: "0.12s" } : { property: "all", duration: "0s" });
    assert.deepEqual(errors, []);
  });
}
