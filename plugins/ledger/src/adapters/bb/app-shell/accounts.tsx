import { useState } from "react";
import { accountsRpcSchemas } from "../../../core/accounts/contract.ts";
import { AccountsScreen, type AccountStatement, type AccountsScreenProps } from "../../../ui/accounts/index.tsx";
import { statementFormatOf } from "../../../ui/accounts/model.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import { LedgerClientError } from "../client/index.ts";
import type { LedgerScreenProps } from "./index.ts";
import { exchangeDealRpcSchemas } from "../../../core/personal/exchange-deal.ts";

const maxStatementBytes = 10 * 1024 * 1024;

async function encode(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(binary);
}

/** The format follows the file: XLSX and PDF go as base64, CSV as text. */
async function readStatement(file: File): Promise<AccountStatement> {
  if (!file.size || file.size > maxStatementBytes) throw new Error("Файл выписки должен быть не больше 10 МиБ.");
  const text = /\.csv$/i.test(file.name) ? await file.text() : "";
  const format = statementFormatOf(file.name, text.slice(0, text.indexOf("\n") + 1 || undefined));
  if (!format) throw new Error("Выберите выписку XLSX, CSV или PDF.");
  return { format, content: format === "csv" || format === "revolut-csv" ? text : await encode(file) };
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * The server's own refusal text where it explains the conflict (a duplicate account, another account's statement);
 * for a statement also why the file was not read (another bank or account, a broken chain of balances).
 */
async function explained<T>(request: Promise<T>, codes: readonly LedgerClientError["code"][] = ["conflict"]) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && codes.includes(error.code) && error.reason) throw new Error(error.reason);
    throw error;
  }
}
const statementRefusals = ["conflict", "invalid"] as const;

/** «Банковские счета»: the accounts RPC behind the screen. Requisites reach the page only on «Показать» or «Копировать». */
export function ConnectedAccounts({ call, session, navigate }: LedgerScreenProps) {
  const [selected, select] = useState<string>();
  const [revision, setRevision] = useState(0);
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Счета владельца доступны с правом на архив.</Notice>;
  return <AccountsData key={`${selected ?? ""}:${revision}`} call={call} selected={selected} openZenmoney={() => navigate("zenmoney")}
    select={id => { select(id); setRevision(value => value + 1); }} changed={() => setRevision(value => value + 1)} />;
}

function AccountsData({ call, selected, select, changed, openZenmoney }: Pick<LedgerScreenProps, "call"> & {
  selected?: string; select(id: string | undefined): void; changed(): void; openZenmoney(): void;
}) {
  const { data: list } = useFinanceData(async () => accountsRpcSchemas["accounts.list"].output.parse(await call("accounts.list", {})));
  const { data: card, refresh } = useFinanceData(async () => selected
    ? accountsRpcSchemas["accounts.get"].output.parse(await call("accounts.get", { id: selected })) : undefined);
  // Credits expected by exchange deals (small slice 18): a mark beside the balance; nothing when it cannot be read.
  const { data: deals } = useFinanceData(async () => exchangeDealRpcSchemas["personal.exchangeDeals"].output.parse(await call("personal.exchangeDeals", {})));
  const props: AccountsScreenProps = {
    openZenmoney,
    list, selected, select, today: today(), expectedExchange: deals.status === "ready" ? deals.value.expectedByAccount : [],
    card: card.status === "ready" ? (card.value ? { status: "ready", value: card.value } : undefined) : card,
    async create(payload) {
      return accountsRpcSchemas["accounts.create"].output.parse(await explained(call("accounts.create", payload))).id;
    },
    async update(id, payload) {
      await explained(call("accounts.update", { ...payload, id }));
      changed();
    },
    async close(id, closedOn) {
      await explained(call("accounts.close", { id, closedOn }));
      changed();
    },
    async reveal(id, currency) {
      const result = accountsRpcSchemas["accounts.reveal"].output.parse(await call("accounts.reveal", { id, ...(currency ? { currency } : {}) }));
      return result.transferText;
    },
    async copy(text) {
      if (!navigator.clipboard) throw new Error("Буфер обмена недоступен в этом окне.");
      await navigator.clipboard.writeText(text);
    },
    readStatement,
    async previewImport(id, statement) {
      return accountsRpcSchemas["accounts.previewImport"].output.parse(await explained(call("accounts.previewImport", { id, ...statement }), statementRefusals));
    },
    async applyImport(id, statement, confirmation) {
      await explained(call("accounts.applyImport", { id, ...statement, confirmation }), statementRefusals);
      await refresh();
    },
    async linkTransfer(from, to) {
      await explained(call("accounts.linkTransfer", { from, to }));
      await refresh();
    },
    async decideTransfer(pair, confirm) {
      await call(confirm ? "accounts.confirmTransfer" : "accounts.rejectTransfer", { from: pair.from, to: pair.to });
      await refresh();
    },
    async takeBackTransfer(pair) {
      // A pair the owner had returned to the proposals is returned again: the sync still leaves it to the owner.
      await explained(call("accounts.withdrawDecision", { from: pair.from, to: pair.to, ...pair.returned ? { returned: true } : {} }));
      await refresh();
    },
    async returnTransfer(row) {
      await explained(call("accounts.returnTransfer", { from: row.from, to: row.to }));
      await refresh();
    },
  };
  return <AccountsScreen {...props} />;
}
