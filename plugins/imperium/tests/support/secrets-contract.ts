// Общий контракт SecretsPort: запускается на фейке (tests/support/fake-secrets.ts) и на адаптере (src/adapters/bb/credential-store.ts).
import { describe, expect, it } from "vitest";
import type { SecretsPort } from "../../src/core/ports/index.ts";

export interface SecretsUnderTest {
  readonly port: SecretsPort;
  /** Имена, которые порт знает (остальные отвергаются). */
  readonly names: readonly string[];
}

export function secretsContract(name: string, create: () => SecretsUnderTest): void {
  describe(`контракт SecretsPort: ${name}`, () => {
    it("незаданный секрет — null; записанный читается; null снимает значение", async () => {
      const { port, names } = create();
      const n = names[0] as string;
      expect(await port.readSecret(n)).toEqual({ ok: true, value: null });
      expect(await port.writeSecret(n, "значение-1")).toEqual({ ok: true, value: undefined });
      expect(await port.readSecret(n)).toEqual({ ok: true, value: "значение-1" });
      expect(await port.writeSecret(n, null)).toEqual({ ok: true, value: undefined });
      expect(await port.readSecret(n)).toEqual({ ok: true, value: null });
    });

    it("неизвестное имя: чтение и запись — AdapterRejected invalid_request", async () => {
      const { port } = create();
      for (const result of [await port.readSecret("нет_такого"), await port.writeSecret("нет_такого", "x")]) {
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("AdapterRejected");
          expect(result.error.reason).toBe("invalid_request");
        }
      }
    });

    it("ключ узла: нет файла — null; записанный читается; пустой материал отвергается", async () => {
      const { port } = create();
      expect(await port.readNodeKey()).toEqual({ ok: true, value: null });
      expect(await port.writeNodeKey("-----KEY-----")).toEqual({ ok: true, value: undefined });
      expect(await port.readNodeKey()).toEqual({ ok: true, value: "-----KEY-----" });
      const empty = await port.writeNodeKey("");
      expect(empty.ok).toBe(false);
      if (!empty.ok) expect(empty.error.reason).toBe("invalid_request");
      expect(await port.readNodeKey()).toEqual({ ok: true, value: "-----KEY-----" });
    });
  });
}
