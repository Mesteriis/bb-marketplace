import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the website matches imports by source directory even when the public id changed", t => {
  const root = mkdtempSync(join(tmpdir(), "bb-catalog-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const script = join(root, "site/scripts/catalog.mjs");
  mkdirSync(join(root, "site/scripts"), {recursive: true});
  copyFileSync(new URL("../scripts/catalog.mjs", import.meta.url), script);
  writeFileSync(join(root, "subtrees.json"), JSON.stringify({plugins: [{id:"treadchat",prefix:"plugins/treadchat"}]}));
  writeFileSync(join(root, "marketplace.json"), JSON.stringify({plugins: [
    {id:"makosh-treadchat", source:{git:{subdir:"plugins/treadchat"}}},
    {id:"makosh-mail", source:{git:{subdir:"plugins/mail"}}},
  ]}));
  execFileSync(process.execPath, [script], {cwd: root});
  const result = JSON.parse(readFileSync(join(root, "site/catalog.json"), "utf8"));
  assert.deepEqual(result.plugins.map(({id,own}) => [id,own]), [["makosh-mail",true],["makosh-treadchat",false]]);
});
