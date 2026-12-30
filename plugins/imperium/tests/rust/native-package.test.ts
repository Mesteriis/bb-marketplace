// PR-04: проверки поставки ядра — сценарии `scripts/verify-native.mjs`, `check-licenses.mjs`, `build-native.mjs`.
// Отказы проверяются на временном каталоге плагина (свой git, поддельный артефакт); настоящая сборка и пересборка —
// шаги интегратора (`npm run build:native`, `npm run verify:native`), здесь cargo не собирает ничего.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const script = (name: string): string => join(pluginRoot, "scripts", name);
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const WASM = Buffer.from("\0asm\x01\0\0\0 поддельный модуль поставки");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "native-package-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(name: string, args: string[], env: NodeJS.ProcessEnv = {}): { code: number | null; out: string } {
  const done = spawnSync(process.execPath, [script(name), ...args], {
    encoding: "utf8",
    env: { ...process.env, npm_config_cache: join(dir, "npm-cache"), ...env },
  });
  return { code: done.status, out: done.stdout + done.stderr };
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

interface Plugin {
  readonly root: string;
  readonly native: string;
  writeNative(wasm?: Uint8Array, info?: Record<string, unknown>): void;
}

/** Плагин в отдельном git: `rust/`, `package.json` и три файла поставки, согласованные между собой. */
const LIB = "rust/crates/c/src/lib.rs";
/** Отпечаток по требованию: путь от rust/, NUL, содержимое, NUL — по всем входам сборки в порядке путей. */
const DIGEST = sha256(Buffer.from("crates/c/src/lib.rs\0// ядро\n\0"));

function plugin(files: readonly string[] = ["native", "rust"]): Plugin {
  const root = join(dir, "plugin");
  const native = join(root, "native");
  mkdirSync(join(root, "rust", "crates", "c", "src"), { recursive: true });
  mkdirSync(native);
  writeFileSync(join(root, LIB), "// ядро\n");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "p", version: "1.0.0", files }));
  git(root, "init", "-q");
  git(root, "add", "rust", "package.json");
  git(root, "commit", "-qm", "источник");
  const writeNative = (wasm: Uint8Array = WASM, info: Record<string, unknown> = {}): void => {
    writeFileSync(join(native, "imperium-core.wasm"), wasm);
    writeFileSync(join(native, "imperium-core.wasm.sha256"), `${sha256(wasm)}  imperium-core.wasm\n`);
    const full = { core_version: "0.1.0", abi: 1, schema: 1, source_tree: git(root, "rev-parse", "HEAD:./rust"), source_digest: DIGEST, sha256: sha256(wasm), ...info };
    writeFileSync(join(native, "BUILD-INFO.json"), JSON.stringify(full));
  };
  writeNative();
  return { root, native, writeNative };
}

const verify = (p: Plugin, env: NodeJS.ProcessEnv = {}) => run("verify-native.mjs", ["--plugin", p.root], env);

/** `rustc`, у которого нет цели wasm32: sysroot — пустой каталог. */
function withoutTarget(): NodeJS.ProcessEnv {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(dir, "sysroot"), { recursive: true });
  writeFileSync(join(bin, "rustc"), `#!/bin/sh\necho '${join(dir, "sysroot")}'\n`);
  chmodSync(join(bin, "rustc"), 0o755);
  return { PATH: `${bin}:${process.env.PATH}` };
}

