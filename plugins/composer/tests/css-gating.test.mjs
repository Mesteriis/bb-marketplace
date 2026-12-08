import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// Top-level selector lists: text before each `{` at brace depth 0 (and inside @media).
function topLevelPreludes(source) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") { if (depth === 0) out.push(source.slice(start, i).trim()); depth++; }
    else if (ch === "}") { depth--; if (depth === 0) start = i + 1; }
  }
  return out;
}

test("every top-level rule sits behind the master flag", () => {
  const rules = topLevelPreludes(css).filter((p) => !p.startsWith("@keyframes") && !p.startsWith("@media"));
  assert.ok(rules.length >= 6);
  for (const prelude of rules) assert.match(prelude, /^:root\[data-mc="on"\]/, prelude);
});

test("the media block only holds flag-gated rules", () => {
  const start = css.indexOf("@media");
  let depth = 0, end = start;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) { end = i; break; }
  }
  const inner = css.slice(css.indexOf("{", start) + 1, end);
  const preludes = topLevelPreludes(inner);
  assert.ok(preludes.length >= 2);
  for (const prelude of preludes) assert.match(prelude, /^:root\[data-mc="on"\]/, prelude);
});

test("each part has a switch that turns its rules off", () => {
  for (const part of ["shelf", "actions", "menu", "footer", "motion"])
    assert.ok(css.includes(`[data-mc-off~="${part}"]`), part);
});

test("no rule hides anything: BB shows only the first three plugin groups inline", () => {
  assert.doesNotMatch(css, /display:\s*none|visibility:\s*hidden/);
});
