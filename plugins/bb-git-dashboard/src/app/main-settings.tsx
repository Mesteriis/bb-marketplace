import { useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import type { rpc } from "../adapters/bb/rpc.ts";
import type { MainSettings } from "../core/settings/main.ts";
import { skippedLines, statusLine, type SkippedCopy } from "../core/fetch-watch.ts";
import { format } from "../core/i18n/language.ts";
import { useLanguage } from "../ui/i18n/use-t.tsx";
import { SettingsPanel, type SettingValues } from "../ui/settings/settings-panel.tsx";

/** The plugin's settings section: the saved values from BB, written through the plugin's own settingsSet. */
export function MainSettingsSection() {
  const client = useRpc<typeof rpc>();
  const {language} = useLanguage();
  const raw = useSettings().values as Record<string, unknown> | undefined;
  const values: SettingValues | null = raw ? {
    projectsRoot: String(raw.projectsRoot ?? ""),
    uiLanguage: raw.uiLanguage === "ru" || raw.uiLanguage === "en" ? raw.uiLanguage : "auto",
    overviewView: raw.overviewView === "board" ? "board" : "list",
    inboxNotifyCi: raw.inboxNotifyCi !== false,
    inboxNotifyComments: raw.inboxNotifyComments !== false,
    inboxNotifyPeople: raw.inboxNotifyPeople === true,
    aiPermissionMode: raw.aiPermissionMode === "accept-edits" ? "accept-edits" : "auto",
    ciTemplatesFolder: String(raw.ciTemplatesFolder ?? ""),
    autoFetchEnabled: raw.autoFetchEnabled === true,
    autoFetchMinutes: typeof raw.autoFetchMinutes === "number" ? raw.autoFetchMinutes : 15,
  } : null;
  // The last background fetch cycle, read when the page opens and again after a setting changes.
  const [last, setLast] = useState<{lastAt: number | null; errors: number} | null>(null);
  const [skipped, setSkipped] = useState<SkippedCopy[]>([]);
  const readStatus = useCallback(() => {
    client.call("autoFetchStatus", {}).then(answer => { if (answer.ok) { setLast({lastAt: answer.lastAt, errors: answer.errors}); setSkipped(answer.skipped); } }, () => {});
  }, [client]);
  useEffect(readStatus, [readStatus, values?.autoFetchEnabled]);
  const fetchStatus = values?.autoFetchEnabled ? statusLine(last?.lastAt == null ? null : {lastAt: last.lastAt, errors: last.errors, fetched: 0}, language, Date.now()) : "";
  const onRelease = useCallback((copyId: string) => {
    client.call("autoFetchRelease", {copyId}).then(readStatus, () => {});
  }, [client, readStatus]);
  const skippedRows = values?.autoFetchEnabled ? skippedLines(skipped, language).map((text, index) => ({copyId: skipped[index]!.copyId, text})) : [];
  const onSet = useCallback(async (change: MainSettings) => {
    const answer = await client.call("settingsSet", change);
    return answer.ok ? null : format(language, "st.refused", {code: answer.code});
  }, [client, language]);
  const onTest = useCallback(async () => {
    const answer = await client.call("inboxTest", {});
    return answer.ok ? answer.push.message + " " + format(language, "st.test-in-inbox") : format(language, "st.test-refused", {code: answer.code});
  }, [client, language]);
  return <div className="git-ws"><SettingsPanel values={values} onSet={onSet} onTest={onTest} fetchStatus={fetchStatus} skipped={skippedRows} onRelease={onRelease}/></div>;
}
