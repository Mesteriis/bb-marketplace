import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { documentRpcSchemas } from "../../../core/documents/model.ts";
import type { ImportDatabase } from "../import.ts";
import { DocumentError, openDocumentStore } from "./store.ts";

const contract = defineRpcContract(documentRpcSchemas);

export function registerDocumentRoutes(bb: BbPluginApi, db: ImportDatabase, requireOwner: () => void) {
  const store = openDocumentStore(db);
  function run<T>(operation: () => T): T {
    requireOwner();
    try {
      return operation();
    } catch (error) {
      if (error instanceof DocumentError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      throw error;
    }
  }
  bb.rpc.register(contract, {
    "documents.add": input => run(() => store.add(input)),
    "documents.list": input => run(() => store.list(input)),
    "documents.file": ({ id }) => run(() => ({ contentBase64: store.file(id) })),
    "documents.close": ({ id }) => run(() => store.close(id)),
  }, { experimental_discoverable: false });
}
