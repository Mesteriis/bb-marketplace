import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSubtrees } from "./check-subtrees.mjs";
function fixture(t, edit = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "subtrees-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plugin = { id: "example", prefix: "plugins/example", upstream: "https://github.com/author/plugin.git", upstreamRevision: "b".repeat(40), upstreamSubdir: ".", maintenance: "fork", fork: "https://github.com/avm-bb/makosh-example.git", branch: "marketplace/example", commit: "a".repeat(40), remote: "plugin-example", upstreamRemote: "upstream-example" };
  const registry = { schemaVersion: 1, plugins: [plugin] };
  const catalog = { plugins: [{ id: "example", displayName: "Makosh Example", source: { git: { url: "https://github.com/avm-bb/bb-marketplace.git", subdir: "plugins/example", ref: "main" } } }] };
  edit(registry, catalog);
  mkdirSync(join(root, "plugins/example"), { recursive: true });
  writeFileSync(join(root, "plugins/example/package.json"), "{}");
  writeFileSync(join(root, "subtrees.json"), JSON.stringify(registry));
  writeFileSync(join(root, "marketplace.json"), JSON.stringify(catalog));
  return root;
}
test("accepts an independent fork and aggregate source", t => assert.deepEqual(validateSubtrees(fixture(t)), []));
test("rejects duplicate subtrees and remotes", t => {
  const errors = validateSubtrees(fixture(t, r => r.plugins.push({ ...r.plugins[0] })));
  assert.deepEqual(errors, ["duplicate subtree: example", "invalid or duplicate remote: plugin-example", "invalid or duplicate remote: upstream-example"]);
});
test("rejects a source outside the maintained aggregate", t => {
  const root = fixture(t, (_, c) => c.plugins[0].source.git.url = "https://github.com/author/plugin.git");
  assert.deepEqual(validateSubtrees(root), ["missing maintained catalog source: example"]);
});
test("rejects traversal and a fork owned by another account", t => {
  const root = fixture(t, r => { r.plugins[0].prefix = "../example"; r.plugins[0].fork = "https://github.com/author/plugin.git"; });
  assert.deepEqual(validateSubtrees(root), ["invalid prefix: example", "invalid maintained fork: example", "missing package: example", "missing maintained catalog source: example"]);
});

function standalone(registry, catalog) {
  Object.assign(registry.plugins[0], {
    maintenance: "standalone", upstreamSubdir: "packages/original",
    fork: "https://github.com/avm-bb/makosh-renamed.git", branch: "main",
  });
  catalog.plugins[0].id = "renamed";
  catalog.plugins[0].displayName = "Makosh Renamed";
}

function aggregate(registry) {
  const plugin = registry.plugins[0];
  plugin.maintenance = "aggregate";
  delete plugin.fork;
  delete plugin.remote;
  delete plugin.branch;
}

test("a standalone plugin uses the published id and keeps its original path", t => {
  assert.deepEqual(validateSubtrees(fixture(t, standalone)), []);
  const root = fixture(t, (r, c) => {
    standalone(r, c);
    r.plugins[0].fork = "https://github.com/avm-bb/author-plugins.git";
  });
  assert.deepEqual(validateSubtrees(root), ["invalid maintained fork: example"]);
});

function originalPackage(t, id, displayName, edit = () => {}) {
  const root = fixture(t, (r, c) => {
    standalone(r, c);
    Object.assign(r.plugins[0], {
      id, prefix: `plugins/${id}`, upstreamSubdir: `plugins/${id}`,
      fork: `https://github.com/avm-bb/bb-plugin-${id}.git`,
      remote: `plugin-${id}`, upstreamRemote: `upstream-${id}`,
    });
    Object.assign(c.plugins[0], { id, displayName });
    c.plugins[0].source.git.subdir = `plugins/${id}`;
    edit(r.plugins[0], c.plugins[0]);
  });
  mkdirSync(join(root, "plugins", id));
  writeFileSync(join(root, "plugins", id, "package.json"), "{}");
  return root;
}

test("standalone packages without runtime changes keep the authors' exact names", t => {
  for (const [id, name] of [
    ["agent-instructions", "Agent instructions"],
    ["open-in-window", "Open in Window"],
    ["scott-secrets", "Secrets"],
    ["source-control", "Source Control"],
  ]) {
    assert.deepEqual(validateSubtrees(originalPackage(t, id, name)), []);
  }
});

