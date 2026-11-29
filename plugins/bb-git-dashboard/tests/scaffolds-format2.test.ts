import assert from "node:assert/strict";
import { test } from "node:test";
import { scaffoldsView } from "../src/core/scaffolds/contract.ts";
import { buildScaffold, effectiveValues, hiddenFlags, outputFiles, variants, writeLimit } from "../src/core/scaffolds/model.ts";
import { loadRepository, loadRepositoryOnce, type TreeFile } from "../src/core/scaffolds/source.ts";

const file = (path: string, text: string): TreeFile => ({path, text, executable: false});
const json = (path: string, value: unknown) => file(path, JSON.stringify(value));
const flag = (name: string, value: boolean) => ({name, kind: "flag", default: value, label: {en: name}});
const app = (extra: Record<string, unknown>, params: unknown[] = [flag("frontend", false)]) =>
  json("templates/app/template.json", {format: 2, id: "app", title: {en: "App"}, description: {en: ""}, params, ...extra});
const web = (extra: Record<string, unknown> = {}) => [json("modules/web/module.json", {format: 2, ...extra}),
  file("modules/web/files/src/frontend/package.json", "{\"name\": {{name|json}}}\n")];
const offered = (tree: TreeFile[], id = "app") => {
  const loaded = loadRepository(tree, "folder");
  const entry = loaded.offered.find(item => item.scaffold.id === id);
  assert.ok(entry, JSON.stringify(loaded.rejected));
  return entry;
};
const paths = (entry: ReturnType<typeof offered>, values: Record<string, string | boolean>) =>
  buildScaffold(entry.scaffold, values, {}, entry.common).files.map(item => item.path);
const rejected = (tree: TreeFile[]) => loadRepository(tree, "folder").rejected.map(item => [item.name, item.issues]);

test("a module under a flag: its files are written only when the flag is on", () => {
  const entry = offered([app({modules: [{id: "web", when: "frontend"}]}), file("templates/app/files/README.md", "# {{name}}\n"), ...web()]);
  assert.deepEqual(paths(entry, {}), ["README.md"]);
  assert.deepEqual(paths(entry, {frontend: true}), ["README.md", "src/frontend/package.json"]);
});

test("a module's own when adds to the module's condition: the file needs both", () => {
  const entry = offered([app({modules: [{id: "web", when: "frontend"}]}, [flag("frontend", false), flag("apiClient", false)]),
    ...web({when: {"src/frontend/api/**": "apiClient"}}), file("modules/web/files/src/frontend/api/client.ts", "export {};\n")]);
  assert.deepEqual(entry.scaffold.files.find(item => item.path === "src/frontend/api/client.ts")!.when, ["frontend", "apiClient"]);
  assert.deepEqual(paths(entry, {frontend: false, apiClient: true}), []);
  assert.deepEqual(paths(entry, {frontend: true, apiClient: true}), ["src/frontend/api/client.ts", "src/frontend/package.json"]);
});

test("a missing module, modules in format 1 and format 3 are refused with the reason; a neighbour is still offered", () => {
  const ok = [json("templates/ok/template.json", {format: 1, id: "ok", title: {en: "Ok"}, description: {en: ""}, params: []}), file("templates/ok/files/a.md", "a\n")];
  assert.deepEqual(rejected([app({modules: [{id: "nope"}]}), ...ok]), [["app", ["templates/app/template.json: the module nope is not in modules/ (modules/nope/module.json is missing)."]]]);
  assert.deepEqual(rejected([json("templates/app/template.json", {format: 1, id: "app", title: {en: "App"}, description: {en: ""}, params: [], modules: [{id: "web"}]}), ...web(), ...ok]),
    [["app", ["templates/app/template.json does not match the template format: unknown field modules."]]]);
  assert.deepEqual(rejected([json("templates/app/template.json", {format: 3, id: "app"}), ...ok]),
    [["app", ["templates/app/template.json is of format 3: it needs a newer Makosh Git."]]]);
  assert.deepEqual(loadRepository([json("templates/app/template.json", {format: 3, id: "app"}), ...ok], "folder").offered.map(item => item.key), ["folder:ok"]);
});

