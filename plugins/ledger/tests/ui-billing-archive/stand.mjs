import "../../src/ui/theme/theme.css";
import { createElement as h, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { InvoiceYear, MonthClose, TaxArchive } from "../../src/ui/billing-archive/index.ts";

import { InvoiceYearPanel } from "../../src/adapters/bb/finance-screens/invoice-year.ts";

const ready = value => ({ status: "ready", value });
const selection = { contractId: "itq", month: "2026-11", compensations: [] };
const key = { contractId: "itq", month: "2026-11", version: 1 };
const sha256 = "a".repeat(64);
const calculation = {
  kind: "calculated", month: key.month,
  contract: { contractId: key.contractId, versionId: "terms", source: "Договор", eurSurcharge: "2", surchargeSource: "Соглашение", issuanceChannel: "accounting" },
  fx: { status: "official", date: "2026-11-30", source: "ЦБ РФ", calendarSource: "Рабочий календарь", baseCurrency: "RUB",
    rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 10, value: "980.123456789012345" }, USD: { nominal: 1, value: "90" } } },
  effectiveEurRate: { numerator: "1000123456789012345", denominator: "10000000000000000" },
  lines: [
    { projectId: "A", rubMinor: "295000", rates: ["290000", "300000"].map((minor, index) => ({
      seconds: 1800, rate: { kind: "rate", id: `rate-${index}`, projectId: "A", contractId: "itq", minor,
        currency: "RUB", unit: "hour", source: "Реестр", startsOn: null, endsBefore: null },
    })), worklogs: [] },
  ],
  compensations: [], servicesRubMinor: "610000", servicesEurMinor: "6099", compensationEurMinor: "0", totalEurMinor: "6099",
};
const saved = { ...key, digest: sha256, closedBy: "owner", closedAt: "2026-11-30T12:00:00Z", confirmationId: null,
  calculation: { ...calculation, totalEurMinor: "6000" } };
const direct = {
  kind: "calculated_direct", month: key.month, contractId: key.contractId, versionId: "terms", currency: "JPY",
  lines: [{ projectId: "A", minor: "12639", rates: [{
    seconds: 10000, rate: { ...calculation.lines[0].rates[0].rate, currency: "JPY", minor: "4550" },
  }], worklogs: [] }],
  compensations: [], servicesMinor: "12639", compensationMinor: "0", totalMinor: "12639",
};
const documents = [["issued", 1], ["signed", 3]].map(([kind, revision]) => ({
  ...key, kind, revision, sha256, number: "1", name: `${kind}.pdf`, bytes: 42, issuedOn: "2026-11-30",
  channel: "accounting", reference: "test", recordedBy: "owner", recordedAt: "2026-11-30T12:00:00Z",
}));

const period = { kind: "period", id: "period", taxpayerId: "test", code: "4T", year: 2026 };
const declaration = { kind: "declaration", id: "declaration", periodId: period.id, model: "303", formVersion: "2026.1",
  filingYear: 2027, filingDueOn: "2027-01-30", directDebitDueOn: null, deadlineSource: "Calendario" , documentId: "receipt" };
const records = [
  declaration,
  { kind: "document", id: "receipt", periodId: period.id, name: "test.pdf", contentType: "application/pdf", issuedOn: null, bytes: 42, sha256 },
  ...[1, 2].map(version => ({ kind: "package", id: `export-${version}`, declarationId: declaration.id, periodId: period.id,
    version, name: `package-${version}.zip`, exportedAt: "2026-11-30T11:00:00Z", contentType: "application/zip", bytes: 42, sha256 })),
];