describe("verify:native — отказы", () => {
  const expectRefusal = (result: { code: number | null; out: string }, reason: string): void => {
    expect(result.out).toContain(reason);
    expect(result.code).toBe(1);
  };

  it("(2) один байт артефакта подменён → sha256_mismatch", () => {
    const p = plugin();
    const bytes = readFileSync(join(p.native, "imperium-core.wasm"));
    bytes[bytes.length - 1]! ^= 1;
    writeFileSync(join(p.native, "imperium-core.wasm"), bytes);
    expectRefusal(verify(p), "sha256_mismatch");
  });

  it("(3) правка исходника без пересборки → source_tree_stale: и в рабочем дереве, и после коммита", () => {
    const p = plugin();
    writeFileSync(join(p.root, LIB), "// правка\n");
    expectRefusal(verify(p), "source_tree_stale");
    git(p.root, "commit", "-qam", "правка");
    expectRefusal(verify(p), "source_tree_stale");
  });

  it("(4) лишний файл в native/ → unexpected_file; отсутствующий → missing_file", () => {
    const p = plugin();
    writeFileSync(join(p.native, "notes.txt"), "лишнее");
    expectRefusal(verify(p), "unexpected_file: notes.txt");
    rmSync(join(p.native, "notes.txt"));
    rmSync(join(p.native, "imperium-core.wasm.sha256"));
    expectRefusal(verify(p), "missing_file: imperium-core.wasm.sha256");
  });

  it.each([
    ["core_version", undefined],
    ["abi", 2],
    ["schema", "1"],
    ["source_tree", "HEAD"],
    ["sha256", ""],
    ["source_digest", undefined],
  ])("формат BUILD-INFO.json: %s = %j → build_info_invalid", (field, value) => {
    const p = plugin();
    p.writeNative(WASM, { [field]: value });
    expectRefusal(verify(p), `build_info_invalid: ${field}`);
  });

  it.each(["/Users/", "/home/", "C:\\", "/.rustup/", "/.cargo/"])("путь машины сборки %s в модуле → absolute_path_in_artifact", (needle) => {
    const p = plugin();
    p.writeNative(Buffer.concat([WASM, Buffer.from(`${needle}x`)]));
    expectRefusal(verify(p), `absolute_path_in_artifact: ${needle}`);
  });

  it("(6) пакет без native/imperium-core.wasm → отказ проверки состава", () => {
    expectRefusal(verify(plugin(["rust"])), "package_content: нет native/imperium-core.wasm");
  });

  it("(6) в пакет попал rust/target → отказ проверки состава", () => {
    const p = plugin();
    mkdirSync(join(p.root, "rust", "target"));
    writeFileSync(join(p.root, "rust", "target", "artifact.bin"), "сборочный мусор");
    writeFileSync(join(p.root, ".git", "info", "exclude"), "rust/target/\n");
    expectRefusal(verify(p), "package_content: лишний rust/target/artifact.bin");
  });
});

describe("нет цели wasm32 → blocked_toolchain (TC), а не успех", () => {
  it("(7) verify:native: всё до пересборки сходится, пересобрать нечем — код 3", () => {
    const result = verify(plugin(), withoutTarget());
    expect(result.out).toContain("blocked_toolchain (TC)");
    expect(result.code).toBe(3);
  });

  it("(7) build:native — код 3, в native/ ничего не пишется", () => {
    const p = plugin();
    rmSync(p.native, { recursive: true });
    const result = run("build-native.mjs", ["--plugin", p.root], withoutTarget());
    expect(result.out).toContain("blocked_toolchain (TC)");
    expect(result.code).toBe(3);
    expect(() => readdirSync(p.native)).toThrow();
  });
});