test("rejects rebranding, a mismatched repository or a different catalog id for an original", t => {
  const errors = edit => validateSubtrees(originalPackage(t, "scott-secrets", "Secrets", edit));
  assert.deepEqual(errors((_, c) => c.displayName = "Makosh Secrets"), ["invalid upstream display name: scott-secrets"]);
  assert.deepEqual(errors(p => p.fork = "https://github.com/avm-bb/makosh-scott-secrets.git"), ["invalid maintained fork: scott-secrets"]);
  assert.deepEqual(errors((_, c) => c.id = "secrets"), ["invalid maintained fork: scott-secrets"]);
});

test("changes maintained in the aggregate have only an upstream remote", t => {
  assert.deepEqual(validateSubtrees(fixture(t, aggregate)), []);
  const root = fixture(t, r => { r.plugins[0].maintenance = "aggregate"; });
  assert.deepEqual(validateSubtrees(root), ["aggregate has a maintained remote: example"]);
});

test("rejects old owners, unsafe or missing upstream paths and unknown maintenance modes", t => {
  const errors = edit => validateSubtrees(fixture(t, edit));
  assert.deepEqual(errors(r => r.plugins[0].fork = "https://github.com/Mesteriis/plugin.git"), ["invalid maintained fork: example"]);
  assert.deepEqual(errors((r,c) => c.plugins[0].source.git.url = "https://github.com/Mesteriis/bb-marketplace.git"), ["missing maintained catalog source: example"]);
  assert.deepEqual(errors(r => r.plugins[0].maintenance = "other"), ["invalid maintenance mode: example"]);
  assert.deepEqual(errors(r => r.plugins[0].upstreamRevision = "main"), ["invalid upstream revision: example"]);
  assert.deepEqual(errors(r => r.plugins[0].branch = "main"), ["invalid maintained branch: example"]);
  for (const dir of [".", "", "plugins/../outside", "/absolute", "a//b", undefined]) {
    assert.deepEqual(errors((r,c) => { standalone(r,c); r.plugins[0].upstreamSubdir = dir; }), ["invalid upstream directory: example"]);
  }
});

test("setting up Git is repeatable and preserves a developer's custom remote", t => {
  const root = fixture(t, aggregate);
  const git = (...args) => execFileSync("git", args, {cwd: root, encoding:"utf8"}).trim();
  const script = join(root, "scripts", "configure-subtree-remotes.mjs");
  mkdirSync(join(root, "scripts"));
  for (const name of ["configure-subtree-remotes.mjs", "check-subtrees.mjs"]) {
    copyFileSync(new URL(name, import.meta.url), join(root, "scripts", name));
  }
  git("init", "--quiet");
  const configure = () => execFileSync(process.execPath, [script], {cwd: root, stdio: "pipe"});
  configure();
  configure();
  assert.equal(git("remote"), "upstream-example");
  assert.equal(git("remote", "get-url", "upstream-example"), "https://github.com/author/plugin.git");
  git("remote", "set-url", "upstream-example", "https://github.com/elsewhere/plugin.git");
  assert.throws(configure, /already points elsewhere/);
  assert.equal(git("remote", "get-url", "upstream-example"), "https://github.com/elsewhere/plugin.git");
});

test("fork names follow the stable id and never point at an entire collection", t => {
  for (const repo of ["bb-plugin-example", "makosh-wrong", "bb-marketplace"]) {
    const root = fixture(t, r => { r.plugins[0].fork = "https://github.com/avm-bb/" + repo + ".git"; });
    assert.deepEqual(validateSubtrees(root), ["invalid maintained fork: example"]);
  }
});

test("a prefixed ID keeps a single Makosh prefix", t => {
  const root = fixture(t, (r, c) => {
    standalone(r, c);
    c.plugins[0].id = "makosh-treadchat";
    c.plugins[0].displayName = "Makosh TreadChat";
    r.plugins[0].fork = "https://github.com/avm-bb/makosh-treadchat.git";
  });
  assert.deepEqual(validateSubtrees(root), []);
});

test("the display name identifies a maintained edition, including in-tree changes", t => {
  const root = fixture(t, (r, c) => {
    aggregate(r);
    c.plugins[0].displayName = "Example";
  });
  assert.deepEqual(validateSubtrees(root), ["missing Makosh display name: example"]);
});

test("a missing id cannot become a literal undefined repository name", t => {
  const root = fixture(t, (r, c) => {
    delete c.plugins[0].id;
    r.plugins[0].fork = "https://github.com/avm-bb/makosh-undefined.git";
  });
  assert.deepEqual(validateSubtrees(root), ["invalid maintained fork: example"]);
});
