// «Фискальный радар» against the real server, on the native-workspace stand (variables: tests/native-workspace/README.md),
// with stubbed agents: «Запустить сейчас» opens the researcher's thread, it submits synthetic findings through its tool,
// the verifier confirms them, the owner sees the queue, acknowledges a bill and creates a threshold version from a law
// in force through the preview (saved with the preview's confirmation); the project is chosen from BB's list; the text
// scale and no horizontal scroll at 1440, 1163 and 390 px in both themes.
// LEDGER_RADAR_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { checkSpawn, listProjects, personalProjectId } from "../support/bb-projects.ts";

const shots = process.env.LEDGER_RADAR_SHOTS;
const nb = " ";
const scale = new Set([11, 12, 13, 15, 20, 22]);
const boe = id => ({ url: `https://www.boe.es/diario_boe/txt.php?id=${id}`, authority: "BOE", publicationId: id, publishedOn: "2026-12-10",
  quote: "Se eleva el importe a 600 euros por unidad (sintético)." });
const law = { topic: "depreciation", title: "Порог escaso valor 600 € (синтетика)", summary: "Порог списания за единицу поднимается до 600 €.",
  sources: [boe("BOE-A-2026-90001")], effect: { scope: "period", from: "2027-01-01", until: null },
  impact: { rules: ["irpf.low-value"], text: "Средства до 600 € списываются сразу.", minor: "6000" },
  legal: { status: "in_force", since: "2026-12-11", provisional: false }, continues: null };
const bill = { topic: "irpf", title: "Законопроект о шкале (синтетика)", summary: "Предлагается первая ступень 9 %.",
  sources: [{ url: "https://www.congreso.es/public_oficiales/L15/CONG/BOCG/A/BOCG-15-A-9-1.PDF", authority: "BOCG", publicationId: "BOCG-15-A-9-1",
    publishedOn: "2026-11-02", quote: "Proyecto de Ley (sintético)." }], effect: { scope: "period", from: "2027-01-01", until: null },
  impact: { rules: ["irpf.scale.state-2026"], text: "Cuota меньше на первой ступени.", minor: "2500" },
  legal: { status: "bill", since: "2026-11-02", provisional: false }, continues: null };

