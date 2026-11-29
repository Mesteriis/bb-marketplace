// Browser probe of 0.17.0: New project with a template of format 2 (SCAFFOLDS_REPO must hold zz-format2-demo, a web
// module under the flag frontend, the flag apiClient that requires it, the constant apiPort and the computed flag web).
// Turning the web frontend off hides the API client's checkbox and takes the module's files and its ignore line away;
// turning it on again shows the checkbox as it was. The preview asks the server with the values in effect and lists
// as many files as the form. Nothing is created: the form is closed at its preview. Shots light, dark and Russian.
// Usage: node scaffolds-format2.mjs <bbUrl> <toolsDir> <chrome> <outDir>   (env STAND). Last line is PASS or FAIL.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const [url, tools, chrome, out] = process.argv.slice(2);
const projects = process.env.STAND + "/home/projects";
const { chromium } = createRequire(tools + "/")("playwright-core");
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const failures = [];
const check = (name, ok, detail) => { console.log((ok ? "ok   " : "FAIL ") + name + (detail === undefined ? "" : " — " + JSON.stringify(detail))); if (!ok) failures.push(name); };
const visible = async (locator, timeout = 30000) => { await locator.first().waitFor({ timeout }).catch(() => {}); return await locator.count() > 0; };
const gone = async (locator, timeout = 10000) => { await locator.first().waitFor({ state: "detached", timeout }).catch(() => {}); return await locator.count() === 0; };
const words = {
  en: {web: "Web frontend", client: "Generated API client", content: "Content of "},
  ru: {web: "Веб-интерфейс", client: "Сгенерированный клиент API", content: "Содержимое "},
};

try {
  for (const [theme, language] of [["light", "en"], ["dark", "en"], ["light", "ru"]]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(value => localStorage.setItem("bb.theme", value), theme);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(String(error).slice(0, 200)));
    const tag = language === "ru" ? "ru-" + theme : theme;
    const w = words[language];

    await page.goto(url + "plugins/bb-git-dashboard/git/catalog", { waitUntil: "load" });
    await page.getByRole("region", { name: /^(Catalog|Каталог)$/ }).getByRole("button", { name: /^(New project…|Новый проект…)$/ }).click({ timeout: 60000 });
    const section = page.getByRole("region", { name: /^(New project|Новый проект)$/ });
    await section.locator(".git-np-pick select").selectOption({ label: "Format 2 demo" }, { timeout: 60000 });
    await page.getByRole("navigation", { name: "Makosh Git" }).getByRole("button", { name: language.toUpperCase(), exact: true }).click({ timeout: 30000 });
    const form = section.locator("form").first();
    const files = section.locator(".git-np-files");
    const file = path => files.getByRole("button", { name: path, exact: true });
    const content = async path => { await file(path).click({ timeout: 30000 }); return section.locator("pre.git-np-code").and(section.getByLabel(w.content + path, { exact: true })).innerText(); };
    const web = form.getByLabel(w.web, { exact: true });
    const client = form.getByLabel(w.client, { exact: true });
    await form.getByLabel(language === "ru" ? "Имя папки" : "Folder name").fill("demo-two");
    // The source chip beside the picker stays inside the form's column (its padding left out), whatever the language's
    // titles, at full width and in the narrower layouts too.
    const chipInside = async () => {
      const chip = await section.locator(".git-np-pick .g-chip").boundingBox();
      const column = await form.boundingBox();
      const padding = await form.evaluate(element => parseFloat(getComputedStyle(element).paddingRight));
      return {ok: !!chip && !!column && chip.x + chip.width <= column.x + column.width - padding + 1, chip, column, padding};
    };
    for (const width of [1440, 1180, 900]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(200);
      const place = await chipInside();
      check(tag + ": the source chip beside the template picker stays inside the form's column at " + width + " px", place.ok, place);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });

    check(tag + ": with the web frontend on, the API client is offered and ticked, and its file is written",
      await visible(client) && await client.isChecked() && await visible(file("src/frontend/api/client.ts")) && await visible(file("src/frontend/package.json")));
    const readme = await content("README.md");
    check(tag + ": the constant and the computed flag fill the README", readme.includes("The API listens on port 8000.") && readme.includes("The web interface is in src/frontend/."), readme);
    check(tag + ": the module's ignore line is in .gitignore while the module is in", (await content(".gitignore")).includes("node_modules/"));
    await page.screenshot({ path: out + "/scaffolds-format2-on-" + tag + ".png", fullPage: true });

    await web.uncheck();
    check(tag + ": with the web frontend off, the API client's checkbox is hidden and the module's files are gone",
      await gone(client) && await gone(file("src/frontend/package.json")) && await file("src/frontend/api/client.ts").count() === 0);
    const bare = await content("README.md");
    check(tag + ": the README loses the web line and keeps the port", bare.includes("The API listens on port 8000.") && !bare.includes("src/frontend"), bare);
    check(tag + ": the module's ignore line is gone with it", !(await content(".gitignore")).includes("node_modules/"));
    await page.screenshot({ path: out + "/scaffolds-format2-off-" + tag + ".png", fullPage: true });

    await web.check();
    check(tag + ": turned on again, the API client's checkbox comes back as it was", await visible(client) && await client.isChecked()
      && await visible(file("src/frontend/api/client.ts")));

    if (language === "en") {
      await client.uncheck();
      check(tag + ": the API client off takes only its own file", await gone(file("src/frontend/api/client.ts")) && await visible(file("src/frontend/package.json")));
      // The raw state keeps the client off; with the frontend off it is hidden and goes out as off either way.
      await client.check();
      await web.uncheck();
      const count = (await section.locator("#git-np-files-title .g-num").innerText()).trim();
      await form.getByLabel("Name", { exact: true }).fill("Stand Author");
      await form.getByLabel("Email").fill("author@example.invalid");
      await section.getByRole("button", { name: "Check project…" }).click();
      const dialog = page.getByRole("dialog");
      check(tag + ": the server's preview counts the files the form shows, with the module left out", await visible(dialog.getByText("Format 2 demo · " + count + " files"))
        && !existsSync(projects + "/demo-two"), count);
      await dialog.getByRole("button", { name: "Cancel" }).click();
    }
    if (language !== "en") await page.getByRole("navigation", { name: "Makosh Git" }).getByRole("button", { name: "EN", exact: true }).click();
    check(tag + ": no page errors", errors.length === 0, errors);
    await context.close();
  }
} catch (error) {
  check("the probe ran to the end", false, String(error).slice(0, 300));
} finally {
  await browser.close();
}
console.log(failures.length ? "FAIL" : "PASS");