describe("check:licenses", () => {
  let metadata: { packages: { name: string; version: string; source: string | null; license: string | null }[] };
  let lock: string;
  beforeAll(() => {
    const rust = join(pluginRoot, "rust");
    metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--offline", "--format-version", "1"], { cwd: rust, encoding: "utf8", maxBuffer: 1 << 26 }));
    lock = readFileSync(join(rust, "Cargo.lock"), "utf8");
  }, 120_000);

  function check(change: (copy: typeof metadata) => void = () => {}, lockText: string = lock): { code: number | null; out: string } {
    const copy = structuredClone(metadata);
    change(copy);
    writeFileSync(join(dir, "metadata.json"), JSON.stringify(copy));
    writeFileSync(join(dir, "Cargo.lock"), lockText);
    return run("check-licenses.mjs", ["--metadata", join(dir, "metadata.json"), "--lock", join(dir, "Cargo.lock")]);
  }

  it("(5) принятое дерево: 80 внешних пакетов перечня → успех", () => {
    const result = check();
    expect(result.out).toContain("80 внешних пакетов");
    expect(result.code).toBe(0);
  });

  it.each(["GPL-3.0", "GPL-3.0 OR MIT", "", null])("(5) лицензия %j → отказ с именем крейта", (license) => {
    const result = check((copy) => void (copy.packages.find((p) => p.name === "oxc_parser")!.license = license));
    expect(result.out).toContain("license_rejected: oxc_parser 0.164.0");
    expect(result.code).toBe(1);
  });

  it("(5) лицензия из общего списка, но не та, что в перечне → отказ", () => {
    const result = check((copy) => void (copy.packages.find((p) => p.name === "oxc_parser")!.license = "Apache-2.0"));
    expect(result.out).toContain("license_rejected: oxc_parser 0.164.0");
    expect(result.code).toBe(1);
  });

  it("пакет с links → отказ", () => {
    const result = check((copy) => void Object.assign(copy.packages.find((p) => p.name === "oxc_span")!, { links: "z" }));
    expect(result.out).toContain("links_not_allowed: oxc_span 0.164.0");
    expect(result.code).toBe(1);
  });

  it.each([{ uses_default_features: true }, { features: ["serialize"] }])("прямая зависимость с %j → отказ", (change) => {
    const result = check((copy) => {
      const core = copy.packages.find((p) => p.name === "imperium-core") as unknown as { dependencies: { name: string }[] };
      Object.assign(core.dependencies.find((d) => d.name === "oxc_parser")!, change);
    });
    expect(result.out).toContain("features_not_allowed: oxc_parser");
    expect(result.code).toBe(1);
  });

  it("(5) лишний пакет в Cargo.lock → отказ с именем", () => {
    const extra = `${lock}\n[[package]]\nname = "left-pad"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`;
    const result = check(() => {}, extra);
    expect(result.out).toContain("unexpected_package: left-pad 1.0.0");
    expect(result.code).toBe(1);
  });

  it("(5) иная версия в Cargo.lock → отказ с именем", () => {
    const result = check(() => {}, lock.replace('name = "oxc_span"\nversion = "0.164.0"', 'name = "oxc_span"\nversion = "0.165.0"'));
    expect(result.out).toContain("unexpected_package: oxc_span 0.165.0");
    expect(result.out).toContain("missing_package: oxc_span 0.164.0");
    expect(result.code).toBe(1);
  });

  it("источник не crates.io → отказ с именем", () => {
    const result = check(() => {}, lock.replace('name = "oxc_span"\nversion = "0.164.0"\nsource = "registry+', 'name = "oxc_span"\nversion = "0.164.0"\nsource = "git+'));
    expect(result.out).toContain("foreign_source: oxc_span 0.164.0");
    expect(result.code).toBe(1);
  });
});

it("стек поставки не меньше 1 МиБ: в сценариях и README ядра нет меньшего stack-size", () => {
  const files = [...readdirSync(join(pluginRoot, "scripts")).map((name) => join(pluginRoot, "scripts", name)), join(pluginRoot, "rust", "README.md")];
  const small = files.flatMap((file) => [...readFileSync(file, "utf8").matchAll(/stack-size=(\d+)/g)].filter((m) => Number(m[1]) < 1_048_576).map((m) => `${file}: ${m[0]}`));
  expect(small).toEqual([]);
});

