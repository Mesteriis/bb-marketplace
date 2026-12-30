// T1556: запуск программы проверки присутствия. Настоящая программа (окно macOS) здесь не вызывается: вместо неё сценарий.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOwnerPresence } from "./owner-presence.ts";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "presence-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SCRIPT = `#!/bin/sh
echo "$#:$1:$2" >> "$(dirname "$0")/calls"
[ "$1" = check ] && exit 0
case "$2" in
  да) exit 0 ;;
  нет) exit 1 ;;
  недоступно) exit 2 ;;
  повис) exec sleep 5 ;;
  *) exit 9 ;;
esac
`;

function program(body = SCRIPT, sha?: string) {
  const path = join(dir, "program");
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return { path, sha256: sha ?? createHash("sha256").update(body).digest("hex") };
}
const calls = () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : []);
const darwin = (over: Partial<Parameters<typeof createOwnerPresence>[0]> = {}) => createOwnerPresence({ program: program(), platform: "darwin", ...over });

describe("проверка присутствия", () => {
  it("доступность и ответы программы; причина уходит одним аргументом", async () => {
    const presence = darwin();
    expect(await presence.available()).toEqual({ available: true });
    expect(await presence.confirm("да")).toBe("confirmed");
    expect(await presence.confirm("нет")).toBe("declined");
    expect(await presence.confirm("недоступно")).toBe("unavailable");
    const reason = "«два слова»; \"три\"";
    expect(await presence.confirm(reason)).toBe("failed");
    expect(calls().at(-1)).toBe(`2:confirm:${reason}`);
  });

  it.each([
    ["не Mac", { platform: "linux" as const }, "not_mac"],
    ["программы нет", { program: null }, "no_program"],
  ])("%s — недоступно, программа не запускается", async (_name, over, reason) => {
    const presence = darwin(over);
    expect(await presence.available()).toEqual({ available: false, reason });
    expect(await presence.confirm("да")).toBe("unavailable");
    expect(calls()).toEqual([]);
  });

  it("контрольная сумма не сошлась — программу не запускают", async () => {
    const presence = createOwnerPresence({ program: program(SCRIPT, "0".repeat(64)), platform: "darwin" });
    expect(await presence.available()).toEqual({ available: false, reason: "no_program" });
    expect(await presence.confirm("да")).toBe("unavailable");
    expect(calls()).toEqual([]);
  });

  it("код 2 на проверке — нет ни пальца, ни пароля", async () => {
    expect(await createOwnerPresence({ program: program("#!/bin/sh\nexit 2\n"), platform: "darwin" }).available()).toEqual({ available: false, reason: "no_device" });
  });

  it("проверка доступности ждёт 5 секунд, а не срок ответа человека", async () => {
    const presence = createOwnerPresence({ program: program("#!/bin/sh\nexec sleep 20\n"), platform: "darwin" });
    const started = Date.now();
    expect(await presence.available()).toEqual({ available: false, reason: "failed" });
    const waited = Date.now() - started;
    expect([waited >= 5_000, waited < 12_000]).toEqual([true, true]);
  });

  it("молчание дольше срока и отмена вызывающим — сбой, не подтверждение", async () => {
    expect(await darwin({ timeoutMs: 100 }).confirm("повис")).toBe("failed");
    const cancel = new AbortController();
    const answer = darwin().confirm("повис", cancel.signal);
    setTimeout(() => cancel.abort(), 50);
    expect(await answer).toBe("failed");
  });
});
