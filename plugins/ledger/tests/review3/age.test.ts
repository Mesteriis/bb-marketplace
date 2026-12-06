// Review 3, finding 1 (D1): an obligation older than the old horizon does not vanish — unpaid and «требует сверки» stay
// until paid or decided by the owner (here: 303 of 2026 seen on 25.10.2027 and on 15.03.2028).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };

test("D1: 303 по 210 € за кварталы 2026; оплачены 20.04 — 210 €, 20.07 — 205 €; 25.10.2027 и 15.03.2028 — II «требует сверки», III и IV не внесены, видны с пометкой", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-31T10:00:00Z") });
  const host = await setup(t);
  let token = await host.unlock();
  const call = <T>(method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<T>;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = host.bb.storage.database();
  for (const [number, month] of [[1, "2026-03"], [2, "2026-06"], [3, "2026-09"], [4, "2026-11"]] as const) {
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', '100000', x'00', 'h', x'00', 'p')").run(number, month);
  }
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: sepa });
  const content = "id,date,amount,currency,description\nt1,2026-04-20,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\nt2,2026-07-20,-205.00,EUR,Pago de impuestos · Nrc. 0000BBBB2222\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  for (const [at, month] of [["2027-10-25T10:00:00Z", "2027-10"], ["2028-03-15T10:00:00Z", "2028-03"]] as const) {
    t.mock.timers.setTime(new Date(at).getTime());
    token = await host.unlock();
    const view = await call<BudgetMonthView>("budget.month", { month });
    const rows = view.ES.mandatory.rows.filter(row => row.key.startsWith("303:2026") || /^303:2027-0[12]/u.test(row.key));
    assert.deepEqual(rows.map(row => [row.key, row.minor, row.status]), [
      ["303:2026-07-20", "21000", "review"], ["303:2026-10-20", "21000", "overdue"], ["303:2027-02-01", "21000", "overdue"]], at);
    assert.match(rows[1].note ?? "", /больше года назад/u, at);
  }
});
