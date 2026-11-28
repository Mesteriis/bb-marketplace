import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinTemplates, noTemplateReason } from "../src/core/ci-templates/builtin.ts";
import { renderTemplate, resolveValues } from "../src/core/ci-templates/render.ts";
import { detectStacks } from "../src/core/ci-templates/stack.ts";
import { offerTemplates } from "../src/core/ci-templates/catalog.ts";

const render = (id: string, values: Record<string, string | boolean>) => {
  const template = builtinTemplates.find(item => item.id === id)!;
  return renderTemplate(template, resolveValues(template, {}, {branch: "main", ...values})).text;
};

test("a Gradle project is found by its settings file; Android by the Android Gradle Plugin in its build files", () => {
  const [android] = detectStacks({paths: ["settings.gradle.kts", "build.gradle.kts", "gradlew", "app"],
    manifests: {"settings.gradle.kts": "rootProject.name = \"x\"\ninclude(\":app\")\n", "build.gradle.kts": "plugins {\n    alias(libs.plugins.android.application) apply false\n}\n"}});
  assert.deepEqual(android, {id: "gradle", evidence: ["settings.gradle.kts", "gradlew"], defaults: {javaVersion: "17", android: true}});
  const [plain] = detectStacks({paths: ["settings.gradle", "build.gradle"], manifests: {"settings.gradle": "rootProject.name = 'x'\n", "build.gradle": "plugins { id 'java' }\n"}});
  assert.deepEqual(plain, {id: "gradle", evidence: ["settings.gradle"], defaults: {javaVersion: "17", android: false}});
  // The settings file's google() filter names com.android as well.
  const [filtered] = detectStacks({paths: ["settings.gradle.kts"], manifests: {"settings.gradle.kts": "includeGroupByRegex(\"com\\\\.android.*\")\n"}});
  assert.equal(filtered!.defaults.android, true);
});

test("a Swift package is found by Package.swift", () => {
  assert.deepEqual(detectStacks({paths: ["Package.swift", "src"], manifests: {"Package.swift": "// swift-tools-version: 6.0\n"}}),
    [{id: "swift", evidence: ["Package.swift"], defaults: {}}]);
});

test("Gradle on GitHub Actions: JDK 17 and Gradle's own setup, then make check or ./gradlew check; the Android SDK is set up on Gitea only", () => {
  assert.equal(render("gradle-gitea", {android: true, make: true}).replace(".gitea/", ".github/"),
    "# Gradle CI from a Makosh Git template. Add deployment and secrets yourself.\n" +
    "name: CI\non:\n  push:\n    branches: [main]\n  pull_request:\n  workflow_dispatch:\n" +
    "permissions:\n  contents: read\n" +
    "jobs:\n  ci:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n" +
    "      - uses: actions/setup-java@v6\n        with:\n          distribution: temurin\n          java-version: \"17\"\n" +
    "      - uses: gradle/actions/setup-gradle@v6\n" +
    "      - uses: android-actions/setup-android@v4\n" +
    "      - name: Check\n        run: make check\n");
  // GitHub's ubuntu image has the SDK: no third-party action there, and no switch for it.
  assert.doesNotMatch(render("gradle-github", {make: true}), /setup-android/);
  assert.equal(builtinTemplates.find(item => item.id === "gradle-github")!.params.some(param => param.name === "android"), false);
  assert.doesNotMatch(render("gradle-gitea", {android: false, make: true}), /setup-android/);
  const plain = render("gradle-github", {make: false});
  assert.match(plain, /\n {6}- name: Check\n {8}run: \.\/gradlew check\n$/);
});

