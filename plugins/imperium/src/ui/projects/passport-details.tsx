import { useId, useState } from "react";
import type { ProjectPassportPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import type { ProjectsTranslator } from "./server-badge.tsx";

type Patch = Parameters<ProjectPassportPort["save"]>[1];

export function PassportDetails({ t, port, store, projectId, tabIndex }: {
  t: ProjectsTranslator; port: ProjectPassportPort; store: UiStore; projectId: string; tabIndex: number;
}) {
  const revision = useUiValue(store, state => state.revision);
  const { data: response, load } = useRead(
    async () => ({ value: await port.read(projectId).catch(() => undefined) }), String(revision), projectId,
  );
  if (!response) return <span role="status">{t("common.loading")}</span>;
  if (!response.value) return <>
    <span role="alert">{t("projects.details.failed")}</span>
    <button type="button" tabIndex={tabIndex} onClick={load}>{t("common.retry")}</button>
  </>;
  return <PassportFields t={t} tabIndex={tabIndex} value={response.value} save={async patch => {
    await port.save(projectId, patch);
    load();
  }}/>;
}

function PassportFields({ t, tabIndex, value: { passport, editable }, save }: {
  t: ProjectsTranslator; tabIndex: number; value: Awaited<ReturnType<ProjectPassportPort["read"]>>;
  save(patch: Patch): Promise<void>;
}) {
  const [draft, edit] = useState<Patch>({});
  const field = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const check = (draft.check === undefined ? passport.check?.command : draft.check) ?? "";
  const off = draft.checkOff ?? passport.checkOff;
  const changed: Patch = {
    ...(check.trim() === (passport.check?.command ?? "") ? {} : { check: check.trim() || null }),
    ...(off === passport.checkOff ? {} : { checkOff: off }),
  };
  async function submit() {
    setFailed(false);
    setBusy(true);
    try { await save(changed); edit({}); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <section data-part="project-passport" aria-label={t("projects.passport.title")}>
    <strong>{t("projects.passport.title")}</strong>
    <dl>
      <dt>{editable ? <label htmlFor={field}>{t("projects.passport.check")}</label> : t("projects.passport.check")}</dt>
      <dd>
        {editable ? <input id={field} name="passport-check" tabIndex={tabIndex} value={check} maxLength={2000}
          disabled={busy} onChange={event => edit({ ...draft, check: event.currentTarget.value })}/>
          : <code>{passport.check?.command ?? t("projects.details.none")}</code>}
        {passport.check && <small>{t("projects.passport.source", { source: passport.check.source })}</small>}
        {!editable && off && <small>{t("projects.passport.off")}</small>}
      </dd>
      {passport.run && <>
        <dt>{t("projects.passport.run")}</dt><dd><code>{passport.run.command}</code></dd>
        {passport.run.ready && <><dt>{t("projects.passport.ready")}</dt><dd>{passport.run.ready}</dd></>}
        {passport.run.stop && <><dt>{t("projects.passport.stop")}</dt><dd><code>{passport.run.stop}</code></dd></>}
      </>}
    </dl>
    {editable ? <>
      <label data-part="passport-toggle"><input name="passport-off" type="checkbox" checked={off} disabled={busy} tabIndex={tabIndex}
        onChange={event => edit({ ...draft, checkOff: event.currentTarget.checked })}/>{t("projects.passport.checkOff")}</label>
      <button type="button" tabIndex={tabIndex} disabled={busy || Object.keys(changed).length === 0} onClick={() => void submit()}>
        {t("common.save")}
      </button>
    </> : null}
    {failed && <span role="alert">{t("projects.passport.saveFailed")}</span>}
  </section>;
}
