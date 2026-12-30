import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sandbox } from "./p3c-repo-facts.ts";

export async function qualityRepository(sandbox: Sandbox) {
  const repository = await sandbox.repo("quality");
  mkdirSync(join(repository, ".bb"));
  const write = (path: string, text: string | Buffer) => writeFileSync(join(repository, path), text);
  const policyFile = ".bb/quality-guard.json";
  const policy = JSON.stringify({
    revision: 1, mode: "observe", profiles: { static: { maxComplexity: 11, required: false } },
    exclusions: [
      { profile: "static", path: "excluded.ts", reviewBy: "2026-12-27" },
      { profile: "static", path: "expired.ts", reviewBy: "2026-12-26" },
    ],
  });
  write(policyFile, policy);
  write("altered.rs", "fn sample() {}\n");
  write("to-delete.ts", "function gone() {}\n");
  write("to-rename.ts", "function keep() {\n  return true;\n}\n");
  await sandbox.commit(repository, "доверенная база");
  await sandbox.git(repository, "switch", "-c", "imperium/request");
  write("note.txt", "заявка");
  write(policyFile, policy.replace('"observe"', '"strict"'));
  const base = await sandbox.commit(repository, "ветка заявки");
  await sandbox.git(repository, "switch", "-c", "candidate");
  write(policyFile, "не JSON");
  renameSync(join(repository, "to-rename.ts"), join(repository, "renamed\n.ts"));
  sandbox.remove(join(repository, "to-delete.ts"));
  write("altered.rs", "fn sample() {\n}\n");
  write("added.test.ts", "function added() {\r\n  if (true) {}\r\n}\r\n");
  write("binary.ts", Buffer.from([255, 0, 9]));
  write("almost-text.ts", Buffer.from([0xf0, 0x9f, 0x92]));
  write("large.ts", " ".repeat(1_048_577));
  write("generated.ts", "// @generated\nfunction generated() {}\n");
  write("excluded.ts", "function excluded() {}\n");
  write("expired.ts", "function expired() {}\n");
  write("invalid.ts", "function invalid(){return 1 < }\n");
  const head = await sandbox.commit(repository, "кандидат");
  write("added.test.ts", "копия расходится с вершиной");
  return { repository, base, head, branch: "imperium/request", defaultBranch: "main", policy };
}
