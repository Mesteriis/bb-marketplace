// The organisation card after review 2: the links of a business's card to «Банковские счета» are checked on the server —
// at the write (`registry.update`, `registry.add`) and at the export —, whatever the screen offers. Only an open SEPA
// account for business, of this business (or of none named); exactly one main; a business keeps no accounts of its own
// in the card, a client links none of the owner's. An account closed or gone after the link: the export refuses and says
// why, never printing it. Refusals name the link's place, never an IBAN, a number or an address. Synthetic values only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

const sepa = (iban: string) => ({ scheme: "sepa", iban, bic: "BBVAESMMXXX", bankAddress: "Plaza Sintética 2, València" });
const account = (extra: object) => ({ bank: "Banco Sintético", holder: "Synthetic Holder", country: "ES", kind: "current", currencies: ["EUR"], ...extra });
const values = ["ES9121000418450200051332", "ES7921000813610123456789", "ES0700120345030000067890", "ES1000492352082414205416", "Plaza Sintética"];

async function stand(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const db = s.bb.storage.database() as unknown as ImportDatabase;
  const main = String(db.prepare("SELECT id FROM ledger_owner_accounts").get()!.id);
  await s.call("registry.add", { kind: "business", id: "biz2", name: "Otro Autónomo Sintético" });
  const personal = (await s.call("accounts.create", account({ purpose: "personal", requisites: sepa("ES9121000418450200051332") }))).id as string;
  const foreign = (await s.call("accounts.create", account({ purpose: "business", businessId: "biz2", requisites: sepa("ES0700120345030000067890") }))).id as string;
  const spare = (await s.call("accounts.create", account({ purpose: "business", businessId: "biz", requisites: sepa("ES1000492352082414205416") }))).id as string;
  const business = (await s.call("registry.list", { kind: "business" })).items.find((row: any) => row.id === "biz");
  const write = (card: object) => s.call("registry.update", { record: { ...business, card }, expected: business });
  const refused = async (promise: Promise<unknown>, message: string) => {
    const error = await promise.then(() => null, (caught: Error) => caught);
    assert.ok(error, `не отказано: ${message}`);
    assert.equal(error.message, message);
    for (const value of values) assert.equal(error.message.includes(value), false, value);
  };
  const exported = (format = "pdf") => s.call("registry.cardExport", { kind: "business", id: "biz", language: "es", format });
  return { ...s, db, main, personal, foreign, spare, business, write, refused, exported };
}

test("проверка 2, п. 1–2: при записи — только открытый SEPA-счёт для бизнеса этого предпринимателя; иначе отказ без реквизитов", { timeout: 120_000 }, async t => {
  const s = await stand(t);
  const link = (id: string) => ({ accounts: [{ id, primary: true }] });
  await s.refused(s.write(link(s.personal)), "Счёт 1 карточки — не счёт для бизнеса: к карточке предпринимателя привязываются только его счета для бизнеса.");
  await s.refused(s.write(link(s.foreign)), "Счёт 1 карточки принадлежит другому предпринимателю.");
  await s.refused(s.write(link("acct-deadbeef")), "Счёт 1 карточки не найден в «Банковских счетах».");
  await s.call("accounts.close", { id: s.spare, closedOn: "2026-12-01" });
  await s.refused(s.write({ accounts: [{ id: s.main, primary: true }, { id: s.spare, primary: false }] }),
    "Счёт 2 карточки закрыт 01.12.2026: привяжите открытый счёт.");
  // registry.add checks the same.
  await s.refused(s.call("registry.add", { kind: "business", id: "biz3", name: "Tercero Sintético", card: link(s.personal) }),
    "Счёт 1 карточки — не счёт для бизнеса: к карточке предпринимателя привязываются только его счета для бизнеса.");
  // Nothing of the refused writes stayed.
  const body = String(s.db.prepare("SELECT body FROM ledger_registry_records WHERE kind='business' AND id='biz'").get()!.body);
  assert.equal(body.includes("accounts"), false);
  // The right link is taken.
  assert.deepEqual((await s.write(link(s.main))).card, link(s.main));
});

test("проверка 2, п. 1–2: счёт закрыт или пропал после привязки — выгрузка отказывает и говорит почему, реквизиты не печатает", { timeout: 120_000 }, async t => {
  const s = await stand(t);
  await s.write({ accounts: [{ id: s.main, primary: true }, { id: s.spare, primary: false }] });
  assert.ok((await s.exported()).contentBase64);
  await s.call("accounts.close", { id: s.spare, closedOn: "2026-12-15" });
  for (const format of ["pdf", "docx"]) {
    await s.refused(s.exported(format), "Счёт 2 карточки закрыт 15.12.2026: в выгрузку его реквизиты не попадут. Уберите его из карточки или привяжите открытый счёт.");
  }
  // Gone from «Банковские счета» (a copy restored without it).
  s.db.prepare("DELETE FROM ledger_owner_accounts WHERE id=?").run(s.spare);
  await s.refused(s.exported(), "Счёт 2 карточки больше нет в «Банковских счетах»: выгрузка без него была бы неполной. Уберите его из карточки или привяжите другой счёт.");
  // An unrelated edit of the business is not blocked by a link that stopped fitting after it was made.
  const current = (await s.call("registry.list", { kind: "business" })).items.find((row: any) => row.id === "biz");
  assert.equal((await s.call("registry.update", { record: { ...current, name: "Синтетический предприниматель 2" }, expected: current })).name,
    "Синтетический предприниматель 2");
});

test("проверка 2, п. 3–4: у предпринимателя свои счета в карточке, два основных или ни одного, повтор ссылки, ссылки у клиента — отказ", { timeout: 120_000 }, async t => {
  const s = await stand(t);
  await s.refused(s.write({ banks: [{ bank: "Banco Sintético", iban: "ES0700120345030000067890", primary: true }] }),
    "Счета предпринимателя ведутся в «Банковских счетах»: в карточке — только ссылки на них, свои банковские реквизиты не принимаются.");
  await s.refused(s.write({ accounts: [{ id: s.main, primary: true }, { id: s.spare, primary: true }] }), "Основным должен быть ровно один счёт карточки, отмечено 2.");
  await s.refused(s.write({ accounts: [{ id: s.main, primary: false }, { id: s.spare, primary: false }] }), "Основным должен быть ровно один счёт карточки, отмечено 0.");
  await s.refused(s.write({ accounts: [{ id: s.main, primary: true }, { id: s.main, primary: false }] }), "Счёт 2 карточки уже привязан выше.");
  const client = (await s.call("registry.list", { kind: "client" })).items[0];
  await s.refused(s.call("registry.update", { record: { ...client, card: { accounts: [{ id: s.main, primary: true }] } }, expected: client }),
    "У клиента нет ссылок на счета владельца: счета клиента вносятся в его карточку.");
  // The earlier bank fields of the record still read while there are no links.
  await s.call("registry.update", { record: { ...s.business, bankName: "Banco Sintético", iban: "ES1000492352082414205416" }, expected: s.business });
  assert.ok((await s.exported()).contentBase64);
});