function Stand() {
  const idSequence = useRef(0);
  const archiveClient = useRef({
    getSession: () => window.archiveSession,
    subscribe(listener) {
      window.addEventListener("archive-session", listener);
      return () => window.removeEventListener("archive-session", listener);
    },
    call: (method, input) => window.archiveRpc(method, input),
  });
  const [verified, setVerified] = useState(false);
  const [access, setAccess] = useState("allowed");
  const [archive, setArchive] = useState(records);
  const [failOpen, setFailOpen] = useState(false);
  const [sameCurrency, setSameCurrency] = useState(false);
  const [archiveYear, setArchiveYear] = useState(2026);
  const [timeDone, setTimeDone] = useState(false);
  const previewCalculation = sameCurrency ? direct : calculation;
  const closed = sameCurrency ? { ...saved, calculation: direct } : saved;
  return h("main", { className: "ledger-theme" },
    h("button", { onClick: () => setSameCurrency(current => !current) }, "Сменить вид расчёта"),
    h("button", { onClick: () => setVerified(true) }, "Проверенный курс"),
    h("button", { onClick: () => setTimeDone(true) }, "Собрать время"),
    h("button", { onClick: async () => {
      await window.revokeArchive();
      window.archiveSession = null;
      window.dispatchEvent(new Event("archive-session"));
      setAccess("denied");
    } }, "Отозвать доступ"),
    h("section", { "aria-label": "Архив стенда" }, h(InvoiceYearPanel, { client: archiveClient.current, showImported: true,
      year: archiveYear, onYear: setArchiveYear, issuedArchive: "ledger", payable: [] })),
    h("button", { onClick: () => setFailOpen(true) }, "Запретить открытие"),
    h(MonthClose, {
      access, checks: ready([
        { id: "time", title: "Отправить время", detail: "", completed: timeDone },
        { id: "meetings", title: "Учесть встречу", detail: "Все встречи месяца разобраны", completed: true },
      ]),
      rateForm: h("p", null, "Форма ручного курса стенда"), projectName: id => id === "A" ? "Проект A Золотая запись долгосрочного сопровождения" : id,
      data: ready(verified
        ? { kind: "preview", selection, latest: closed, preview: { calculation: previewCalculation, savedVersion: 1, changed: true, digest: (sameCurrency ? "c" : "b").repeat(64) } }
        : { kind: "unverified-rate", lastWorkingDay: null }),
      onClose: async input => {
        await window.record("close", input);
        return { ...closed, version: 2, calculation: previewCalculation };
      },
    }),
    h("section", { "aria-label": "Исходящие счета стенда" }, h(InvoiceYear, {
      access, year: 2026, onYear: () => {}, onOpenImported: input => window.record("imported", input),
      data: ready({ outgoing: [{ close: closed, documents: ready(sameCurrency ? [] : documents) }], imported: [],
        balances: new Map(), issuedArchive: "ledger" }),
      onAttach: input => window.record("attach", input),
      onOpenDraft: input => window.record("draft", input),
      onOpenOriginal: input => {
        if (failOpen) return Promise.reject({ code: "forbidden" });
        return window.record("file", input);
      },
    })),
    h(TaxArchive, {
      access, data: ready({ period, records: archive }), newRecordId: () => `new-record-${++idSequence.current}`,
      // K3d-6b: a declaration that closes a period — the preview, then the load with its token.
      onPreviewDeclaration: async input => {
        await window.record("preview", input);
        return { title: `Загрузить декларацию Modelo ${input.model} за 4T 2026`, fixed: ["Вычеты IRPF: строк 2 — 150,00 €", "Доход квартала (IRPF): строк 1 — 3 000,00 €"],
          superseded: "IV квартал 2026 закрыт без подачи 05.01.2027: подача 130 снимает эту часть закрытия. Состав тот же.",
          findings: ["Расчёт не закрыт: договор «Договор», декабрь 2026; счёт за этот месяц выйдет в открытом периоде."], token: "t".repeat(64) };
      },
      onArchiveDeclaration: async (input, confirmation) => {
        await window.record("load", { id: input.id, confirmation });
        setArchive(previous => [...previous, input]);
        return input;
      },
      onArchive: async input => {
        await window.record("archive", input);
        let savedRecord = input;
        if (input.kind === "document") {
          const { contentBase64, ...meta } = input;
          savedRecord = { ...meta, sha256, bytes: 3 };
        }
        setArchive(previous => [...previous, savedRecord]);
        return savedRecord;
      },
      onOpenFile: id => window.record("archive-file", id),
    }),
  );
}

createRoot(document.querySelector("#root")).render(h(Stand));
