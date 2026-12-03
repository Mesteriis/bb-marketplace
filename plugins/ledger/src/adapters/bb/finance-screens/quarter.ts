import { createElement as h } from "react";
import { quarterRpcSchemas as schemas, quarterRequest, quarterScope, type QuarterRequest } from "../../../core/export/model.ts";
import { QuarterExport, type QuarterExportProps } from "../../../ui/quarter-export/index.tsx";
import { FinanceBoundary, downloadFinanceFile, useFinanceData } from "./resource.ts";
import { type FinanceClient, type FinanceRpc, requireSelection } from "./rpc.ts";

export function QuarterExportPanel({ client, request, openArchive }: { client: FinanceClient; request: QuarterRequest; openArchive?: () => void }) {
  if (!quarterScope.safeParse(request).success) return h("p", { role: "alert" }, "Проверьте параметры квартала.");
  return h(FinanceBoundary, {
    client, scope: "archive", selection: JSON.stringify(quarterScope.parse(request)),
    render: rpc => h(QuarterData, { rpc, request, openArchive }),
  });
}

function QuarterData({ rpc, request, openArchive }: { rpc: FinanceRpc; request: QuarterRequest; openArchive?: () => void }) {
  const scope = quarterScope.parse(request);
  function sameScope(value: unknown) {
    return JSON.stringify(quarterScope.parse(value)) === JSON.stringify(scope);
  }

  const { data, refresh } = useFinanceData(async () => {
    const [readiness, versions] = await Promise.all([
      rpc("export.quarterReadiness", scope, schemas["export.quarterReadiness"].output).catch((error: unknown) => {
        rpc.assertCurrent();
        return error instanceof Error ? error.message : "Готовность квартала недоступна.";
      }),
      rpc("export.listQuarters", scope, schemas["export.listQuarters"].output),
    ]);
    requireSelection(versions.every(sameScope));
    if (typeof readiness === "string") return { entries: [], versions, warnings: [readiness] };
    requireSelection(readiness.ready === (readiness.invoices.length > 0 && readiness.invoices.every(row => row.status === "issued")));
    const entries: Extract<QuarterExportProps["data"], { status: "ready" }>["value"]["entries"] =
      readiness.invoices.map(invoice => invoice.status === "issued"
        ? { id: invoice.id, kind: "invoice", title: `Счёт № ${invoice.number}`, detail: invoice.issuedOn,
          status: { tone: "ready", label: "Выставлен" } }
        : { id: invoice.id, kind: "invoice", title: `Счёт за ${invoice.month}`,
          status: { tone: "pending", label: "Ожидается" } });
    return { entries, versions, warnings: [] };
  });
  const archived = useFinanceData(async () => openArchive
    ? rpc("export.listArchivedQuarters", {}, schemas["export.listArchivedQuarters"].output) : []);
  return h(QuarterExport, {
    openArchive,
    archiveError: archived.data.status === "error" ? archived.data.message : undefined,
    archivedIds: archived.data.status === "ready" ? archived.data.value.map(row => row.id) : undefined,
    onArchive: openArchive && (async id => {
      requireSelection(data.status === "ready" && data.value.versions.some(version => version.id === id));
      const saved = await rpc("export.archiveQuarter", { id }, schemas["export.archiveQuarter"].output);
      requireSelection(saved.id === id && sameScope(saved));
      await archived.refresh();
    }),
    access: "allowed", data, request,
    async onIssue(input) {
      requireSelection(JSON.stringify(quarterRequest.parse(input)) === JSON.stringify(quarterRequest.parse(request)));
      try {
        const version = await rpc("export.issueQuarter", input, schemas["export.issueQuarter"].output);
        requireSelection(version.id === input.id && sameScope(version));
        return version;
      } finally {
        await refresh();
      }
    },
    async onDownload(input) {
      requireSelection(data.status === "ready" && data.value.versions.some(version => version.id === input.id));
      const saved = await rpc("export.readQuarter", input, schemas["export.readQuarter"].output);
      requireSelection(saved !== null && saved.metadata.id === input.id && sameScope(saved.metadata));
      rpc.assertCurrent();
      downloadFinanceFile(`gestoria-${scope.year}-Q${scope.quarter}-v${saved.metadata.version}.${input.format}`, saved.contentBase64,
        input.format === "zip" ? "application/zip" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    },
  });
}
