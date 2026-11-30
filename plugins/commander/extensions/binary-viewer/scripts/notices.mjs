import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { packages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const rootNotices = await readFile(new URL("../../../../../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");
const registered = rootNotices.split("## Commander Binary Viewer (Rust crates)\n")[1]?.split("\n## ")[0] ?? "";
const entries = [];
for (const pkg of packages) {
  if (pkg.source === null) continue;
  if (!registered.includes(`| ${pkg.name} | ${pkg.version} | ${pkg.license} |`)) {
    throw new Error(`Не указана лицензия ${pkg.name} ${pkg.version}`);
  }
  const root = dirname(pkg.manifest_path);
  const files = (await readdir(root)).filter((name) => /^(LICENSE(?:-|$)|COPYING$|UNLICENSE$)/.test(name)).sort();
  if (!files.length) throw new Error(`Нет текста лицензии ${pkg.name} ${pkg.version}`);
  const licenses = await Promise.all(files.map(async (file) => `${file}\n\n${await readFile(join(root, file), "utf8")}`));
  entries.push(`${pkg.name} ${pkg.version} (${pkg.license})\n\n${licenses.join("\n\n")}`);
}
await writeFile(process.argv[2], entries.join("\n\n"));
