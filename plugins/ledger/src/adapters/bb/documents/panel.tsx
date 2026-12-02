import { useMemo } from "react";
import { documentRpcSchemas, unsupportedDocument } from "../../../core/documents/model.ts";
import { DocumentFileError, Documents, type DocumentActions } from "../../../ui/documents/index.tsx";
import type { LedgerScreenProps } from "../app-shell/index.ts";
import { LedgerClientError } from "../client/index.ts";
import { downloadFinanceFile } from "../finance-screens/resource.ts";

export function DocumentArchive({ call }: Pick<LedgerScreenProps, "call">) {
  const actions = useMemo<DocumentActions>(() => {
    const schemas = documentRpcSchemas;
    const list: DocumentActions["list"] = async filter =>
      schemas["documents.list"].output.parse(await call("documents.list", filter));
    return {
      list,
      async add(input) {
        try {
          await call("documents.add", input);
        } catch (error) {
          if (error instanceof LedgerClientError && error.code === "invalid") throw new DocumentFileError(unsupportedDocument);
          throw error;
        }
      },
      async download(item) {
        const { contentBase64 } = schemas["documents.file"].output.parse(await call("documents.file", { id: item.id }));
        downloadFinanceFile(item.name, contentBase64, item.contentType);
      },
      async close(id) { await call("documents.close", { id }); },
    };
  }, [call]);
  return <Documents actions={actions} />;
}
