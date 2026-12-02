import { createElement as h, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MonthClose, OutgoingInvoices, TaxArchive } from "../../src/ui/billing-archive/index.ts";

import { ImportedInvoicesPanel } from "../../src/adapters/bb/finance-screens/billing.ts";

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
  return h("main", null,
    h("button", { onClick: () => setVerified(true) }, "Проверенный курс"),
    h("button", { onClick: async () => {
      await window.revokeArchive();
      window.archiveSession = null;
      window.dispatchEvent(new Event("archive-session"));
      setAccess("denied");
    } }, "Отозвать доступ"),
    h(ImportedInvoicesPanel, { client: archiveClient.current }),
    h("button", { onClick: () => setFailOpen(true) }, "Запретить открытие"),
    h(MonthClose, {
      access, projectName: id => id === "A" ? "Проект A" : id,
      data: ready(verified
        ? { kind: "preview", selection, latest: saved, preview: { calculation, savedVersion: 1, changed: true, digest: "b".repeat(64) } }
        : { kind: "unverified-rate", message: "Требуется подтверждение курса." }),
      onClose: async input => {
        await window.record("close", input);
        return { ...saved, version: 2, calculation };
      },
    }),
    h(OutgoingInvoices, {
      access, data: ready({ versions: [{ close: saved, documents: ready(documents) }] }),
      onOpenDraft: input => window.record("draft", input),
      onOpenOriginal: input => {
        if (failOpen) return Promise.reject({ code: "forbidden" });
        return window.record("file", input);
      },
    }),
    h(TaxArchive, {
      access, data: ready({ period, records: archive }), newRecordId: () => `new-record-${++idSequence.current}`,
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
