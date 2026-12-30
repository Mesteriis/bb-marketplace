import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import setup from "../../app.tsx";

type Call = { slot: string; reg: Record<string, unknown> };
function register(): Call[] {
  const calls: Call[] = [];
  const handler: ProxyHandler<object> = { get: (_t, slot: string) => (reg: Record<string, unknown>) => { calls.push({ slot, reg }); } };
  const app = { slots: new Proxy({}, handler) };
  (setup as unknown as { setup: (a: unknown) => void }).setup(app);
  return calls;
}

describe("(5) вкладка «Империум»", () => {
  it("bb.name — «Империум», navPanel зарегистрирован один, под тем же именем", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { bb: { name: string } };
    expect(pkg.bb.name).toBe("Империум");
    const calls = register();
    const nav = calls.filter((c) => c.slot === "navPanel");
    expect(nav).toHaveLength(1);
    expect(nav[0]!.reg).toMatchObject({ id: "imperium", title: "Империум", path: "imperium" });
  });
  it("P4-06: кроме navPanel регистрируются только три правые вкладки BB этой панели", () => {
    const rest = register().filter((c) => c.slot !== "navPanel");
    expect(rest.map((c) => [c.slot, c.reg["id"], c.reg["title"]])).toEqual([
      ["experimental_tab", "imperium-task", "Задача"],
      ["experimental_tab", "imperium-attention", "Требуют решения"],
      ["experimental_tab", "imperium-events", "События"],
    ]);
  });
});
