// «Регистрация»: what this start declared, pair by pair; the owner compares it with the sheet.
import { Block } from "./block.tsx";
import { fieldsOf, type DiagTranslator } from "./text.ts";

/** HTTP is named too: the sheet asks to see that nothing is served there. Channel names are identifiers, not words. */
const CHANNELS = ["rpc", "tool", "cli", "http"] as const;
const NAMES = { rpc: "RPC", cli: "CLI", http: "HTTP" } as const;

interface Pair {
  readonly channel: string;
  readonly operation: string;
}

const isPair = (row: unknown): row is Pair => typeof fieldsOf(row)?.["channel"] === "string" && typeof fieldsOf(row)?.["operation"] === "string";

function Pairs({ title, pairs }: { readonly title: string; readonly pairs: readonly Pair[] }) {
  return (
    <>
      <p>{title}</p>
      <ul>{pairs.map(({ channel, operation }) => <li key={`${channel} ${operation}`} data-part="pair">{channel} — <code>{operation}</code></li>)}</ul>
    </>
  );
}

function Auxiliary({ t, names }: { readonly t: DiagTranslator; readonly names: unknown }) {
  if (!Array.isArray(names)) return <p>{t("diag.pairs.auxiliaryUnknown")}</p>;
  return (
    <details>
      <summary>{t("diag.pairs.auxiliary", { count: names.length })}</summary>
      <ul>{names.map((name) => <li key={String(name)}><code>{String(name)}</code></li>)}</ul>
    </details>
  );
}

function Declared({ t, list }: { readonly t: DiagTranslator; readonly list: readonly Pair[] }) {
  return (
    <>
      {CHANNELS.map((channel) => {
        const count = list.filter((pair) => pair.channel === channel).length;
        const name = channel === "tool" ? t("diag.channel.tool") : NAMES[channel];
        return <p key={channel}>{count === 0 ? t("diag.pairs.none", { channel: name }) : t("diag.pairs.count", { channel: name, count })}</p>;
      })}
      <details>
        <summary>{t("diag.pairs.list")}</summary>
        <Pairs title={t("diag.pairs.operations")} pairs={list.filter((pair) => pair.channel !== "tool")} />
        <Pairs title={t("diag.pairs.tools")} pairs={list.filter((pair) => pair.channel === "tool")} />
      </details>
    </>
  );
}

export function RegistrationBlock({ t, pairs }: { readonly t: DiagTranslator; readonly pairs: unknown }) {
  const { list, auxiliary, warnings } = fieldsOf(pairs) ?? {};
  return (
    <Block t={t} name="registration" title={t("diag.block.registration")} value={pairs}>
      {Array.isArray(warnings) && warnings.filter((item): item is string => typeof item === "string").map(item => <p role="status" key={item}>{item}</p>)}
      {Array.isArray(list) && list.every(isPair) ? <Declared t={t} list={list} /> : <p>{t("diag.pairs.unknown")}</p>}
      <Auxiliary t={t} names={auxiliary} />
    </Block>
  );
}
