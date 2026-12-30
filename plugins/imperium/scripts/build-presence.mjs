#!/usr/bin/env node
// Сборка программы проверки присутствия (T1556): Swift → универсальный файл macOS с подписью adhoc и суммы рядом. Пакет
// поставляет готовый файл — владельцу собирать ничего не нужно. Собранную программу сборка не запускает.
//
//   node scripts/build-presence.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(dirname(fileURLToPath(import.meta.url))), "presence");
const source = join(dir, "imperium-presence.swift");
const program = join(dir, "imperium-presence");
const work = mkdtempSync(join(tmpdir(), "imperium-presence-"));
const run = (command, args) => execFileSync(command, args, { stdio: "inherit" });
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

try {
  const slices = ["arm64", "x86_64"].map((arch) => {
    const slice = join(work, arch);
    run("swiftc", ["-O", "-target", `${arch}-apple-macos12`, "-module-cache-path", join(work, "modules"), "-o", slice, source]);
    run("strip", [slice]);
    return slice;
  });
  run("lipo", ["-create", "-output", program, ...slices]);
  run("codesign", ["--force", "--sign", "-", "--identifier", "ru.imperium.presence", program]);
  chmodSync(program, 0o755);
  writeFileSync(join(dir, "BUILD-INFO.json"), `${JSON.stringify({ sha256: sha256(program), source_digest: sha256(source) }, null, 2)}\n`);
  console.log(`presence: ${readFileSync(program).length} байт`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