test("a module and the template writing one path is refused; with except the template's file is the one written", () => {
  const tree = (except?: string[]) => [app({modules: [{id: "web", ...(except ? {except} : {})}]}, []), file("templates/app/files/README.md", "template\n"),
    ...web(), file("modules/web/files/README.md", "module\n")];
  assert.deepEqual(rejected(tree()), [["app", ["templates/app/template.json: two files have the path README.md, the module web's and the template's; list it under the module's except."]]]);
  const entry = offered(tree(["README.md"]));
  assert.deepEqual(buildScaffold(entry.scaffold, {}, {}).files.map(item => [item.path, item.text]),
    [["README.md", "template\n"], ["src/frontend/package.json", "{\"name\": \"my-project\"}\n"]]);
});

test("a computed flag is any of its flags: it gates files and sections; it is not a value to give; a common name is refused", () => {
  const params = [flag("db", false), flag("jobs", false)];
  const tree = (computed: Record<string, unknown>) => [app({computed, when: {"infra.txt": "infra"}}, params),
    file("templates/app/files/infra.txt", "infra\n"), file("templates/app/files/README.md", "# x\n{{#infra}}\nwith infrastructure\n{{/infra}}\n")];
  const entry = offered(tree({infra: {any: ["db", "jobs"]}}));
  const built = buildScaffold(entry.scaffold, {db: true}, {});
  assert.deepEqual(built.files.map(item => [item.path, item.text]), [["README.md", "# x\nwith infrastructure\n"], ["infra.txt", "infra\n"]]);
  assert.deepEqual(buildScaffold(entry.scaffold, {}, {}).files.map(item => [item.path, item.text]), [["README.md", "# x\n"]]);
  assert.throws(() => buildScaffold(entry.scaffold, {infra: true}, {}), {message: "TEMPLATE_INVALID", detail: "unknown parameter infra"});
  assert.deepEqual(rejected(tree({holder: {all: ["db"]}})), [["app", ["The scaffold redefines the common parameter holder."]]]);
});

test("a flag that requires another is off while the other is off, given or not, and the form hides it", () => {
  const entry = offered([app({modules: [{id: "web", when: "apiClient"}], requires: {apiClient: "frontend"}}, [flag("frontend", false), flag("apiClient", true)]), ...web()]);
  for (const given of [{frontend: false}, {frontend: false, apiClient: true}] as Record<string, boolean>[]) {
    const built = buildScaffold(entry.scaffold, given, {});
    assert.equal(built.values.apiClient, false);
    assert.deepEqual(built.files, []);
  }
  assert.equal(buildScaffold(entry.scaffold, {frontend: true}, {}).values.apiClient, true);
  assert.deepEqual(hiddenFlags(entry.scaffold, {frontend: false, apiClient: true}), ["apiClient"]);
  assert.deepEqual(hiddenFlags(entry.scaffold, {frontend: true, apiClient: true}), []);
  assert.deepEqual(effectiveValues(entry.scaffold, {frontend: false, apiClient: true}), {frontend: false, apiClient: false});
  // Only a flag requires, and only a parameter above it.
  assert.deepEqual(rejected([app({requires: {frontend: "apiClient"}}, [flag("frontend", false), flag("apiClient", true)])]),
    [["app", ["The scaffold's requires: frontend needs a flag above it (apiClient is below)."]]]);
});

test("every distinct when of a format 2 template is rendered: a file under two conditions is checked too", () => {
  const params = [flag("frontend", false), {name: "db", kind: "choice", default: "none", choices: ["none", "postgres", "mysql"], label: {en: "db"}}];
  const tree = [app({when: {"src/**": "frontend", "src/db.ts": "db=mysql"}}, params), file("templates/app/files/README.md", "x\n"), file("templates/app/files/src/db.ts", "{{nope}}\n")];
  assert.deepEqual(rejected(tree), [["app", ["The scaffold does not render: src/db.ts: unknown name nope."]]]);
});

test("a module's ignore lines are added to .gitignore only when the module is written", () => {
  const entry = offered([json("common/template.json", {format: 1}), file("common/files/.gitignore", ".env\n"),
    app({modules: [{id: "web", when: "frontend"}]}), ...web({ignore: ["node_modules/"]})]);
  const gitignore = (values: Record<string, boolean>) => buildScaffold(entry.scaffold, values, {}, entry.common).files.find(item => item.path === ".gitignore")!.text;
  assert.equal(gitignore({frontend: true}), ".env\n\nnode_modules/\n");
  assert.equal(gitignore({frontend: false}), ".env\n");
});

