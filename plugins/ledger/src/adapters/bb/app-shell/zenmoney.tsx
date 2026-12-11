import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { zenmoneyRpcSchemas } from "../../../core/zenmoney/contract.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { ZenmoneyScreen, type ZenmoneyScreenProps } from "../../../ui/zenmoney/index.tsx";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** The server's own text for a refusal it explains (not connected, a mapping conflict), the client's general text otherwise. */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** «ZenMoney»: the zenmoney.* RPC behind the screen; the consent page opens through BB's browser preference. */
export function ConnectedZenmoney({ call, session }: LedgerScreenProps) {
  const navigate = useBbNavigate();
  const schemas = zenmoneyRpcSchemas;
  const { data: view, refresh } = useFinanceData(async () => schemas["zenmoney.view"].output.parse(await call("zenmoney.view", {})));
  if (!session.scopes.includes("archive")) return <Notice tone="warning">ZenMoney доступен с правом на архив.</Notice>;
  const props: ZenmoneyScreenProps = {
    view,
    async saveApp(consumerKey, consumerSecret) {
      await explained(call("zenmoney.saveApp", { consumerKey, consumerSecret }));
      await refresh();
    },
    async setRedirect(redirectUri) {
      await explained(call("zenmoney.setRedirect", { redirectUri }));
      await refresh();
    },
    async connect() {
      const { url } = schemas["zenmoney.connect"].output.parse(await explained(call("zenmoney.connect", {})));
      if (!navigate.openUrl(url)) throw new Error("BB не открыл страницу ZenMoney.");
    },
    async connectToken(accessToken) {
      await explained(call("zenmoney.connectToken", { accessToken }));
      await refresh();
    },
    async disconnect() {
      await explained(call("zenmoney.disconnect", {}));
      await refresh();
    },
    async sync() {
      try {
        return schemas["zenmoney.sync"].output.parse(await explained(call("zenmoney.sync", {})));
      } finally {
        await refresh();
      }
    },
    async copy(text) {
      if (!navigator.clipboard) throw new Error("Буфер обмена недоступен в этом окне.");
      await navigator.clipboard.writeText(text);
    },
    async previewMove(zmAccount, account) {
      return schemas["zenmoney.previewMove"].output.parse(await explained(call("zenmoney.previewMove", { zmAccount, account })));
    },
    async map(zmAccount, account, move) {
      const counts = schemas["zenmoney.map"].output.parse(await explained(call("zenmoney.map",
        { zmAccount, account, ...(move ? { move } : {}) })));
      await refresh();
      return counts;
    },
    async resolve(key, action, candidate) {
      await explained(call("zenmoney.resolve", { key, action, ...(candidate ? { candidate } : {}) }));
      await refresh();
    },
    async answerOutside(zmAccount, answer) {
      await explained(call("zenmoney.answerOutside", { zmAccount, answer }));
      await refresh();
    },
    async previewOutside(zmAccount) {
      return schemas["zenmoney.previewOutside"].output.parse(await explained(call("zenmoney.previewOutside", { zmAccount })));
    },
    async applyOutside(zmAccount, confirmation) {
      const { changed } = schemas["zenmoney.applyOutside"].output.parse(await explained(call("zenmoney.applyOutside", { zmAccount, confirmation })));
      await refresh();
      return changed;
    },
        async mapTag(tag, category) {
      await explained(call("zenmoney.mapTag", { tag, category }));
      await refresh();
    },
  };
  return <ZenmoneyScreen {...props} />;
}
