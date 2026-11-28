// Browser probe of 0.16.4, after the other scaffold probes: New project with the Android and macOS templates of the
// templates repository (SCAFFOLDS_REPO must hold android-compose-app and macos-swift-app). Swift with GitHub CI gets
// .github/workflows/ci.yml on the pinned macos-26 runner; with GitLab CI no CI file, and the form and its preview say
// why. Android with GitHub CI gets Gradle CI (the runner has the SDK), with Gitea CI the Android SDK set up as well;
// with GitLab CI no file, and the reason. Nothing is
// created: each form is closed at its preview. Shots light, dark and Russian.
// Usage: node scaffolds-mobile.mjs <bbUrl> <toolsDir> <chrome> <outDir>   (env STAND). Last line is PASS or FAIL.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const [url, tools, chrome, out] = process.argv.slice(2);
const projects = process.env.STAND + "/home/projects";
const { chromium } = createRequire(tools + "/")("playwright-core");
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const failures = [];
const check = (name, ok, detail) => { console.log((ok ? "ok   " : "FAIL ") + name + (detail === undefined ? "" : " — " + JSON.stringify(detail))); if (!ok) failures.push(name); };
const visible = async (locator, timeout = 30000) => { await locator.first().waitFor({ timeout }).catch(() => {}); return await locator.count() > 0; };
const swiftReason = "GitLab's hosted macOS runners come with its paid plans only: no CI file for a Swift project on GitLab; write one for your own macOS runner";
const androidReason = "GitLab's images have no Android SDK: no CI file for an Android project on GitLab; write one with an image that has the SDK";

async function newProject(page, title) {
  await page.goto(url + "plugins/bb-git-dashboard/git/catalog", { waitUntil: "load" });
  const catalog = page.getByRole("region", { name: /^(Catalog|Каталог)$/ });
  await catalog.getByRole("button", { name: /^(New project…|Новый проект…)$/ }).click({ timeout: 60000 });
  const section = page.getByRole("region", { name: /^(New project|Новый проект)$/ });
  await section.locator(".git-np-pick select").selectOption({ label: title }, { timeout: 60000 });
  return {section, form: section.locator("form").first()};
}
const ci = (form, forge) => form.getByRole("group", { name: "CI" }).getByRole("button", { name: forge }).click();

try {
  for (const [theme, language] of [["light", "en"], ["dark", "en"], ["light", "ru"]]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(value => localStorage.setItem("bb.theme", value), theme);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(String(error).slice(0, 200)));
    const tag = language === "ru" ? "ru-" + theme : theme;

    const swift = await newProject(page, "macOS app (Swift, SwiftUI)");
    await page.getByRole("navigation", { name: "Makosh Git" }).getByRole("button", { name: language.toUpperCase(), exact: true }).click({ timeout: 30000 });
    const prefix = language === "ru" ? "Без файла CI: " : "No CI file: ";
    const files = swift.section.locator(".git-np-files");
    if (language === "en") {
      await swift.form.getByLabel("Folder name").fill("tally-mac");
      await ci(swift.form, "GitHub");
      await files.getByRole("button", { name: ".github/workflows/ci.yml" }).click({ timeout: 30000 });
      const workflow = await swift.section.getByLabel("Content of .github/workflows/ci.yml").innerText();
      check(tag + ": Swift on GitHub runs on macos-26 with make check", workflow.includes("runs-on: macos-26") && workflow.includes("run: make check") && !workflow.includes("macos-latest"), workflow.slice(0, 300));
    }
    await ci(swift.form, "GitLab");
    check(tag + ": Swift on GitLab has no CI file, and the form says why", await visible(files.getByText(prefix + swiftReason + "."))
      && await files.getByRole("button", { name: ".gitlab-ci.yml" }).count() === 0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: out + "/scaffolds-mobile-swift-" + tag + ".png", fullPage: true });
    if (language === "en") {
      await swift.form.getByLabel("Name", { exact: true }).fill("Stand Author");
      await swift.form.getByLabel("Email").fill("author@example.invalid");
      await swift.section.getByRole("button", { name: "Check project…" }).click();
      const dialog = page.getByRole("dialog");
      check(tag + ": the preview names the reason and writes nothing", await visible(dialog.getByText("No CI file: " + swiftReason)) && !existsSync(projects + "/tally-mac"));
      await dialog.getByRole("button", { name: "Cancel" }).click();

      const android = await newProject(page, "Android app (Kotlin, Compose)");
      await android.form.getByLabel("Folder name").fill("tally-android");
      const androidFiles = android.section.locator(".git-np-files");
      await ci(android.form, "GitHub");
      await androidFiles.getByRole("button", { name: ".github/workflows/ci.yml" }).click({ timeout: 30000 });
      const workflow = await android.section.getByLabel("Content of .github/workflows/ci.yml").innerText();
      check(tag + ": Android on GitHub sets up JDK 17 and Gradle (the runner has the SDK), then make check", workflow.includes("java-version: \"17\"")
        && workflow.includes("gradle/actions/setup-gradle@v6") && !workflow.includes("setup-android") && workflow.includes("run: make check"), workflow.slice(0, 400));
      await ci(android.form, "Gitea");
      await androidFiles.getByRole("button", { name: ".gitea/workflows/ci.yml" }).click({ timeout: 30000 });
      check(tag + ": Android on Gitea also sets up the Android SDK", (await android.section.getByLabel("Content of .gitea/workflows/ci.yml").innerText()).includes("android-actions/setup-android@v4"));
      await ci(android.form, "GitLab");
      check(tag + ": Android on GitLab has no CI file, and the form says why", await visible(androidFiles.getByText("No CI file: " + androidReason + "."))
        && await androidFiles.getByRole("button", { name: ".gitlab-ci.yml" }).count() === 0);
      await page.screenshot({ path: out + "/scaffolds-mobile-android-" + tag + ".png", fullPage: true });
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
