// @vitest-environment jsdom
// T1505-2: app.tsx отдаёт отправителю названия из общего состояния доски — по ним окно фразы называет объекты.
import { describe, expect, it, vi } from "vitest";
import setup from "../../app.tsx";

const seen = vi.hoisted(() => ({ nameOf: [] as unknown[], shared: [] as { nameOf: unknown }[] }));

vi.mock("../../src/ui/rpc/commands.ts", async (original) => {
  const real = await original<typeof import("../../src/ui/rpc/commands.ts")>();
  return {
    panelCommands: (...args: Parameters<typeof real.panelCommands>) => {
      seen.nameOf.push(args[2]);
      return real.panelCommands(...args);
    },
  };
});
vi.mock("../../src/ui/rpc/board-port.ts", async (original) => {
  const real = await original<typeof import("../../src/ui/rpc/board-port.ts")>();
  return {
    ...real,
    createBoardShared: () => {
      const shared = real.createBoardShared();
      seen.shared.push(shared);
      return shared;
    },
  };
});

describe("названия для окна фразы в приложении", () => {
  it("отправитель команд читает их из того же состояния, что пишут порты", () => {
    (setup as unknown as { setup: (a: unknown) => void }).setup({ slots: { navPanel: () => undefined } });
    // Два отправителя: панели и окна чата (T1554), — названия у обоих из того же состояния.
    expect(seen.nameOf).toHaveLength(2);
    for (const nameOf of seen.nameOf) expect(nameOf).toBe(seen.shared[0]!.nameOf);
  });
});
