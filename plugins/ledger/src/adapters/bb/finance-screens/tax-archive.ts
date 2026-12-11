import { createElement as h } from "react";
import { z } from "zod";
import { archiveKind, archiveRecord, contentBase64, declarationPreview, submissionPayload, type ArchiveRecord } from "../../../core/tax-archive/model.ts";
import { TaxArchive, type TaxArchiveProps } from "../../../ui/billing-archive/index.ts";
import { FinanceBoundary, downloadFinanceBlob, downloadFinanceFile, useFinanceData } from "./resource.ts";
import { requireSelection, type FinanceClient, type FinanceRpc } from "./rpc.ts";

const archivePage = z.strictObject({ items: z.array(archiveRecord), next: z.int().positive().nullable() });
const fileResult = z.strictObject({ contentBase64 });
type ArchivePanelProps = { client: FinanceClient; taxpayerId: string; periodId: string | null };

export function TaxArchivePanel({ client, ...props }: ArchivePanelProps) {
  return h(FinanceBoundary, {
    client, scope: "archive", selection: JSON.stringify([props.taxpayerId, props.periodId]),
    render: rpc => h(ArchiveData, { ...props, rpc }),
  });
}

function ArchiveData({ rpc, taxpayerId, periodId }: Omit<ArchivePanelProps, "client"> & { rpc: FinanceRpc }) {
  type Archive = Extract<TaxArchiveProps["data"], { status: "ready" }>["value"];
  const { data, refresh } = useFinanceData<Archive>(async () => {
    if (!periodId) return null;
    const period = await rpc("taxArchive.get", { id: periodId }, archiveRecord.nullable());
    if (!period) return null;
    requireSelection(period.kind === "period" && period.id === periodId && period.taxpayerId === taxpayerId);
    const records: ArchiveRecord[] = [];
    for (const kind of archiveKind.options) {
      if (kind === "period") continue;
      let after = 0;
      for (;;) {
        const page = await rpc("taxArchive.list", { kind, periodId, after, limit: 100 }, archivePage);
        requireSelection(page.items.every(item => item.kind === kind && "periodId" in item && item.periodId === periodId));
        records.push(...page.items);
        if (page.next === null) break;
        requireSelection(page.next > after);
        after = page.next;
      }
    }
    return { period, records };
  });
  return h(TaxArchive, {
    access: "allowed", data, newRecordId: () => crypto.randomUUID(),
    async onArchive(input) {
      requireSelection(data.status === "ready" && data.value !== null && input.kind !== "period" && input.periodId === periodId);
      const record = await rpc("taxArchive.add", input, archiveRecord);
      requireSelection("periodId" in record && record.periodId === periodId && record.id === input.id);
      await refresh();
      return record;
    },
    async onPreviewDeclaration(input) {
      requireSelection(data.status === "ready" && data.value !== null && input.periodId === periodId);
      return rpc("taxArchive.previewDeclaration", input, declarationPreview);
    },
    async onArchiveDeclaration(input, confirmation) {
      requireSelection(data.status === "ready" && data.value !== null && input.periodId === periodId);
      const record = await rpc("taxArchive.addDeclaration", { declaration: input, confirmation }, archiveRecord);
      requireSelection(record.kind === "declaration" && record.periodId === periodId && record.id === input.id);
      await refresh();
      return record;
    },
    async onOpenPackage(id) {
      const row = data.status === "ready" && data.value?.records.find(record => record.id === id);
      requireSelection(!!row && row.kind === "package" && row.periodId === periodId);
      const payload = await rpc("taxArchive.packagePayload", { id }, submissionPayload);
      requireSelection(payload.period.id === periodId && payload.period.taxpayerId === taxpayerId &&
        payload.package.id === id && payload.package.sha256 === row.sha256 && payload.package.version === row.version &&
        payload.declaration.id === row.declarationId && payload.declaration.periodId === periodId);
      rpc.assertCurrent();
      const file = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      downloadFinanceBlob(`aeat-${id}-v${row.version}.json`, file);
    },
    async onOpenFile(id) {
      const file = data.status === "ready" && data.value?.records.find(record => record.id === id);
      if (!file || (file.kind !== "document" && file.kind !== "package")) {
        requireSelection(false);
      }
      const result = await rpc("taxArchive.file", { id }, fileResult);
      rpc.assertCurrent();
      downloadFinanceFile(file.name, result.contentBase64, file.contentType);
    },
  });
}
