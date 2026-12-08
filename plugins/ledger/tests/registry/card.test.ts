// The organisation card — «Реквизиты для договора и оплаты» (the owner's request of 08.12.2026): optional fields of a
// business and a client record, the earlier bank fields read as the main account, warnings (never refusals) for an IBAN
// and a NIF-IVA, the sections in RU / EN / ES with empty fields left out, the internal regimes (IRPF, social security)
// only on the screen, and what is not filled. Synthetic values only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cardBanks, cardFooter, cardSections, cardTitle, cardWarnings, emptyCardFields, organizationCard } from "../../src/core/registry/card.ts";
import { registryRecord } from "../../src/core/registry/model.ts";

const business = {
  kind: "business" as const, id: "biz", name: "Juan Ejemplo Ficticio", taxId: "12345678Z", address: "Calle Falsa 1, 28001 Madrid",
  bankName: "Banco Ejemplo", iban: "ES9121000418450200051332", bic: "CAIXESBBXXX",
};
const card = {
  legalStatus: "Autónomo (persona física)", vatId: "ES12345678Z", roi: true,
  taxAddress: { street: "Calle Falsa 1, 3º B", postalCode: "28001", city: "Madrid", province: "Madrid", region: "Comunidad de Madrid", country: "ES" },
  startedOn: "2024-03-01", signatory: { name: "Juan Ejemplo", basis: "own" as const },
  activities: [{ system: "IAE" as const, code: "763", name: "Programadores y analistas de informática" },
    { system: "CNAE" as const, code: "6201", name: "Actividades de programación informática" }],
  regimes: { iva: "Régimen general", irpf: "Estimación directa simplificada", social: "RETA" },
  contacts: { phone: "+34 600 000 000", email: "juan@example.com" },
  banks: [{ bank: "Banco Ejemplo", bankAddress: "Plaza Ficticia 2, 28001 Madrid", holder: "Juan Ejemplo Ficticio", iban: "ES9121000418450200051332",
    bic: "CAIXESBBXXX", currency: "EUR", primary: true }],
};
const own = { ...business, card };

test("старые записи читаются без карточки; новая запись с карточкой проходит схему; лишнее поле — нет", () => {
  assert.equal(registryRecord.safeParse(business).success, true);
  assert.equal(registryRecord.safeParse(own).success, true);
  assert.equal(registryRecord.safeParse({ kind: "client", id: "cl", businessId: "biz", name: "Cliente", card: { vatId: "DE123456789",
    signatory: { name: "Erika Muster", basis: "position", position: "Geschäftsführerin", authority: "Handelsregister HRB 0000" } } }).success, true);
  assert.equal(organizationCard.safeParse({ ...card, unknown: 1 }).success, false);
});

test("прежние bankName/iban/bic — основной счёт, пока своих счетов в карточке нет", () => {
  assert.deepEqual(cardBanks(business), [{ bank: "Banco Ejemplo", iban: "ES9121000418450200051332", bic: "CAIXESBBXXX", primary: true }]);
  assert.deepEqual(cardBanks(own), card.banks);
  assert.deepEqual(cardBanks({ kind: "client", id: "cl", businessId: "biz", name: "Cliente" }), []);
});

test("IBAN и NIF-IVA — предупреждения, не запрет: длина страны, mod 97, формат", () => {
  assert.deepEqual(cardWarnings(own), []);
  assert.deepEqual(cardWarnings({ ...business, iban: "ES9121000418450200051333", card: { vatId: "ES1234" } }), [
    "Номер НДС ЕС ES1234 не похож на NIF-IVA: две буквы страны и 8–12 знаков (для Испании — ES и 9 знаков).",
    "IBAN счёта 1 не сходится по контрольной сумме (mod 97): проверьте цифры.",
  ]);
  assert.deepEqual(cardWarnings({ ...business, iban: "ES91210004184502000513" }), ["IBAN счёта 1: для ES нужно 24 знака, введено 22."]);
  assert.deepEqual(cardWarnings({ ...business, iban: "XX12 3456 7890 1234" }), ["IBAN счёта 1: неизвестный код страны XX."]);
});

