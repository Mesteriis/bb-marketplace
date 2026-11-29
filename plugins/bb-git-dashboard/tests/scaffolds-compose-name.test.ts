import assert from "node:assert/strict";
import { test } from "node:test";
import { composeName } from "../src/core/scaffolds/common-params.ts";
import { buildScaffold, scaffoldIssues, type Scaffold } from "../src/core/scaffolds/model.ts";
import { loadRepository, type TreeFile } from "../src/core/scaffolds/source.ts";

// Compose's rule for a project name: lowercase letters, digits, dashes and underscores, starting with a letter or a
// digit (docs.docker.com/compose/how-tos/project-name). The project's name allows more: capitals, dots, a leading "_".

test("composeName is the project's name as compose takes it: lowercase, other characters a dash, no leading dash or underscore", () => {
  assert.equal(composeName("my-project"), "my-project");
  assert.equal(composeName("notes_api"), "notes_api");
  assert.equal(composeName("My.App"), "my-app");
  assert.equal(composeName("Notes.API.v2"), "notes-api-v2");
  assert.equal(composeName("1App"), "1app");
  assert.equal(composeName("_api"), "api");
  assert.equal(composeName("__.Api"), "api");
  assert.equal(composeName("_"), "project");
  assert.equal(composeName("_._"), "project");
  assert.equal(composeName("app."), "app-");
  assert.equal(composeName("2024"), "2024");
  assert.equal(composeName("True"), "true");
  assert.equal(composeName("A".repeat(100)), "a".repeat(100));
});

test("quoted with |json it stays a string in YAML, a number- or keyword-like name too; bare it goes into a Makefile", () => {
  const quoted: Scaffold = {...compose, files: [
    {path: "docker/compose.yaml", body: "name: {{composeName|json}}\n"},
    {path: "Makefile", body: "up:\n\tdocker compose -p {{composeName}} up\n"},
  ]};
  const files = (name: string) => buildScaffold(quoted, {name}, {}).files.map(item => [item.path, item.text]);
  assert.deepEqual(files("2024"), [["Makefile", "up:\n\tdocker compose -p 2024 up\n"], ["docker/compose.yaml", "name: \"2024\"\n"]]);
  assert.deepEqual(files("True"), [["Makefile", "up:\n\tdocker compose -p true up\n"], ["docker/compose.yaml", "name: \"true\"\n"]]);
  assert.deepEqual(files("My.App"), [["Makefile", "up:\n\tdocker compose -p my-app up\n"], ["docker/compose.yaml", "name: \"my-app\"\n"]]);
});

const compose: Scaffold = {
  id: "svc", title: "Service", description: "A service.", params: [],
  files: [{path: "docker/compose.yaml", body: "name: {{composeName}}\nservices: {}\n"}],
};
const text = (scaffold: Scaffold, given: Record<string, string>) =>
  buildScaffold(scaffold, given, {}).files.find(file => file.path === "docker/compose.yaml")!.text;

test("a format 1 template writes composeName where it asks for it, from the name given", () => {
  assert.equal(text(compose, {name: "My.App"}), "name: my-app\nservices: {}\n");
  assert.equal(text(compose, {name: "_api"}), "name: api\nservices: {}\n");
  assert.equal(text(compose, {}), "name: my-project\nservices: {}\n");
});

test("composeName is derived, not a value to give", () => {
  assert.throws(() => buildScaffold(compose, {name: "app", composeName: "other"}, {}), {message: "TEMPLATE_INVALID", detail: "unknown parameter composeName"});
});

const file = (path: string, body: string): TreeFile => ({path, text: body, executable: false});
const template = (extra: Record<string, unknown> = {}) =>
  file("templates/svc/template.json", JSON.stringify({format: 2, id: "svc", title: {en: "Service"}, description: {en: ""}, params: [], ...extra}));

test("a format 2 template writes composeName too, in its own files and in a module's", () => {
  const loaded = loadRepository([template({modules: [{id: "ops"}]}), file("templates/svc/files/docker/compose.yaml", "name: {{composeName|json}}\n"),
    file("modules/ops/module.json", JSON.stringify({format: 2})), file("modules/ops/files/ops.md", "compose project {{composeName}}\n")], "folder");
  assert.deepEqual(loaded.rejected, []);
  const entry = loaded.offered[0]!;
  assert.deepEqual(buildScaffold(entry.scaffold, {name: "Notes.API"}, {}, entry.common).files.map(item => [item.path, item.text]),
    [["docker/compose.yaml", "name: \"notes-api\"\n"], ["ops.md", "compose project notes-api\n"]]);
});

test("a template may not name its own parameter, constant or computed flag composeName", () => {
  assert.deepEqual(scaffoldIssues({...compose, params: [{name: "composeName", label: "x", kind: "text", default: "x"}]}),
    ["The scaffold redefines the common parameter composeName."]);
  const rejected = (extra: Record<string, unknown>) => loadRepository([template(extra), file("templates/svc/files/a.md", "a\n")], "folder").rejected.map(item => item.issues);
  assert.deepEqual(rejected({constants: {composeName: "x"}}), [["The scaffold redefines the common parameter composeName."]]);
  assert.deepEqual(rejected({params: [{name: "on", kind: "flag", default: false, label: {en: "on"}}], computed: {composeName: {any: ["on"]}}}),
    [["The scaffold redefines the common parameter composeName."]]);
});
