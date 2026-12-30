import type { AttemptRoleObservation } from "../../core/domain/role-observation.ts";
import type { RightTranslator } from "./tab-frame.tsx";

type Item = AttemptRoleObservation["recommendations"][number];
const serverName = (t: RightTranslator, { pluginId, serverId }: { pluginId: string; serverId: string }) =>
  t("right.roleObservation.serverName", { plugin: pluginId, server: serverId });
const itemName = (t: RightTranslator, item: Item) => item.kind === "skill" ? item.name : serverName(t, item);

function modelOf(pair: AttemptRoleObservation["observed"], missing: string): string {
  const values = [pair?.providerId, pair?.model].filter(Boolean);
  return values.length === 0 ? missing : values.join(" / ");
}

function CatalogStamp({ t, at, late }: { t: RightTranslator; at: number; late: boolean | undefined }) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return <p>{t("right.roleObservation.source")}</p>;
  return <p>{t("right.roleObservation.source")} · <time dateTime={date.toISOString()}>{date.toLocaleString("ru-RU")}</time>
    {late && ` · ${t("right.roleObservation.late")}`}</p>;
}

function Catalog({ t, catalog }: { readonly t: RightTranslator; readonly catalog: AttemptRoleObservation["catalog"] }) {
  const unknown = t("right.roleObservation.unknown");
  const skills = catalog?.skills;
  const servers = catalog?.servers;
  return <>
    <h5>{t("right.roleObservation.catalog")}</h5>
    {catalog && <CatalogStamp t={t} at={catalog.at} late={catalog.late}/>}
    <dl>
      <dt>{t("right.roleObservation.tools")}</dt>
      <dd>{!skills ? unknown : skills.length === 0 ? t("right.empty") : <>
        <p>{t("right.roleObservation.preferred")}</p>
        <ul>{skills.map((item) => <li key={item.id}>
          {[item.name, item.id, t(`right.roleObservation.scope.${item.scope}`), item.pluginId, item.registrySkillId, ...item.providers].filter(Boolean).join(" · ")}
          {" · "}{item.treeHash ?? unknown}
        </li>)}</ul>
      </>}</dd>
      <dt>{t("right.roleObservation.servers")}</dt>
      <dd>{!servers ? unknown : servers.length === 0 ? t("right.empty") :
        <ul>{servers.map(({ pluginId, serverId, state }) => <li key={JSON.stringify([pluginId, serverId])}>
          {serverName(t, { pluginId, serverId })} · {t(`right.roleObservation.${state}`)}
        </li>)}</ul>}</dd>
    </dl>
  </>;
}

function SelfReport({ t, observation }: { readonly t: RightTranslator; readonly observation: AttemptRoleObservation }) {
  const byIndex = new Map(observation.reported.map((item) => [item.index, item.status]));
  return <>
    <h5>{t("right.roleObservation.report")}</h5>
    {byIndex.size > 0 && <p>{t("right.roleObservation.confirmed")}</p>}
    {observation.recommendations.length === 0 ? <p>{t("right.roleObservation.none")}</p> :
      <ol>{observation.recommendations.map((item) => <li key={item.index}>
        {itemName(t, item)} · {t(`right.roleObservation.${byIndex.get(item.index) ?? "unconfirmed"}`)}
      </li>)}</ol>}
  </>;
}

export function RoleObservationDetails({ t, observation }: { readonly t: RightTranslator; readonly observation: AttemptRoleObservation }) {
  return <details data-part="role-observation">
    <summary>{t("right.roleObservation.title")}</summary>
    <RoleObservationBody t={t} observation={observation} />
  </details>;
}

export function RoleObservationBody({ t, observation }: { readonly t: RightTranslator; readonly observation: AttemptRoleObservation }) {
  const unknown = t("right.roleObservation.unknown");
  return <>
    <h5>{t("right.roleObservation.brief")}</h5>
    <p>{t(`right.roleObservation.${observation.delivery}`)}</p>
    <dl>
      <dt>{t("right.roleObservation.requested")}</dt><dd>{modelOf(observation.requested, unknown)}</dd>
      <dt>{t("right.roleObservation.observed")}</dt><dd>{modelOf(observation.observed, unknown)}</dd>
    </dl>
    {observation.recommendations.length === 0 ? <p>{t("right.roleObservation.none")}</p> :
      <ol>{observation.recommendations.map((item) => <li key={item.index}>{itemName(t, item)}</li>)}</ol>}
    <Catalog t={t} catalog={observation.catalog} />
    <SelfReport t={t} observation={observation} />
  </>;
}
