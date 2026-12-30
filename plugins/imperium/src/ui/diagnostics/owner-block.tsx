// «Владелец»: the state of the key and whether his operations are open.
import { Block } from "./block.tsx";
import { fieldsOf, type DiagTranslator } from "./text.ts";

const STATES = ["unconfigured", "configured", "no_active_credential"] as const;

export function OwnerBlock({ t, owner, open }: { readonly t: DiagTranslator; readonly owner: unknown; readonly open: unknown }) {
  const state = STATES.find((one) => one === fieldsOf(owner)?.["state"]);
  const operations = open === true ? t("diag.owner.open") : open === false ? t("diag.owner.closed") : t("diag.unknown");
  return (
    <Block t={t} name="owner" title={t("diag.block.owner")} value={owner}>
      <p>{t("diag.owner.state", { value: state === undefined ? t("diag.unknown") : t(`diag.owner.${state}`) })}</p>
      <p>{t("diag.owner.operations", { value: operations })}</p>
    </Block>
  );
}
