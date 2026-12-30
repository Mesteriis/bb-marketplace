// P8-02d (T552-02, T552-03): файловый адаптер копии — дескрипторы закрываются на всех путях отказа, caseInsensitive делает
// ровно одно наблюдение исходного пути (поведение базы 4d0872fdf). Сбои fs внедряются подменой модуля `node:fs`.
import { readdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir, removeTempDirs } from "../../../tests/support/backup-files.ts";

const fail = vi.hoisted(() => ({ fstat: false, read: false, stat: [] as boolean[], statCalls: [] as string[], statMode: false }));

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    fstatSync: ((fd: number) => {
      if (fail.fstat) throw new Error("fstat failed");
      return real.fstatSync(fd);
    }) as typeof real.fstatSync,
    readSync: ((...args: Parameters<typeof real.readSync>) => {
      if (fail.read) throw new Error("read failed");
      return real.readSync(...args);
    }) as typeof real.readSync,
    statSync: ((path: string, ...rest: unknown[]) => {
      if (fail.statMode) {
        fail.statCalls.push(String(path));
        if (fail.stat.shift() === true) throw new Error("stat failed");
      }
      return (real.statSync as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.statSync,
  };
});

const { createBackupFiles } = await import("./backup.ts");

const openFds = (): number => readdirSync("/dev/fd").length;

beforeEach(() => {
  fail.fstat = false;
  fail.read = false;
  fail.stat = [];
  fail.statCalls = [];
  fail.statMode = false;
});
afterEach(removeTempDirs);

describe("createBackupFiles: дескрипторы не текут", () => {
  const prepare = () => {
    const dir = makeTempDir();
    writeFileSync(`${dir}/c.db`, "abc");
    const files = createBackupFiles();
    return { path: `${dir}/c.db`, files, identity: files.inspect(`${dir}/c.db`).identity };
  };

  for (const op of ["scan", "sha256"] as const) {
    const call = (p: ReturnType<typeof prepare>) => (op === "scan" ? p.files.scan(p.path, p.identity, ["a"]) : p.files.sha256(p.path, p.identity));

    it(`${op}: успех — число открытых дескрипторов прежнее`, () => {
      const p = prepare();
      const before = openFds();
      call(p);
      expect(openFds()).toBe(before);
    });

    it(`${op}: fstat бросает — исключение наверх, дескриптор закрыт`, () => {
      const p = prepare();
      const before = openFds();
      fail.fstat = true;
      expect(() => call(p)).toThrow("fstat failed");
      fail.fstat = false;
      expect(openFds()).toBe(before);
    });

    it(`${op}: чтение бросает — исключение наверх, дескриптор закрыт`, () => {
      const p = prepare();
      const before = openFds();
      fail.read = true;
      expect(() => call(p)).toThrow("read failed");
      fail.read = false;
      expect(openFds()).toBe(before);
    });

    it(`${op}: inode не тот — исключение, дескриптор закрыт`, () => {
      const p = prepare();
      const before = openFds();
      expect(() => (op === "scan" ? p.files.scan(p.path, "0:0", ["a"]) : p.files.sha256(p.path, "0:0"))).toThrow();
      expect(openFds()).toBe(before);
    });
  }
});

describe("createBackupFiles.caseInsensitive: поведение базы 4d0872fdf", () => {
  const dirWithFile = (name: string) => {
    const dir = makeTempDir();
    writeFileSync(`${dir}/${name}`, "x");
    return `${dir}/${name}`;
  };

  it("исходный путь наблюдается ровно один раз; второй stat — только по имени с другим регистром", () => {
    const path = dirWithFile("Mixed.db");
    fail.statMode = true;
    createBackupFiles().caseInsensitive(path);
    expect(fail.statCalls).toEqual([path, path.replace("Mixed.db", "MIXED.DB")]);
  });

  it("stat исходного пути бросает → true (осторожно), второго наблюдения нет", () => {
    const path = dirWithFile("Mixed.db");
    fail.statMode = true;
    fail.stat = [true];
    expect(createBackupFiles().caseInsensitive(path)).toBe(true);
    expect(fail.statCalls).toEqual([path]);
  });

  it("stat имени с другим регистром бросает → false", () => {
    const path = dirWithFile("Mixed.db");
    fail.statMode = true;
    fail.stat = [false, true];
    expect(createBackupFiles().caseInsensitive(path)).toBe(false);
  });

  it("имя без букв в другом регистре: swapped равно имени → true без второго stat", () => {
    const path = dirWithFile("123.456");
    fail.statMode = true;
    expect(createBackupFiles().caseInsensitive(path)).toBe(true);
    expect(fail.statCalls).toEqual([path]);
  });
});
