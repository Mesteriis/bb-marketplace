import { useEffect, useState, type ReactNode } from "react";
import { t } from "../i18n/translator.ts";
import type { BackupStartupPort, BackupStartupView } from "../rpc/backup-port.ts";

export function BackupStartupGate({ port, children }: { port: BackupStartupPort; children: ReactNode }) {
  const [view, setView] = useState<BackupStartupView | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void port.read().catch(() => null).then((value) => { if (live) setView(value); });
    return () => { live = false; };
  }, [port]);
  if (view === null) return children;
  const retry = async () => {
    setBusy(true);
    try {
      setView(await port.retry());
    } catch {
      setView({ ...view, issue: t("backup.settings.unavailable") });
    } finally {
      setBusy(false);
    }
  };
  return <p role="status" style={{ overflowWrap: "anywhere" }}>
    {view.issue} {view.path && <code>{view.path}</code>}{" "}
    <button type="button" disabled={busy} onClick={() => void retry()}>{t("common.retry")}</button>
  </p>;
}
