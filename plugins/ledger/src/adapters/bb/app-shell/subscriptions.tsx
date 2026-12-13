import { useEffect, useRef, useState, type ReactNode } from "react";
import { personalRpcSchemas } from "../../../core/personal/contract.ts";
import { subscriptionRpcSchemas, type SubscriptionFilter } from "../../../core/subscriptions/contract.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { SubscriptionsScreen, type SubscriptionsScreenProps } from "../../../ui/subscriptions/index.tsx";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** The server's own text for a refused change, the client's general text otherwise. */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** «Подписки»: the subscriptions.* RPC behind the screen; the operations search goes through «Личные финансы». */
export function ConnectedSubscriptions({ call, session, near }: LedgerScreenProps & { near?: ReactNode }) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Подписки доступны с правом на архив.</Notice>;
  return <SubscriptionsData call={call} near={near} />;
}

function SubscriptionsData({ call, near }: Pick<LedgerScreenProps, "call"> & { near?: ReactNode }) {
  const [filter, setFilter] = useState<SubscriptionFilter>({});
  const schemas = subscriptionRpcSchemas;
  const { data: list, refresh } = useFinanceData(async () =>
    schemas["subscriptions.list"].output.parse(await call("subscriptions.list", filter)));
  const { data: categories } = useFinanceData(async () =>
    personalRpcSchemas["personal.categories"].output.parse(await call("personal.categories", {})).categories);
  const { data: operations } = useFinanceData(async () =>
    personalRpcSchemas["personal.operations"].output.parse(await call("personal.operations", { page: 0 })));
  const mounted = useRef(filter);
  useEffect(() => {
    if (mounted.current !== filter) void refresh();
    mounted.current = filter;
  }, [filter]);

  const props: SubscriptionsScreenProps = {
    filter, setFilter, list, categories,
    accounts: operations.status === "ready" ? operations.value.accounts : [],
    async card(id) {
      return schemas["subscriptions.get"].output.parse(await explained(call("subscriptions.get", { id })));
    },
    async search(text) {
      return personalRpcSchemas["personal.operations"].output.parse(await explained(call("personal.operations", { search: text })))
        .rows.filter(row => row.minor.startsWith("-"));
    },
    async create(input) {
      await explained(call("subscriptions.create", { ...input, id: crypto.randomUUID() }));
      await refresh();
    },
    async update(change) {
      await explained(call("subscriptions.update", change));
      await refresh();
    },
    async merge(id, other) {
      await explained(call("subscriptions.merge", { id, other }));
      await refresh();
    },
    async unmerge(id, part) {
      await explained(call("subscriptions.unmerge", { id, part }));
      await refresh();
    },
    async confirm(id, confirmed = true) {
      await explained(call("subscriptions.confirm", { id, confirmed }));
      await refresh();
    },
    async hide(id, hidden) {
      await explained(call("subscriptions.hide", { id, hidden }));
      await refresh();
    },
    async cancel(id, date) {
      await explained(call("subscriptions.cancel", { id, date }));
      await refresh();
    },
    async previewApply(id, overwriteManual) {
      return schemas["subscriptions.previewApply"].output.parse(await explained(call("subscriptions.previewApply", { id, overwriteManual })));
    },
    async apply(id, token, overwriteManual) {
      const result = schemas["subscriptions.applyToOperations"].output.parse(await explained(call("subscriptions.applyToOperations",
        { id, confirmation: token, overwriteManual })));
      await refresh();
      return result.changed;
    },
  };
  return <SubscriptionsScreen {...props} near={near} />;
}
