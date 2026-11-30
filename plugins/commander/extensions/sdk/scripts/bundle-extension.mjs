import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { rolldown } from "rolldown";

const require = createRequire(import.meta.url);
const zodLicense = join(dirname(require.resolve("zod/package.json")), "LICENSE");
const [, , input, file, ...additionalLicenses] = process.argv;
if (!input || !file) {
  console.error("Usage: node bundle-extension.mjs <entry.ts> <bundle.mjs> [other-license-file ...]");
  process.exit(2);
}

const additional = await Promise.all(additionalLicenses.map(async (path) =>
  basename(path) + "\n\n" + await readFile(path, "utf8"),
));
const notices = ["Zod\n\n" + await readFile(zodLicense, "utf8"), ...additional];
const bundle = await rolldown({ input, platform: "node" });
try {
  await bundle.write({ file, format: "esm", codeSplitting: false });
} finally {
  await bundle.close();
}
await writeFile(join(dirname(file), "THIRD_PARTY_NOTICES"), notices.join("\n"));
