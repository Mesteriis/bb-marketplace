import { useState } from "react";
import type { ProjectsPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import type { ProjectsTranslator } from "./server-badge.tsx";

export function MapAutoRefresh({ t, settings, projectId, tabIndex }: {
  readonly t: ProjectsTranslator;
  readonly settings: NonNullable<ProjectsPort["mapSettings"]>;
  readonly projectId: string;
  readonly tabIndex: number;
}) {
  const { data, failed, load } = useRead(() => settings(projectId), "", projectId);
  const [busy, setBusy] = useState(false);
  const [failedWrite, setFailedWrite] = useState(false);
  const [confirmed, setConfirmed] = useState<boolean>();
  async function change(enabled: boolean) {
    setBusy(true);
    setFailedWrite(false);
    try {
      const saved = await settings(projectId, enabled);
      setConfirmed(saved.enabled);
      load();
    } catch {
      setFailedWrite(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <label>
      <input type="checkbox" checked={confirmed ?? data?.enabled ?? true} disabled={busy || data?.editable !== true} tabIndex={tabIndex}
        onChange={event => void change(event.currentTarget.checked)} />
      {t("projects.details.mapAutoRefresh")}
    </label>
    {(failed || failedWrite) && <span role="alert">{t("projects.details.mapAutoRefreshError")}</span>}
  </>;
}
