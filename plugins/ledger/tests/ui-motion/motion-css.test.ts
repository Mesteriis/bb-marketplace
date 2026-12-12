// Motion in Ledger says what has just happened and nothing else: every animation and transition runs only for an owner
// who has not asked for less motion, takes its time from the theme's tokens, and moves no geometry.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../../src/", import.meta.url).pathname;
const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? cssFiles(join(dir, entry.name)) : entry.name.endsWith(".css") ? [join(dir, entry.name)] : []);

type Block = { file: string; context: string[]; selector: string; declarations: { property: string; value: string }[] };

/** Every declaration block of a stylesheet with the at-rules and selectors it is nested in. */
function blocks(file: string): Block[] {
  const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
  const found: Block[] = [];
  const stack: string[] = [];
  let text = "";
  const flush = () => {
    const declarations = text.split(";").map(part => part.trim()).filter(part => part.includes(":")).map(part => {
      const at = part.indexOf(":");
      return { property: part.slice(0, at).trim(), value: part.slice(at + 1).trim() };
    });
    if (declarations.length && stack.length) {
      found.push({ file: file.slice(root.length), context: stack.slice(0, -1), selector: stack[stack.length - 1], declarations });
    }
    text = "";
  };
  for (const character of css) {
    if (character === "{") {
      const at = text.lastIndexOf(";");
      const prelude = text.slice(at + 1).trim();
      text = text.slice(0, at + 1);
      flush();
      stack.push(prelude);
    } else if (character === "}") {
      flush();
      stack.pop();
    } else {
      text += character;
    }
  }
  return found;
}

const all = cssFiles(root).flatMap(blocks);
const moving = (property: string) => /^(?:animation|transition)(?:-|$)/u.test(property);
const allowed = new Set(["opacity", "transform", "background-color"]);
const tokens = ["var(--ledger-motion-fast)", "var(--ledger-motion-fast, 120ms)", "var(--ledger-motion)", "var(--ledger-motion, 180ms)",
  "var(--ledger-motion-slow)", "var(--ledger-motion-slow, 280ms)", "var(--ledger-motion-mark)", "var(--ledger-motion-mark, 600ms)",
  "var(--ledger-motion-loop)", "var(--ledger-motion-loop, 1200ms)", "var(--ledger-ease)", "var(--ledger-ease, cubic-bezier(.2, 0, 0, 1))"];
const where = (block: Block) => `${block.file}: ${block.selector}`;

test("the theme names the durations and the curve of every movement", () => {
  const theme = readFileSync(join(root, "ui/theme/theme.css"), "utf8");
  assert.match(theme, /--ledger-motion-fast:\s*120ms;/u);
  assert.match(theme, /--ledger-motion:\s*180ms;/u);
  assert.match(theme, /--ledger-motion-slow:\s*280ms;/u);
  assert.match(theme, /--ledger-motion-mark:\s*600ms;/u);
  assert.match(theme, /--ledger-motion-loop:\s*1200ms;/u);
  assert.match(theme, /--ledger-ease:\s*cubic-bezier\(\.2, 0, 0, 1\);/u);
});

test("nothing moves for an owner who asked for less motion", () => {
  const outside = all.filter(block => !block.selector.startsWith("@keyframes")
    && !block.context.some(rule => rule.startsWith("@keyframes"))
    && block.declarations.some(item => moving(item.property) && item.value !== "none")
    && !block.context.some(rule => /prefers-reduced-motion:\s*no-preference/u.test(rule)));
  assert.deepEqual(outside.map(where), []);
});

test("a movement takes its time and its curve from the theme", () => {
  const literal: string[] = [];
  let found = 0;
  for (const block of all) {
    for (const item of block.declarations) {
      if (!moving(item.property) || item.value === "none") continue;
      found++;
      // A part that may be mounted outside the shell repeats the theme's value as the token's fallback — that value only.
      let own = item.value;
      for (const token of tokens) own = own.replaceAll(token, "token");
      if (/(?<![\w-])\d*\.?\d+m?s\b/u.test(own) || /\b(?:ease(?:-in|-out|-in-out)?|linear|cubic-bezier|steps)\b/u.test(own) || /var\(--ledger-(?:motion|ease)/u.test(own)
        || !item.value.includes("var(--ledger-motion")) literal.push(`${where(block)}: ${item.property}: ${item.value}`);
    }
  }
  assert.ok(found >= 6, `движений найдено ${String(found)} — проверка почти ничего не проверяет`);
  assert.deepEqual(literal, []);
});

test("a transition names what it changes, and only opacity, a transform or a highlight", () => {
  const wrong: string[] = [];
  for (const block of all) {
    for (const item of block.declarations) {
      if (item.property !== "transition" || item.value === "none") continue;
      let value = item.value;
      for (const token of tokens) value = value.replaceAll(token, "token");
      for (const part of value.split(",")) {
        const property = part.trim().split(/\s+/u)[0];
        if (!allowed.has(property)) wrong.push(`${where(block)}: ${property}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test("keyframes move no geometry: opacity, a transform or a highlight only", () => {
  const wrong: string[] = [];
  let frames = 0;
  for (const block of all) {
    if (!block.context.some(rule => rule.startsWith("@keyframes"))) continue;
    frames++;
    for (const item of block.declarations) {
      if (!allowed.has(item.property)) wrong.push(`${block.file}: ${block.context.join(" ")} ${block.selector}: ${item.property}`);
    }
  }
  assert.ok(frames >= 8, `кадров найдено ${String(frames)}`);
  assert.deepEqual(wrong, []);
});

test("no movement is made in code past these rules: no script animation, no utility classes of motion, no smooth scroll", () => {
  const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : /\.(?:ts|tsx|css)$/u.test(entry.name) ? [join(dir, entry.name)] : []);
  const found: string[] = [];
  const files = [...sources(root), join(root, "../app.tsx"), join(root, "../client.tsx")];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const [name, pattern] of [["element.animate()", /\.animate\(/u], ["a utility class of motion", /["'`\s](?:animate|transition|duration|ease)-[a-z0-9[]/u],
      ["smooth scroll", /(?<!over)scroll-behavior:\s*smooth|behavior:\s*["']smooth/u],
      ["a style of motion set in code", /\b(?:animation(?:Name|Duration)?|transition(?:Property|Duration)?)\s*:\s*["'`]/u]] as const) {
      if (file.endsWith(".css") && name !== "smooth scroll") continue;
      if (pattern.test(text)) found.push(`${file.slice(root.length)}: ${name}`);
    }
  }
  assert.ok(files.length > 300, `файлов ${String(files.length)}`);
  assert.deepEqual(found, []);
});