test("a template file and a common file whose paths differ only in case are refused before anything is written", () => {
  const tree = [json("common/template.json", {format: 1}), file("common/files/README.md", "common\n"),
    json("templates/ok/template.json", {format: 1, id: "ok", title: {en: "Ok"}, description: {en: ""}, params: []}), file("templates/ok/files/readme.md", "mine\n")];
  assert.deepEqual(rejected(tree), [["ok", ["The scaffold does not render: two files have the path readme.md (README.md differs only in case)."]]]);
});

test("a project of more files than are written in one go is refused at the preview, the CI file counted", () => {
  assert.equal(writeLimit, 400);
  const many = (count: number) => Array.from({length: count}, (_, index) => ({path: "f" + index + ".txt", text: "", executable: false}));
  assert.equal(outputFiles(many(399), {path: ".github/workflows/ci.yml", text: "x"}).length, 400);
  assert.throws(() => outputFiles(many(400), {path: ".github/workflows/ci.yml", text: "x"}),
    {message: "TEMPLATE_INVALID", detail: "the project has 401 files with its CI file; at most 400 are written"});
  // A CI file the template has already is replaced, not added.
  assert.equal(outputFiles([...many(399), {path: ".github/workflows/ci.yml", text: "old", executable: false}], {path: ".github/workflows/ci.yml", text: "x"}).length, 400);
});

test("variants of a format 2 template: the defaults, each change, each distinct when, then its checks; format 1 is as before", () => {
  const params = [flag("frontend", false), flag("db", false)];
  const entry = offered([app({when: {"both.txt": "frontend", "both/**": "db"}, checks: [{frontend: true, db: true}]}, params),
    file("templates/app/files/README.md", "x\n")]);
  const all = variants(entry.scaffold);
  // The defaults (license MIT among them, not twice), Apache-2.0, none, contributing, codeOfConduct, frontend, db: 7;
  // then the check. A format 1 template lists the defaults twice, as before.
  assert.equal(all.length, 8);
  assert.deepEqual(all.at(-1), {...all[0], frontend: true, db: true});
  const own = [...new Set(all.map(values => JSON.stringify({frontend: values.frontend, db: values.db})))].map(text => JSON.parse(text));
  assert.deepEqual(own, [{frontend: false, db: false}, {frontend: true, db: false}, {frontend: false, db: true}, {frontend: true, db: true}]);
  // A format 1 template keeps its variants: the same list as from its parameters.
  const one = offered([json("templates/one/template.json", {format: 1, id: "one", title: {en: "One"}, description: {en: ""}, params}), file("templates/one/files/a.md", "a\n")], "one");
  assert.equal(variants(one.scaffold).length, 8);
});

test("the view as the client parses it keeps the format 2 fields, and renders as the server does", () => {
  const entry = offered([app({modules: [{id: "web", when: "frontend"}], computed: {infra: {any: ["frontend"]}}, constants: {apiPort: "8000"}, requires: {apiClient: "frontend"}},
    [flag("frontend", false), flag("apiClient", true)]), file("templates/app/files/README.md", "{{apiPort}}\n{{#infra}}\ninfra\n{{/infra}}\n"), ...web()]);
  const view = scaffoldsView.parse({offered: [entry], rejected: [], templates: {repository: "o/r", branch: "main", revision: null, checkedAt: null, error: null},
    suggested: {}, accounts: []});
  const parsed = view.offered[0]!;
  for (const values of [{}, {frontend: true}, {frontend: false, apiClient: true}] as Record<string, boolean>[]) {
    assert.deepEqual(buildScaffold(parsed.scaffold, values, {year: "2026"}, parsed.common), buildScaffold(entry.scaffold, values, {year: "2026"}, entry.common));
  }
  assert.equal(buildScaffold(parsed.scaffold, {frontend: true}, {}).files.find(item => item.path === "README.md")!.text, "8000\ninfra\n");
});

test("a templates folder is loaded once for the same tree", () => {
  const tree = [app({}), file("templates/app/files/README.md", "x\n")];
  const first = loadRepositoryOnce(tree, "folder");
  assert.equal(loadRepositoryOnce(tree.map(item => ({...item})), "folder"), first);
  assert.notEqual(loadRepositoryOnce([...tree, file("templates/app/files/b.md", "b\n")], "folder"), first);
});