test("Swift on GitHub Actions runs on the pinned macOS image, not macos-latest; Azure on macOS-26", () => {
  const actions = render("swift-github", {make: true});
  assert.match(actions, /\n {4}runs-on: macos-26\n/);
  assert.doesNotMatch(actions, /macos-latest|setup-/);
  assert.match(actions, /\n {6}- uses: actions\/checkout@v4\n {6}- name: Check\n {8}run: make check\n$/);
  assert.match(render("swift-github", {make: false}), /- name: Build\n {8}run: swift build\n {6}- name: Test\n {8}run: swift test\n$/);
  // Gitea has no hosted macOS runners: the file itself says so above runs-on.
  assert.match(render("swift-gitea", {make: true}),
    /\n {2}ci:\n {4}# Gitea has no hosted macOS runners: register your own runner with the label macos-26, or this job waits\.\n {4}runs-on: macos-26\n/);
  assert.doesNotMatch(actions, /hosted macOS runners/);
  assert.match(render("swift-azure", {make: true}), /^pool:\n {2}vmImage: macOS-26\n/m);
  assert.match(render("gradle-azure", {make: true}), /^pool:\n {2}vmImage: ubuntu-latest\n/m);
  assert.equal(builtinTemplates.some(item => item.id === "swift-gitlab"), false);
});

test("no CI file, with the reason, for Swift and for Android on GitLab; a plain Gradle project gets one there", () => {
  assert.match(noTemplateReason("swift", {}, "gitlab") ?? "", /^GitLab's hosted macOS runners come with its paid plans only/);
  assert.match(noTemplateReason("gradle", {android: true}, "gitlab") ?? "", /^GitLab's images have no Android SDK/);
  assert.equal(noTemplateReason("gradle", {android: false}, "gitlab"), null);
  assert.equal(noTemplateReason("swift", {}, "github"), null);
  // The temurin image has no make: it is installed before make check, and not without it.
  assert.match(render("gradle-gitlab", {make: true}),
    /^ci:\n {2}image: eclipse-temurin:17-jdk\n {2}script:\n {4}- apt-get update && apt-get install -y --no-install-recommends make\n {4}- make check\n$/m);
  assert.match(render("gradle-gitlab", {make: false}), /^ci:\n {2}image: eclipse-temurin:17-jdk\n {2}script:\n {4}- \.\/gradlew check\n$/m);
  // The Android SDK switch is the Actions templates' only.
  for (const id of ["gradle-gitlab", "gradle-azure"]) assert.equal(builtinTemplates.find(item => item.id === id)!.params.some(param => param.name === "android"), false, id);
});

test("a Gradle or Swift project with a package.json for its tooling is still a Gradle or Swift project first", () => {
  assert.deepEqual(detectStacks({paths: ["Package.swift", "package.json"], manifests: {"Package.swift": "", "package.json": "{}"}}).map(stack => stack.id), ["swift", "node"]);
  assert.deepEqual(detectStacks({paths: ["settings.gradle.kts", "package.json"], manifests: {"settings.gradle.kts": "", "package.json": "{}"}}).map(stack => stack.id), ["gradle", "node"]);
  const [kmp] = detectStacks({paths: ["settings.gradle.kts", "build.gradle.kts"], manifests: {"settings.gradle.kts": "", "build.gradle.kts": "plugins {\n    alias(libs.plugins.androidApplication) apply false\n}\n"}});
  assert.equal(kmp!.defaults.android, true);
});

test("CI/CD → Templates on GitLab: Swift and Android match no template and say why; nothing is preselected for them", () => {
  const swift = offerTemplates("gitlab", [{id: "swift", evidence: ["Package.swift"], defaults: {}}], []);
  assert.equal(swift.offered.some(entry => entry.matches), false);
  assert.deepEqual(swift.missing, ["GitLab's hosted macOS runners come with its paid plans only: no CI file for a Swift project on GitLab; write one for your own macOS runner"]);
  const android = offerTemplates("gitlab", [{id: "gradle", evidence: ["settings.gradle.kts"], defaults: {javaVersion: "17", android: true}}], []);
  assert.equal(android.offered.find(entry => entry.key === "builtin:gradle-gitlab")!.matches, false);
  assert.equal(android.missing.length, 1);
  const plain = offerTemplates("gitlab", [{id: "gradle", evidence: ["settings.gradle"], defaults: {javaVersion: "17", android: false}}], []);
  assert.equal(plain.offered[0]!.key, "builtin:gradle-gitlab");
  assert.equal(plain.offered[0]!.matches, true);
  assert.deepEqual(plain.missing, []);
  assert.equal(offerTemplates("github", [{id: "swift", evidence: ["Package.swift"], defaults: {}}], []).offered[0]!.key, "builtin:swift-github");
});