/** Подставной toolchain: цель wasm32 «есть», cargo — сценарий теста. */
function fakeToolchain(cargo: string): NodeJS.ProcessEnv {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(dir, "sysroot", "lib", "rustlib", "wasm32-unknown-unknown"), { recursive: true });
  writeFileSync(join(bin, "rustc"), `#!/bin/sh\necho '${join(dir, "sysroot")}'\n`);
  writeFileSync(join(bin, "cargo"), cargo);
  chmodSync(join(bin, "rustc"), 0o755);
  chmodSync(join(bin, "cargo"), 0o755);
  return { PATH: `${bin}:${process.env.PATH}` };
}

/** cargo, «собирающий» заданный модуль в `CARGO_TARGET_DIR` и записывающий своё окружение. */
function cargoProducing(wasm: Uint8Array): string {
  writeFileSync(join(dir, "module.wasm"), wasm);
  return `#!/bin/sh\nenv > '${join(dir, "cargo-env")}'\nout="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release"\nmkdir -p "$out"\ncp '${join(dir, "module.wasm")}' "$out/imperium_bridge.wasm"\n`;
}

describe("verify:native — суммы и пересборка", () => {
  it.each([
    ["BUILD-INFO.sha256", (p: Plugin) => p.writeNative(WASM, { sha256: "0".repeat(64) })],
    [".sha256", (p: Plugin) => writeFileSync(join(p.native, "imperium-core.wasm.sha256"), `${"0".repeat(64)}  imperium-core.wasm\n`)],
  ])("расходится только %s → sha256_mismatch", (_name, spoil) => {
    const p = plugin();
    spoil(p);
    const result = verify(p, fakeToolchain(cargoProducing(WASM)));
    expect(result.out).toContain("sha256_mismatch");
    expect(result.code).toBe(1);
  });

  it("пересборка даёт те же байты → принято; другие → NOT_REPRODUCIBLE", () => {
    const p = plugin();
    expect(verify(p, fakeToolchain(cargoProducing(WASM))).code).toBe(0);
    const result = verify(p, fakeToolchain(cargoProducing(Buffer.concat([WASM, Buffer.from("!")]))));
    expect(result.out).toContain("NOT_REPRODUCIBLE: пересборка 1");
    expect(result.code).toBe(1);
  });
});

describe("verify:native --fast — без cargo, в обычном check", () => {
  const fast = (p: Plugin) => run("verify-native.mjs", ["--fast", "--plugin", p.root], fakeToolchain("#!/bin/sh\nexit 97\n"));

  it("согласованная поставка принята, cargo не запускается", () => {
    const result = fast(plugin());
    expect(result.out).toContain("verify:native (быстрая): принято");
    expect(result.code).toBe(0);
  });

  it("правка rust/ без пересборки → source_tree_stale", () => {
    const p = plugin();
    writeFileSync(join(p.root, LIB), "// правка\n");
    git(p.root, "commit", "-qam", "правка");
    const result = fast(p);
    expect(result.out).toContain("source_tree_stale");
    expect(result.code).toBe(1);
  });

  it("копия без .git (git archive): принята; правка входа сборки видна, target/ и README — нет", () => {
    const p = plugin();
    rmSync(join(p.root, ".git"), { recursive: true });
    mkdirSync(join(p.root, "rust", "target"));
    writeFileSync(join(p.root, "rust", "target", "мусор.rs"), "x");
    writeFileSync(join(p.root, "rust", "README.md"), "заметка");
    const accepted = fast(p);
    expect(accepted.out).toContain("verify:native (быстрая): принято");
    expect(accepted.code).toBe(0);
    writeFileSync(join(p.root, LIB), "// правка\n");
    const changed = fast(p);
    expect(changed.out).toContain("source_tree_stale");
    expect(changed.code).toBe(1);
  });

  it.each(["rust/Cargo.toml", "rust/Cargo.lock", "rust/rust-toolchain.toml", "rust/crates/c/Cargo.toml", "rust/crates/c/build.rs", "rust/crates/c/src/новый.rs", "rust/.cargo/config.toml"])(
    "появление входа сборки %s без пересборки → source_tree_stale", (added) => {
      const p = plugin();
      mkdirSync(dirname(join(p.root, added)), { recursive: true });
      writeFileSync(join(p.root, added), "x");
      const result = fast(p);
      expect(result.out).toContain("source_tree_stale");
      expect(result.code).toBe(1);
    });

  it("обычный check зовёт быструю проверку, check:rust — настоящую холодную серию", () => {
    const { scripts } = JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };
    // npm сам выполняет `precheck` перед `check`: проверка обязательна, строка `check` остаётся прежней (её закрепляют другие тесты).
    expect(scripts.precheck).toBe("npm run verify:native:fast");
    expect(scripts["verify:native:fast"]).toBe("node scripts/verify-native.mjs --fast");
    expect(scripts["check:rust"]).toContain("IMPERIUM_REAL_COLD=1 vitest run tests/rust");
  });
});

