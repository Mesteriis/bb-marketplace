// A MacTower invoice of November imported after 303 IV 2026 was filed and recorded (review 5 of the K1 audit, 3): the
// stand shared by the test and the «было/стало» capture. Synthetic data.
import { setup } from "../server/fixture.ts";

export async function omittedSale(t: Parameters<typeof setup>[0], client: "ES" | "DE", now = "2027-01-25T10:00:00Z") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  const db = host.bb.storage.database() as unknown as { prepare(sql: string): { run(...values: unknown[]): unknown } };
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", client === "ES"
    ? { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" }
    : { kind: "client", id: "cl", businessId: "biz", name: "Kunde Synthese GmbH", country: "DE", taxKind: "eu_business", taxId: "DE999999999" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const sale = (number: number, period: string, minor: string) =>
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')").run(number, period, minor);
  sale(1, "2026-11", "100000");
  const models = client === "ES" ? ["303"] as const : ["303", "349"] as const;
  for (const model of models) {
    const filing = { model, year: 2026, quarter: 4, filedOn: "2027-01-20" };
    const preview = await call("spainTax.previewFiling", filing);
    await call("spainTax.recordFiling", { ...filing, choices: {}, confirmation: preview.token });
  }
  sale(2, "2026-11", "25000");
  return { call, sale, db: host.bb.storage.database() as unknown as { prepare(sql: string): { all(): unknown[]; run(...values: unknown[]): unknown } } };
}

export const boxesOf = (view: any, codes: string[]) => Object.fromEntries(codes.map(code => [code, view.boxes.find((row: any) => row.box === code)?.minor ?? null]));
