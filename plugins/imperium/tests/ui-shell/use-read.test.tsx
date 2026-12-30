// @vitest-environment jsdom
// D1096: общий хук чтения (`ui/state/use-read.ts`) — когда читает заново и чей ответ показывает.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useRead } from "../../src/ui/state/use-read.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Call {
  readonly of: string;
  readonly resolve: (value: string) => void;
  readonly reject: (error: Error) => void;
}

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

function setup() {
  const calls: Call[] = [];
  const host = document.createElement("div");
  root = createRoot(host);
  let renders = 0;
  /** `of` null — источника ещё нет. */
  function Probe({ of, at, scope }: { readonly of: string | null; readonly at: string; readonly scope: string }) {
    renders += 1;
    const read = of === null ? undefined : () => new Promise<string>((resolve, reject) => calls.push({ of, resolve, reject }));
    const { data, failed } = useRead(read, at, scope);
    return <p>{`${data ?? "—"}${failed ? " не прочитано" : ""}`}</p>;
  }
  const show = async (of: string | null, at = "k", scope = "") => {
    await act(async () => root!.render(<Probe of={of} at={at} scope={scope} />));
  };
  const answer = (index: number, value: string) => act(async () => calls[index]!.resolve(value));
  const fail = (index: number) => act(async () => calls[index]!.reject(new Error("offline")));
  return { calls, show, answer, fail, text: () => host.textContent, renders: () => renders };
}

describe("useRead", () => {
  it("источник появился при том же ключе — читает", async () => {
    const t = setup();
    await t.show(null);
    expect(t.calls).toHaveLength(0);
    await t.show("a");
    expect(t.calls).toHaveLength(1);
    await t.answer(0, "данные");
    expect(t.text()).toBe("данные");
  });

  it("другой scope при том же ключе — читает заново; чужие данные не показаны", async () => {
    const t = setup();
    await t.show("t1", "k", "t1");
    await t.answer(0, "первая");
    await t.show("t2", "k", "t2");
    expect([t.calls.map((call) => call.of), t.text()]).toStrictEqual([["t1", "t2"], "—"]);
    await t.answer(1, "вторая");
    expect(t.text()).toBe("вторая");
  });

  it("тот же ключ и scope — без лишних чтений и без цикла", async () => {
    const t = setup();
    await t.show("a");
    await t.answer(0, "данные");
    for (let i = 0; i < 3; i += 1) await t.show("a");
    expect(t.calls).toHaveLength(1);
    expect(t.renders()).toBeLessThan(10);
  });

  it("опоздавший ответ прежнего чтения отброшен — и значение, и отказ", async () => {
    const t = setup();
    await t.show("a", "1");
    await t.show("a", "2");
    await t.show("a", "3");
    await t.answer(2, "свежие");
    await t.answer(0, "старые");
    await t.fail(1);
    expect(t.text()).toBe("свежие");
  });

  it("источника не стало — ничего не показано и опоздавший ответ не возвращается", async () => {
    const t = setup();
    await t.show("a");
    await t.show(null);
    await t.answer(0, "старые");
    expect(t.text()).toBe("—");
  });

  it("неудачное обновление оставляет прочитанное того же scope", async () => {
    const t = setup();
    await t.show("a", "1", "t1");
    await t.answer(0, "данные");
    await t.show("a", "2", "t1");
    await t.fail(1);
    expect(t.text()).toBe("данные не прочитано");
    await t.show("b", "3", "t2");
    await t.fail(2);
    expect(t.text()).toBe("— не прочитано");
  });
});
