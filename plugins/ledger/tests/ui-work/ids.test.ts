import assert from "node:assert/strict";
import { test } from "node:test";
import { recordId } from "../../src/ui/work/registry-forms/ids.ts";

test("generates lowercase IDs from Latin and Cyrillic names", () => {
  assert.equal(recordId("ITQuick Inc.", new Set()), "itquick-inc");
  assert.equal(recordId("Золотая запись", new Set()), "zolotaya-zapis");
  assert.equal(recordId("!!!", new Set()), "record");
});

test("adds the first available suffix and truncates long bases", () => {
  assert.equal(recordId("ITQuick Inc.", new Set(["itquick-inc"])), "itquick-inc-2");
  assert.equal(recordId("ITQuick Inc.", new Set(["itquick-inc", "itquick-inc-2"])), "itquick-inc-3");
  assert.equal(recordId("0123456789012345678901234567890123456789-extra", new Set()),
    "0123456789012345678901234567890123456789");
});