async function widths(page, screen, name) {
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [1163, "dark"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${name} ${width}`);
    const layout = await screen.evaluate(root => {
      const sizes = [...root.querySelectorAll("*")].filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())
        && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize));
      const overflow = [...root.querySelectorAll("*")].filter(node => node.getBoundingClientRect().right > root.getBoundingClientRect().right + 1).length;
      return { sizes: [...new Set(sizes)], overflow };
    });
    assert.ok(layout.sizes.every(size => scale.has(size)), `шкала текста ${layout.sizes} · ${name} ${width} ${theme}`);
    assert.equal(layout.overflow, 0, `выход за край экрана · ${name} ${width} ${theme}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `radar-${name}-${width}-${theme}.png`) });
    console.log(`PASS ${name} ${width} ${theme}: кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("радар: запуск → находки → вердикты → очередь → решение → версия порога, ширины", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const { harness, post, rpc, unlock } = await setup(t);
  const spawned = [];
  const pushes = [];
  const mains = [];
  harness.inspection.sdk.stub("threads.spawn", args => {
    checkSpawn(args);
    if (args.pluginMetadata?.radar?.role === "main") {
      mains.push(args);
      return { id: `main-${mains.length}`, projectId: args.projectId };
    }
    const id = `thread-${spawned.length + 1}`;
    spawned.push({ id, args });
    return { id, projectId: args.projectId };
  });
  // The radar's main chat: alive, its summaries taken.
  harness.inspection.sdk.stub("threads.get", args => ({ id: args.threadId, archivedAt: null, deletedAt: null }));
  harness.inspection.sdk.stub("threads.clearContext", () => ({ ok: true }));
  harness.inspection.sdk.stub("threads.send", () => ({ ok: true, delivery: "sent", messageSequence: 1 }));
  harness.inspection.sdk.stub("threads.open", () => ({ ok: true }));
  harness.inspection.sdk.stub("projects.list", listProjects);
  harness.inspection.sdk.stub("plugins.callRpc", args => {
    if (args.pluginId !== "push-notifications") throw new Error(`unexpected ${args.pluginId}`);
    pushes.push(args.input);
    return { ok: true, channels: ["web"] };
  });
  const token = await unlock();
  const { settings } = await rpc("radar.runs", { token });
  await rpc("radar.saveSettings", { token, ...settings });
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-15T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name: "Фискальный радар", exact: true }).click();
  const screen = page.locator("#body").getByRole("region", { name: "Фискальный радар", exact: true });
  await screen.getByText("Новых подтверждённых изменений нет.", { exact: true }).waitFor();
  await widths(page, screen, "empty");

  // Run now: the researcher's thread opens with Sonnet.
  await screen.getByRole("tab", { name: "Запуски и источники" }).click();
  await screen.getByRole("table", { name: "Правила, которые сторожит радар" }).getByText(`закон: 300,00${nb}€ за единицу, 25${nb}000,00${nb}€ в год, налоговые периоды с 2015, приоритет 0 (общая норма LIS 12.3.e)`, { exact: true }).waitFor();
  const settingsForm = screen.getByRole("form", { name: "Настройки радара" });
  // No project to choose: the threads open in BB's personal project, said in the settings.
  assert.equal(await settingsForm.getByLabel("Проект BB для тредов").count(), 0);
  await settingsForm.getByText("Треды радара открываются в личном проекте BB, без рабочей копии репозитория.", { exact: true }).waitFor();
  await screen.getByRole("button", { name: "Запустить сейчас" }).click();
  await screen.getByText("Прогон запущен.", { exact: true }).waitFor();
  assert.deepEqual([spawned.length, spawned[0].args.model, spawned[0].args.projectId], [1, "claude-sonnet-5-5", personalProjectId]);
  assert.deepEqual(spawned[0].args.environment, { type: "host", workspace: { type: "personal" } });
  const requestOf = index => spawned[index].args.pluginMetadata.radar.requestId;
  const call = (name, input, index) => harness.behavior.callAgentTool(name, input, { threadId: spawned[index].id, projectId: personalProjectId });
  await call("ledger_radar_findings", { requestId: requestOf(0), final: true, findings: [law, bill,
    { ...bill, title: "Слух из блога", sources: [{ ...bill.sources[0], url: "https://blog.example.com/x", publicationId: "X-1" }] }] }, 0);
  assert.deepEqual([spawned.length, spawned[1].args.model], [2, "claude-opus-5-5"]);
  const runs = await rpc("radar.runs", { token: await unlock() });
  const proposals = runs.runs[0].proposals;
  await call("ledger_radar_verdicts", { requestId: requestOf(1), final: true, verdicts: proposals.map(row => ({ proposalId: row.id, verdict: "confirmed",
    note: "Открыл первоисточник.", sources: [{ url: (row.title === law.title ? law : bill).sources[0].url, opened: true, confirms: true, note: "Совпадает." }] })) }, 1);
  assert.deepEqual(pushes, [{ title: "Радар: закон вступает в силу через 17 дн.", body: law.title }]);

  // The agents worked in their threads: the owner opens the section again and sees the journal of runs.
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await nav.getByRole("button", { name: "Налоги Испании", exact: true }).click();
  await nav.getByRole("button", { name: "Фискальный радар", exact: true }).click();
  const reloaded = page.locator("#body").getByRole("region", { name: "Фискальный радар", exact: true });
  await reloaded.getByRole("tab", { name: "Запуски и источники" }).click();
  const run = reloaded.getByText(/^15\.12\.2026 11:00 · вручную · готово · предложено 2, подтверждено 2, отклонено 1$/u);
  await run.click();
  await reloaded.getByText("Слух из блога — Нет источника на разрешённом домене.", { exact: true }).waitFor();

  // R3: the owner's own domain — a bare name only; the preview shows what it lets in; added and removed at once.
  const sources = reloaded.getByRole("region", { name: "Разрешённые источники" });
  const adding = sources.getByRole("form", { name: "Добавить домен" });
  const field = adding.getByLabel("Добавить домен");
  await field.fill("https://gencat.cat/ca");
  await adding.getByText("Только имя домена, без схемы (https://).", { exact: true }).waitFor();
  assert.equal(await adding.getByRole("button", { name: "Добавить" }).isDisabled(), true);
  await field.fill("127.0.0.1");
  await adding.getByText("IP-адрес нельзя: только имя домена.", { exact: true }).waitFor();
  await field.fill("sede.boe.es");
  await adding.getByText("Уже разрешён: входит во встроенный домен boe.es.", { exact: true }).waitFor();
  await field.fill("Ajuntament-Sintètic.cat");
  await sources.getByText("Будут приниматься: https://xn--ajuntament-sinttic-5vb.cat/… и https://<поддомен>.xn--ajuntament-sinttic-5vb.cat/… (сохранится как xn--ajuntament-sinttic-5vb.cat).", { exact: true }).waitFor();
  await adding.getByRole("button", { name: "Добавить" }).click();
  await sources.getByText("Домен xn--ajuntament-sinttic-5vb.cat добавлен.", { exact: true }).waitFor();
  const owned = sources.getByRole("list", { name: "Свои домены" });
  await owned.getByText("xn--ajuntament-sinttic-5vb.cat", { exact: true }).waitFor();
  assert.deepEqual((await rpc("radar.runs", { token: await unlock() })).settings.domains, ["xn--ajuntament-sinttic-5vb.cat"]);
  await sources.getByText("Встроенные домены: 17", { exact: true }).click();
  await sources.getByRole("table", { name: "Встроенные домены" }).getByText("AGAUR — стипендии и гранты для студентов вузов Каталонии, их bases и convocatorias", { exact: true }).waitFor();
  assert.equal(await sources.getByRole("button", { name: /^Убрать домен boe\.es$/u }).count(), 0);
  await widths(page, reloaded, "runs");
  await sources.getByRole("button", { name: "Убрать домен xn--ajuntament-sinttic-5vb.cat" }).click();
  await sources.getByText("Своих доменов нет: радар пользуется только встроенными.", { exact: true }).waitFor();
  assert.deepEqual((await rpc("radar.runs", { token: await unlock() })).settings.domains, []);

  // The radar's threads are hidden in BB: spawned so, the main chat not pinned; the summary of its header is on the screen.
  assert.deepEqual([...mains, ...spawned.map(row => row.args)].map(args => [args.visibility, args.pinned]), [["hidden", undefined], ["hidden", undefined], ["hidden", undefined]]);
  await reloaded.getByRole("region", { name: "Сводка радара" }).getByText("законы в очереди 2 · возможности в очереди 0, в работе 0", { exact: false }).waitFor();

  // The queue: only verified findings, each with the actions of its legal status.
  await reloaded.getByRole("tab", { name: /^Изменения законов/u }).click();
  const queue = reloaded.getByRole("region", { name: "Очередь" });
  const card = queue.getByRole("article", { name: law.title });
  const proposal = queue.getByRole("article", { name: bill.title });
  await card.getByText("Новая версия правила · вступил в силу · Амортизация", { exact: true }).waitFor();
  await proposal.getByText("К сведению · законопроект · IRPF", { exact: true }).waitFor();
  await card.getByText(`Средства до 600 € списываются сразу. · 60,00${nb}€`, { exact: true }).waitFor();
  // A bill carries no money and no rule action.
  await proposal.getByText("Cuota меньше на первой ступени.", { exact: true }).waitFor();
  assert.deepEqual(await proposal.getByRole("button").allTextContents(), ["Принять к сведению", "Отклонить", "Отложить"]);
  await card.getByRole("status", { name: "Не применяется автоматически" }).waitFor();
  await card.getByText("Источники и проверка: 1", { exact: true }).click();
  await card.getByText("Проверяющий: открыл, подтверждает — Совпадает.", { exact: true }).waitFor();
  await widths(page, reloaded, "queue");

  await proposal.getByRole("button", { name: "Принять к сведению" }).click();
  await reloaded.getByText("Решённые: 1", { exact: true }).waitFor();

  // A threshold version from the law in force: the form is filled from the finding, preview first.
  await card.getByRole("button", { name: "Создать версию правила" }).click();
  const form = card.getByRole("form", { name: `Версия порога из находки: ${law.title}` });
  assert.equal(await form.getByLabel("С налогового периода").inputValue(), "2027");
  assert.equal(await form.getByLabel("Источник").inputValue(), "Радар: BOE-A-2026-90001 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001");
  await form.getByLabel("Порог за единицу, €").fill("600");
  await form.getByRole("button", { name: "Показать эффект" }).click();
  await form.getByRole("status", { name: "Что изменит версия" })
    .getByText("Средства в реестре не меняются; версия коснётся будущих средств. Закрытые периоды не меняются.", { exact: true }).waitFor();
  await widths(page, reloaded, "rule-preview");
  await form.getByRole("button", { name: "Добавить версию" }).click();
  await reloaded.getByText("Решённые: 2", { exact: true }).waitFor();
  assert.equal(await queue.getByText("Новых подтверждённых изменений нет.", { exact: true }).isVisible(), true);
  const rules = await rpc("irpf.rules", { token: await unlock() });
  assert.deepEqual(rules.rows.filter(row => row.setBy === "owner").map(row => [row.unitLimitMinor, row.from, row.source]),
    [["60000", "2027-01-01", "Радар: BOE-A-2026-90001 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001"]]);
  await reloaded.getByText("Решённые: 2", { exact: true }).click();
  const decided = reloaded.getByRole("article", { name: law.title });
  await decided.getByText(/^создана версия правила · 15\.12\.2026 11:00$/u).waitFor();
  await decided.getByText(/^создана · 15\.12\.2026 11:00$/u).waitFor();
  await widths(page, reloaded, "decided");
  assert.deepEqual(errors, []);
});