test("requires names only the template's own flags: a common flag is refused", () => {
  assert.deepEqual(rejected([app({requires: {contributing: "frontend"}}), file("templates/app/files/README.md", "x\n")]),
    [["app", ["The scaffold's requires: contributing is not a flag of the template."]]]);
});

test("a module and the template, or two modules, writing one path are refused when loaded, whatever their conditions", () => {
  const params = [flag("a", false), flag("b", false)];
  assert.deepEqual(rejected([app({modules: [{id: "web", when: "a"}], when: {"z.md": "b"}}, params), file("templates/app/files/z.md", "t\n"),
    ...web(), file("modules/web/files/z.md", "m\n")]),
    [["app", ["templates/app/template.json: two files have the path z.md, the module web's and the template's; list it under the module's except."]]]);
  assert.deepEqual(rejected([app({modules: [{id: "web", when: "a"}, {id: "api", when: "b"}]}, params), ...web(), file("modules/web/files/z.md", "m\n"),
    json("modules/api/module.json", {format: 2}), file("modules/api/files/z.md", "n\n")]),
    [["app", ["templates/app/template.json: two files have the path z.md, the modules web's and api's; list it under one module's except."]]]);
});

test("except takes globs, matched against the path as the manifest writes it", () => {
  const entry = offered([app({modules: [{id: "web", except: ["docs/**", "{{name}}.md"]}]}, []), ...web({rename: {"r.md": "{{name}}.md"}}),
    file("modules/web/files/docs/a/b.md", "x\n"), file("modules/web/files/r.md", "r\n")]);
  assert.deepEqual(paths(entry, {}), ["src/frontend/package.json"]);
});

test("too many files with the modules, or a condition too long, is refused with the reason", () => {
  const many = Array.from({length: 301}, (_, index) => file("modules/web/files/f" + index + ".txt", "x\n"));
  assert.deepEqual(rejected([app({modules: [{id: "web"}]}, []), json("modules/web/module.json", {format: 2}), ...many]),
    [["app", ["templates/app: 301 files with its modules; a template has at most 300."]]]);
  const ten = Array.from({length: 10}, (_, index) => "f" + index);
  assert.deepEqual(rejected([app({modules: [{id: "web", when: ten}]}, [...ten.map(name => flag(name, false)), flag("g", false)]),
    ...web({when: {"src/**": "g"}})]),
    [["app", ["templates/app/template.json: the module web's condition and the when of src/frontend/package.json are 11 conditions; at most 10."]]]);
});

test("a constant must be one word, said in the manifest's reason", () => {
  const [[, issues]] = rejected([app({constants: {greeting: "hello world"}}, []), file("templates/app/files/README.md", "x\n")]) as [string, string[]][];
  assert.deepEqual(issues, ["templates/app/template.json does not match the template format: constants.greeting: "
    + "one word is needed — up to 100 Latin letters, digits or . _ / @ + -, the first a letter, a digit or _."]);
});

test("a project over 400 files at the defaults is refused when loaded, not only at the preview", () => {
  const common = [json("common/template.json", {format: 1}), ...Array.from({length: 101}, (_, index) => file("common/files/c" + index + ".txt", "c\n"))];
  const own = Array.from({length: 300}, (_, index) => file("templates/app/files/t" + index + ".txt", "t\n"));
  assert.deepEqual(rejected([...common, app({}, []), ...own]),
    [["app", ["The scaffold does not render: the project has 401 files; at most 400 are written."]]]);
});

test("the loaded templates are reused only for the same tree, even when two trees share the key", () => {
  const one = [app({}, []), file("templates/app/files/a.md", "one\n")];
  const two = [app({}, []), file("templates/app/files/a.md", "two\n")];
  const sameKey = () => "collision";
  const first = loadRepositoryOnce(one, "folder", sameKey);
  const second = loadRepositoryOnce(two, "folder", sameKey);
  assert.notEqual(second, first);
  assert.equal(buildScaffold(second.offered[0]!.scaffold, {}, {}).files[0]!.text, "two\n");
  assert.equal(loadRepositoryOnce(two.map(item => ({...item})), "folder", sameKey), second);
});