describe("build:native — окружение и ворота", () => {
  it("настройки Cargo и rustc из окружения не доходят до сборки, CARGO_HOME сохраняется", () => {
    const env = fakeToolchain(cargoProducing(WASM));
    mkdirSync(join(dir, "rust"));
    const inherited = {
      CARGO_PROFILE_RELEASE_OPT_LEVEL: "1", CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: "-Copt-level=1", CARGO_BUILD_RUSTFLAGS: "-Copt-level=1",
      CARGO_ENCODED_RUSTFLAGS: "-Copt-level=1", RUSTFLAGS: "-Copt-level=1", RUSTC: "/чужой/rustc", RUSTC_WRAPPER: "/чужой/обёртка",
      RUSTC_WORKSPACE_WRAPPER: "/чужой/обёртка", RUSTUP_TOOLCHAIN: "nightly", CARGO_HOME: join(dir, "cargo-home"),
    };
    const source = `import(${JSON.stringify(script("build-native.mjs"))}).then((m) => m.buildWasm(${JSON.stringify(join(dir, "rust"))}))`;
    const done = spawnSync(process.execPath, ["-e", source], { encoding: "utf8", env: { ...process.env, ...env, ...inherited } });
    expect(done.status).toBe(0);
    const seen = readFileSync(join(dir, "cargo-env"), "utf8").split("\n");
    const names = seen.map((line) => line.slice(0, line.indexOf("=")));
    for (const name of Object.keys(inherited).filter((key) => key !== "CARGO_HOME" && key !== "RUSTFLAGS")) expect(names).not.toContain(name);
    expect(seen).toContain(`CARGO_HOME=${join(dir, "cargo-home")}`);
    const flags = seen.find((line) => line.startsWith("RUSTFLAGS="))!;
    expect(flags).toContain("--remap-path-prefix=");
    expect(flags).not.toContain("opt-level");
  });

  it("лицензии не приняты → отказ до сборки: cargo build не запускается, native/ не пишется", () => {
    const rust = join(pluginRoot, "rust");
    const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--offline", "--format-version", "1"], { cwd: rust, encoding: "utf8", maxBuffer: 1 << 26 })) as {
      packages: { name: string; license: string | null }[];
    };
    metadata.packages.find((p) => p.name === "oxc_parser")!.license = "GPL-3.0";
    writeFileSync(join(dir, "metadata.json"), JSON.stringify(metadata));
    const p = plugin();
    rmSync(p.native, { recursive: true });
    writeFileSync(join(p.root, "rust", "Cargo.lock"), readFileSync(join(rust, "Cargo.lock")));
    const env = fakeToolchain(`#!/bin/sh\nif [ "$1" = metadata ]; then cat '${join(dir, "metadata.json")}'; else echo x > '${join(dir, "built")}'; fi\n`);
    const result = run("build-native.mjs", ["--plugin", p.root], env);
    expect(result.out).toContain("license_rejected: oxc_parser 0.164.0");
    expect(result.code).toBe(1);
    expect(readdirSync(dir)).not.toContain("built");
    expect(() => readdirSync(p.native)).toThrow();
  }, 120_000);
});
