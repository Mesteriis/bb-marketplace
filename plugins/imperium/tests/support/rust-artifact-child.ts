// Дочерний процесс для проверки гонки сборки: собирает артефакт и читает его побайтно.
// Аргументы: вариант (`default` — поставляемый, `testops`, число — размер стека) и число чтений.
import { readFileSync } from "node:fs";
import { buildCoreWasm, type BuildOptions } from "./rust-artifact.ts";

const variant = process.argv[2]!;
const rounds = Number(process.argv[3] ?? 1);
const options: BuildOptions = variant === "default" ? {} : variant === "testops" ? { testOps: true } : { stackSize: Number(variant) };
let last = { sha256: "", size: 0, same: true, reads: 0, path: "" };
for (let i = 0; i < rounds; i += 1) {
  // Каждый круг — «новый процесс тестов»: кэш модуля сброшен, сборка и чтение идут заново.
  const built = buildCoreWasm({ ...options, fresh: true });
  // Повторное чтение с диска: файл не должен исчезать и меняться, пока его читают другие процессы.
  const again = readFileSync(built.path);
  const same = last.same && Buffer.from(built.bytes).equals(again) && (i === 0 || built.sha256 === last.sha256);
  last = { sha256: built.sha256, size: again.length, same, reads: last.reads + 1, path: built.path };
}
console.log(JSON.stringify(last));
