import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readScaffoldTree } from "../src/adapters/bb/scaffold-tree.ts";
import { commonParams } from "../src/core/scaffolds/common-params.ts";
import { buildScaffold, variants } from "../src/core/scaffolds/model.ts";
import { loadRepository } from "../src/core/scaffolds/source.ts";

const dir = new URL("./fixtures/scaffold-format1/", import.meta.url);
type Expected = {given: Record<string, string | boolean>; values: Record<string, string | boolean>;
  files: {path: string; text: string; executable: boolean; base64?: true}[]};

// The render of a format 1 template as Makosh Git 0.16.4 made it: sections {{#flag}}, {{^flag}}, {{#choice=v}} and
// {{^choice=v}}, |json, free text in prose and JSON, a Makefile, two `when` globs on one file (written by no variant),
// `rename` with a value, `verbatim`, an executable script, a binary file, `ignore`, `editorconfig`, the common layer's
// own `when` and `rename`. Later formats must leave it as it is.
test("every variant of the format 1 golden template renders byte for byte as its fixture", async () => {
  const loaded = loadRepository((await readScaffoldTree(fileURLToPath(new URL("repo", dir)))).files, "folder");
  assert.deepEqual(loaded.rejected, []);
  const entry = loaded.offered.find(item => item.scaffold.id === "golden")!;
  const expected: Expected[] = JSON.parse(readFileSync(new URL("expected/variants.json", dir), "utf8"));
  const given = variants([...commonParams, ...entry.scaffold.params]);
  assert.equal(given.length, 10);
  assert.deepEqual(given, expected.map(item => item.given));
  for (const [index, item] of expected.entries()) {
    const built = buildScaffold(entry.scaffold, item.given, {}, entry.common);
    assert.deepEqual({values: built.values, files: built.files}, {values: item.values, files: item.files}, "variant " + index + " " + JSON.stringify(item.given));
  }
  // The file under two globs (docker and db!=none) is in no variant: format 1 checks defaults and one change at a time.
  assert.equal(expected.some(item => item.files.some(file => file.path === "docker/compose.yaml")), false);
});