test("выгрузка RU: заголовок, разделы как в образце владельца, без IRPF и соцстраха", () => {
  assert.equal(cardTitle("ru"), "Реквизиты для договора и оплаты");
  assert.equal(cardFooter("ru", "2026-12-08"), "Сведения актуальны на 08.12.2026.");
  const ru = cardSections(own, "ru");
  assert.deepEqual(ru.map(section => section.title), ["Общие сведения", "Адреса", "Деятельность", "Банковские реквизиты для оплаты", "Контакты"]);
  assert.deepEqual(ru[0].rows, [["Название", "Juan Ejemplo Ficticio"], ["Правовой статус", "Autónomo (persona física)"], ["Налоговый номер (NIF)", "12345678Z"],
    ["Номер плательщика НДС в ЕС (NIF-IVA, VIES)", "ES12345678Z"], ["Реестр внутрисоюзных операторов (ROI)", "Зарегистрирован"],
    ["Дата начала деятельности", "01.03.2024"], ["Договор подписывает", "Juan Ejemplo, от своего имени"]]);
  assert.deepEqual(ru[1].rows, [["Налоговый адрес (domicilio fiscal)", "Calle Falsa 1, 3º B, 28001 Madrid, Comunidad de Madrid, ES"],
    ["Адрес для уведомлений и счетов", "Совпадает с налоговым"], ["Место ведения деятельности", "Совпадает с налоговым"]]);
  assert.deepEqual(ru[2].rows, [["Вид деятельности (IAE)", "763 — Programadores y analistas de informática"],
    ["Код CNAE", "6201 — Actividades de programación informática"], ["НДС (IVA)", "Régimen general"]]);
  assert.deepEqual(ru[3].rows, [["Получатель", "Juan Ejemplo Ficticio"], ["Банк", "Banco Ejemplo"], ["Адрес банка", "Plaza Ficticia 2, 28001 Madrid"],
    ["IBAN", "ES91 2100 0418 4502 0005 1332"], ["BIC / SWIFT", "CAIXESBBXXX"], ["Валюта счёта", "EUR"]]);
  assert.deepEqual(ru[4].rows, [["Телефон", "+34 600 000 000"], ["Электронная почта", "juan@example.com"]]);
  assert.equal(JSON.stringify(ru).includes("Estimación directa") || JSON.stringify(ru).includes("RETA"), false);
  // On the screen the internal regimes are there, said to stay in Ledger.
  const screen = cardSections(own, "ru", { internal: true });
  assert.deepEqual(screen.at(-1), { title: "Только в программе (не выгружается)", rows: [["Метод IRPF", "Estimación directa simplificada"], ["Соцстрах", "RETA"]] });
});

test("выгрузка EN и ES: подписи переведены, значения как введены; подписант юрлица — должность и основание", () => {
  assert.equal(cardTitle("en"), "Details for contracts and payment");
  assert.equal(cardTitle("es"), "Datos para contratos y pagos");
  assert.equal(cardFooter("en", "2026-12-08"), "Details valid as of 8 December 2026.");
  assert.equal(cardFooter("es", "2026-12-08"), "Datos vigentes a 08/12/2026.");
  const en = cardSections(own, "en");
  assert.deepEqual(en.map(section => section.title), ["General", "Addresses", "Activity", "Bank details for payment", "Contact"]);
  assert.deepEqual(en[0].rows.slice(4), [["Register of intra-Community operators (ROI)", "Registered"], ["Business start date", "01.03.2024"],
    ["Contracts are signed by", "Juan Ejemplo, in their own name"]]);
  const es = cardSections({ kind: "client", id: "cl", businessId: "biz", name: "Cliente", legalName: "Cliente Ejemplo SL", taxId: "B12345678",
    card: { signatory: { name: "Ana Ejemplo", basis: "position", position: "Administradora única", authority: "escritura de 01.01.2020" } } }, "es");
  assert.deepEqual(es, [{ title: "Datos generales", rows: [["Nombre", "Cliente Ejemplo SL"], ["NIF", "B12345678"],
    ["Firma los contratos", "Ana Ejemplo, Administradora única, en virtud de escritura de 01.01.2020"]] }]);
});

test("несколько счетов: основной первым, у второго — номер в заголовке", () => {
  const second = { bank: "Banco Dos", iban: "DE89370400440532013000", currency: "EUR", primary: false };
  const sections = cardSections({ ...business, card: { banks: [second, card.banks[0]] } }, "ru");
  assert.deepEqual(sections.filter(section => section.title.startsWith("Банковские")).map(section => [section.title, section.rows[0]]),
    [["Банковские реквизиты для оплаты", ["Получатель", "Juan Ejemplo Ficticio"]], ["Банковские реквизиты для оплаты · счёт 2", ["Получатель", "Juan Ejemplo Ficticio"]]]);
});

test("при правке перечислено, что не заполнено", () => {
  assert.deepEqual(emptyCardFields(own), ["Сайт"]);
  assert.deepEqual(emptyCardFields({ kind: "client", id: "cl", businessId: "biz", name: "Cliente" }), ["Юридическое название", "Правовой статус",
    "Налоговый номер (NIF)", "Номер НДС ЕС", "Налоговый адрес", "Дата начала деятельности", "Подписант", "Коды деятельности", "Режим IVA",
    "Телефон", "Электронная почта", "Сайт", "Банковские счета"]);
});

test("предприниматель ссылается на «Банковские счета»: реквизиты — из счёта, в карточке только ссылки (проверка 1, находка 4)", () => {
  const linked = { ...business, card: { accounts: [{ id: "acct-1", primary: true }] } };
  const owned = [{ bank: "BBVA", holder: "Synthetic Holder", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX", currency: "EUR", primary: true }];
  // The account's requisites as the server resolved them; the earlier bank fields of the record are not read then.
  assert.deepEqual(cardBanks(linked, owned), owned);
  assert.deepEqual(cardSections(linked, "es", { owned }).find(section => section.title === "Datos bancarios para el pago")!.rows,
    [["Titular", "Synthetic Holder"], ["Entidad", "BBVA"], ["IBAN", "ES79 2100 0813 6101 2345 6789"], ["BIC / SWIFT", "BBVAESMMXXX"], ["Divisa de la cuenta", "EUR"]]);
  // Linked accounts not resolved (none given): nothing printed of the earlier fields either.
  assert.deepEqual(cardBanks(linked), []);
  assert.equal(emptyCardFields(linked, owned).includes("Банковские счета"), false);
  // A business card keeps no bank details of its own.
  assert.equal(organizationCard.safeParse({ accounts: [{ id: "acct-1", primary: true }] }).success, true);
});
