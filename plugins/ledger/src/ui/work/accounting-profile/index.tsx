import { useEffect, useRef, useState } from "react";
import { conversionCurrencyMessage, settlement, type RegistryRecord, type Settlement, type settlementForContract } from "../../../core/registry/model.ts";
import { Empty, Feedback, Form, Row, describeIssue, useMutation, value } from "../primitives.tsx";

type Contract = Extract<RegistryRecord, { kind: "contract" }>;
type SettlementQuery = typeof settlementForContract["_output"];
type Lookup = (query: SettlementQuery) => Promise<Settlement | null>;
type Save = (input: Settlement) => Promise<Settlement>;
export type AccountChoice = { id: string; label: string; closed: boolean };
type Accounts = () => Promise<readonly AccountChoice[]>;

type AccountingProfileProps = {
  clientId: string;
  contracts: readonly Contract[];
  settlementForContract: Lookup;
  setSettlement?: Save;
  selectedContractId?: string;
  selectContract?: (contract: Contract | undefined) => void;
  accounts?: Accounts;
};

type Result =
  | { status: "loading" }
  | { status: "ready"; settlement: Settlement | null }
  | { status: "error"; message: string };

const contours: Record<Settlement["contour"], string> = {
  employment: "Трудовой договор",
  autonomo: "Autónomo",
};

async function readSettlement(lookup: Lookup, query: SettlementQuery) {
  const saved = await lookup(query);
  if (saved && (saved.clientId !== query.clientId || saved.contractId !== query.contractId)) {
    throw new Error("Настройки расчётов не соответствуют выбранному договору.");
  }
  return saved;
}

/** The settlement account: a choice among the owner's accounts, or a typed key when they cannot be read. */
function AccountChoiceField({ accounts, saved }: { accounts?: Accounts; saved?: string }) {
  const [choices, setChoices] = useState<readonly AccountChoice[]>();
  useEffect(() => {
    if (!accounts) return;
    let live = true;
    void accounts().then(rows => { if (live) setChoices(rows); }, () => { if (live) setChoices(undefined); });
    return () => { live = false; };
  }, [accounts]);
  if (!choices) return <label>Расчётный счёт<input name="accountId" defaultValue={saved} maxLength={256} required /></label>;
  const open = choices.filter(row => !row.closed || row.id === saved);
  return <label>Расчётный счёт<select name="accountId" defaultValue={saved ?? ""} required>
    <option value="">Выберите счёт владельца</option>
    {saved && !open.some(row => row.id === saved) && <option value={saved}>{saved}</option>}
    {open.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
  </select></label>;
}

function SettlementDetails({ clientId, contractId, conversion, lookup, save, accounts }: SettlementQuery & {
  conversion?: Contract["conversion"]; lookup: Lookup; save?: Save; accounts?: Accounts;
}) {
  const [result, setResult] = useState<Result>({ status: "loading" });
  const [selectedContour, setSelectedContour] = useState<string>();
  const scope = useRef<AbortSignal>(AbortSignal.abort());
  const mutation = useMutation();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    scope.current = signal;
    setResult({ status: "loading" });
    void readSettlement(lookup, { clientId, contractId }).then(
      saved => { if (!signal.aborted) setResult({ status: "ready", settlement: saved }); },
      issue => { if (!signal.aborted) setResult({ status: "error", message: describeIssue(issue) }); },
    );
    return () => controller.abort();
  }, [clientId, contractId, lookup]);

  if (result.status === "loading") return <p role="status">Загружаются настройки расчётов…</p>;
  if (result.status === "error") return <p className="lw-notice" role="alert">{result.message}</p>;
  const saved = result.settlement;
  return <>
    {saved ? <>
      <Row title="Контур" detail={contours[saved.contour]} />
      <Row title="Валюта" detail={saved.currency} />
      <Row title="Расчётный счёт" detail={saved.accountId} />
    </> : <Empty>Расчёты по этому договору не настроены.</Empty>}
    {save && <details>
      <summary>Изменить настройки расчётов</summary>
      <Form key={JSON.stringify(saved)} rank="secondary" label="Сохранить настройки расчётов" pending={mutation.pending}
        submit={data => mutation.run(async () => {
          const signal = scope.current;
          signal.throwIfAborted();
          const input = settlement.safeParse({
            clientId, contractId, contour: value(data, "contour"),
            currency: value(data, "currency").toUpperCase(), accountId: value(data, "accountId"),
          });
          if (!input.success) throw new Error("Проверьте вид учёта, код валюты и расчётный счёт.");
          if (conversion?.kind === "cbr_surcharge" && input.data.contour === "autonomo" && input.data.currency !== "EUR") {
            throw new Error(conversionCurrencyMessage);
          }
          await save(input.data);
          if (signal.aborted) return;
          const updated = await readSettlement(lookup, { clientId, contractId });
          if (signal.aborted) return;
          if (!updated) throw new Error("Реестр не вернул сохранённые настройки расчётов.");
          setResult({ status: "ready", settlement: updated });
        }, "Настройки расчётов сохранены.")}>
        <label>Вид учёта<select name="contour" required value={selectedContour ?? saved?.contour ?? ""}
          onChange={event => setSelectedContour(event.currentTarget.value)}>
          <option value="">Выберите вид учёта</option>
          {Object.entries(contours).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label>Валюта расчётов<input name="currency" defaultValue={saved?.currency}
          pattern="[A-Za-z]{3}" required /></label>
        {(selectedContour ?? saved?.contour) === "autonomo" && conversion?.kind === "cbr_surcharge" && <small>{conversionCurrencyMessage}</small>}
        <AccountChoiceField accounts={accounts} saved={saved?.accountId} />
      </Form>
      <Feedback mutation={mutation} />
    </details>}
  </>;
}

function ClientSettlement({ clientId, contracts, settlementForContract, setSettlement,
  selectedContractId, selectContract, accounts }: AccountingProfileProps) {
  const [selectedId, setSelectedId] = useState("");
  const choices = contracts.filter(contract => contract.clientId === clientId);
  const onlyContract = choices.length === 1 ? choices[0] : undefined;
  const contract = onlyContract ?? choices.find(item => item.id === (selectContract ? selectedContractId : selectedId));

  if (!choices.length) return <Empty>У клиента пока нет договоров.</Empty>;
  return <>
    {onlyContract ? <Row title="Договор" detail={onlyContract.reference} /> : <label>Договор
      <select value={contract?.id ?? ""} onChange={event => {
        const picked = choices.find(row => row.id === event.currentTarget.value);
        if (selectContract) selectContract(picked);
        else setSelectedId(picked?.id ?? "");
      }}>
        <option value="">Выберите договор</option>
        {choices.map(item => <option key={item.id} value={item.id}>{item.reference}</option>)}
      </select>
    </label>}
    {contract ? <SettlementDetails key={contract.id} clientId={clientId} contractId={contract.id}
      conversion={contract.conversion} lookup={settlementForContract} save={setSettlement} accounts={accounts} /> : <Empty>Выберите применимый договор.</Empty>}
  </>;
}

export function AccountingProfile(props: AccountingProfileProps) {
  return <section aria-label="Расчёты по договору">
    <ClientSettlement key={props.clientId} {...props} />
  </section>;
}
